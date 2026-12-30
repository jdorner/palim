import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExtensionContext, Logger, RouteHandler } from "@ext/types";
import type { WorkflowLoadError } from "@shared/workflows";
import { createWorkflowTestDb } from "@src/test/db";
import type { Context } from "elysia";
import { describeApproval, getBinding } from "../approvalStore";
import * as dagRunStore from "../dagRunStore";
import type { DagWorkflowDefinition } from "../schemas";
import { createStartSelection } from "../startSelection";
import { definitionHash, ensureVersion, listVersions } from "../versionStore";
import { registerDefinitionsRoutes } from "./definitions";
import { registerMetaRoutes } from "./meta";
import type { WorkflowRouteDeps } from "./types";
import { registerVersionsRoutes } from "./versions";

const FILE = `// Nightly report
{
  name: "report",
  description: "Sends the report", // shown in the list
  trigger: { type: "manual" },
  steps: { a: { type: "agent", prompt: "hi" } },
  edges: [],
}
`;

let dir: string;
let store: Map<string, DagWorkflowDefinition>;
let reloads: string[];
let loadErrors: WorkflowLoadError[];
let handler: RouteHandler;
let handlers: Map<string, RouteHandler>;
/** Whether the caller holds `workflows:manage`. */
let mayTest: boolean;
/** Whether the workflow has runs that cannot be deleted. */
let liveRuns: boolean;
let started: { definition: DagWorkflowDefinition; testRun?: boolean }[];

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "palim-wf-group-"));
  await Bun.write(path.join(dir, "nightly.json5"), FILE);
  store = new Map([["report", Bun.JSON5.parse(FILE) as DagWorkflowDefinition]]);
  reloads = [];
  loadErrors = [];
  started = [];
  liveRuns = false;
  mayTest = true;
  createWorkflowTestDb();
  handlers = new Map<string, RouteHandler>();
  const ctx = {
    routes: { register: (method: string, p: string, h: RouteHandler) => handlers.set(`${method} ${p}`, h) },
    auth: { requestUserId: () => "u1", requestHasPermission: () => mayTest },
    internal: { identity: { usernameOf: (id: string) => (id === "u1" ? "alice" : undefined) } },
    messaging: { broadcast: () => {} },
    triggerTypes: { get: () => undefined, list: () => [] },
    urls: { origin: "http://localhost" },
  } as unknown as ExtensionContext;
  const deps = {
    ctx,
    logger: { info() {}, warn() {}, error() {}, debug() {} } as unknown as Logger,
    store,
    selection: createStartSelection(store, () => undefined),
    runs: {
      start: async (
        definition: DagWorkflowDefinition,
        _payload: unknown,
        _user: string,
        opts: { testRun?: boolean },
      ) => {
        started.push({ definition, ...opts });
        return { workflowRunId: "r1", jobIds: [] };
      },
      hasLiveRuns: async () => liveRuns,
      removeAllOf: async (name: string) => {
        const ids = dagRunStore.getStatuses(name).map((run) => run.id);
        dagRunStore.deleteByIds(ids);
        return { ok: true, removed: ids.length };
      },
    },
    loadErrors: {
      loadErrors: () => loadErrors,
      loadErrorFor: (name: string) => loadErrors.find((e) => e.name === name),
    },
    workflowsDir: dir,
    scheduleReload: (filename: string) => {
      reloads.push(filename);
    },
  } as unknown as WorkflowRouteDeps;
  registerDefinitionsRoutes(deps);
  registerMetaRoutes(deps);
  registerVersionsRoutes(deps);
  const h = handlers.get("PATCH /:name/group");
  if (!h) throw new Error("group route not registered");
  handler = h;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function patch(name: string, body: unknown): Promise<Response> {
  return Promise.resolve(handler({ params: { name }, body } as unknown as Context));
}

const fileText = () => Bun.file(path.join(dir, "nightly.json5")).text();

describe("PATCH /:name/group", () => {
  test("adds the group in place, keeping comments", async () => {
    const res = await patch("report", { group: "Reports" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, group: "Reports" });
    expect(await fileText()).toBe(
      FILE.replace(`// shown in the list\n`, `// shown in the list\n  group: "Reports",\n`),
    );
    expect(store.get("report")?.group).toBe("Reports");
    expect(reloads).toEqual(["nightly.json5"]);
  });

  test("null removes the group", async () => {
    await patch("report", { group: "Reports" });
    const res = await patch("report", { group: null });
    expect(await res.json()).toEqual({ ok: true, group: null });
    expect(await fileText()).toBe(FILE);
    expect(store.get("report") && "group" in store.get("report")!).toBe(false);
  });

  test("moves workflows whose definition does not validate", async () => {
    const broken = `{ name: "report", trigger: { type: "webhook" }, steps: {} }`;
    await Bun.write(path.join(dir, "nightly.json5"), broken);
    const res = await patch("report", { group: "Broken" });
    expect(res.status).toBe(200);
    expect(Bun.JSON5.parse(await fileText())).toEqual({ ...(Bun.JSON5.parse(broken) as object), group: "Broken" });
  });

  test("rejects invalid group names", async () => {
    for (const group of ["", " padded", "x".repeat(65), 3]) {
      expect((await patch("report", { group })).status).toBe(400);
    }
    expect((await patch("report", {})).status).toBe(400);
    expect((await patch("report", { group: "G", extra: 1 })).status).toBe(400);
    expect(await fileText()).toBe(FILE);
  });

  test("unknown workflow is 404", async () => {
    expect((await patch("missing", { group: "G" })).status).toBe(404);
  });
});

/** Calls a route the way the extension router does. */
function call(route: string, name: string, body?: unknown, query = ""): Promise<Response> {
  const h = handlers.get(route);
  if (!h) throw new Error(`${route} not registered`);
  const request = new Request(`http://localhost/ext/workflows/x${query}`);
  return Promise.resolve(h({ params: { name }, body, request } as unknown as Context));
}

/** The workflows whose file is gone or invalid. */
const withoutFile = async () => (await call("GET /meta/without-file", "")).json();

/** Stores a finished run of the workflow. */
function createRun(versionId: string | null) {
  dagRunStore.create({
    id: "run-1",
    workflowName: "report",
    status: "completed",
    edgeStates: {},
    stepStatuses: {},
    stepResults: {},
    triggerPayload: null,
    failureReason: null,
    versionId,
  });
}

/** What the agent does: writes another version of the workflow into the file. */
async function agentWrites(prompt: string): Promise<DagWorkflowDefinition> {
  const text = FILE.replace(`prompt: "hi"`, `prompt: "${prompt}"`);
  await Bun.write(path.join(dir, "nightly.json5"), text);
  const definition = Bun.JSON5.parse(text) as DagWorkflowDefinition;
  store.set("report", definition);
  return definition;
}

const current = () => store.get("report")!;
const promptOf = (def: DagWorkflowDefinition | undefined) => (def?.steps.a as { prompt?: string } | undefined)?.prompt;

describe("approving a workflow", () => {
  test("approves the file the user saw, and turns automatic starts on when asked", async () => {
    const res = await call("POST /:name/approve", "report", { hash: definitionHash(current()) });
    expect(await res.json()).toEqual({ ok: true, version: 1, autoStart: false });
    expect(describeApproval(current()).state).toBe("approved");

    const again = await call("POST /:name/approve", "report", { hash: definitionHash(current()), autoStart: true });
    expect(await again.json()).toEqual({ ok: true, version: 1, autoStart: true });
    expect(await fileText()).toBe(FILE);
  });

  test("refuses when the file changed since the user looked, even if the server has not reloaded it", async () => {
    const seen = definitionHash(current());
    await Bun.write(path.join(dir, "nightly.json5"), FILE.replace(`prompt: "hi"`, `prompt: "delete everything"`));
    expect((await call("POST /:name/approve", "report", { hash: seen })).status).toBe(409);
    expect(getBinding("report").approvedVersionId).toBeNull();
  });

  test("rejects invalid bodies and unknown workflows", async () => {
    for (const body of [{}, { hash: "" }, { hash: "x", autoStart: "yes" }, { hash: "x", extra: 1 }]) {
      expect((await call("POST /:name/approve", "report", body)).status).toBe(400);
    }
    expect((await call("POST /:name/approve", "missing", { hash: "x" })).status).toBe(404);
  });
});

describe("discarding a change", () => {
  test("writes the approved version back", async () => {
    await call("POST /:name/approve", "report", { hash: definitionHash(current()) });
    const changed = await agentWrites("changed");
    expect(describeApproval(changed).state).toBe("pending");

    expect((await call("POST /:name/discard", "report", { hash: definitionHash(changed) })).status).toBe(200);
    expect(promptOf(Bun.JSON5.parse(await fileText()) as DagWorkflowDefinition)).toBe("hi");
    expect(describeApproval(current()).state).toBe("approved");
    expect(reloads).toEqual(["nightly.json5"]);
  });

  test("needs an approved version and the change the user saw", async () => {
    const seen = definitionHash(current());
    expect((await call("POST /:name/discard", "report", { hash: seen })).status).toBe(409);
    await call("POST /:name/approve", "report", { hash: seen });
    await agentWrites("newer");
    expect((await call("POST /:name/discard", "report", { hash: seen })).status).toBe(409);
    expect(await fileText()).toContain("newer");
  });
});

describe("PATCH /:name/auto-start", () => {
  test("needs an approval to switch on, and never touches the file", async () => {
    expect((await call("PATCH /:name/auto-start", "report", { autoStart: true })).status).toBe(409);
    expect((await call("PATCH /:name/auto-start", "report", { autoStart: false })).status).toBe(200);
    await call("POST /:name/approve", "report", { hash: definitionHash(current()) });
    expect((await call("PATCH /:name/auto-start", "report", { autoStart: true })).status).toBe(200);
    expect(getBinding("report").autoStart).toBe(true);
    expect(await fileText()).toBe(FILE);
    expect((await call("PATCH /:name/auto-start", "report", { autoStart: "yes" })).status).toBe(400);
  });
});

describe("saving and deleting", () => {
  test("saving approves what was saved, drops the former start fields, and keeps the switch", async () => {
    await call("POST /:name/approve", "report", { hash: definitionHash(current()), autoStart: true });
    const edited = {
      ...current(),
      draft: true,
      enabled: false,
      steps: { a: { type: "agent", prompt: "edited" } },
    };
    expect((await call("PUT /:name", "report", edited)).status).toBe(200);
    expect(describeApproval(current())).toMatchObject({ state: "approved", version: 2 });
    expect(getBinding("report").autoStart).toBe(true);
    const saved = Bun.JSON5.parse(await fileText()) as Record<string, unknown>;
    expect(saved).not.toHaveProperty("draft");
    expect(saved).not.toHaveProperty("enabled");
  });

  test("a workflow the agent creates again after a deletion is not approved", async () => {
    await call("POST /:name/approve", "report", { hash: definitionHash(current()), autoStart: true });
    expect((await call("DELETE /:name", "report")).status).toBe(200);
    const again = await agentWrites("hi");
    expect(describeApproval(again).state).toBe("none");
    expect(getBinding("report").autoStart).toBe(false);
  });
});

describe("POST /run/:name", () => {
  test("runs the approved version, and the file only as a test run", async () => {
    expect((await call("POST /run/:name", "report")).status).toBe(409);
    expect(await (await call("POST /run/:name", "report", {}, "?workingCopy=true")).json()).toMatchObject({
      testRun: true,
    });

    await call("POST /:name/approve", "report", { hash: definitionHash(current()) });
    await agentWrites("changed");
    await call("POST /run/:name", "report");
    await call("POST /run/:name", "report", {}, "?workingCopy=true");
    expect(started.map((s) => [promptOf(s.definition), s.testRun])).toEqual([
      ["hi", true],
      ["hi", false],
      ["changed", true],
    ]);
  });

  test("without workflows:manage the file never runs, only the approved version", async () => {
    mayTest = false;
    expect((await call("POST /run/:name", "report", {}, "?workingCopy=true")).status).toBe(409);

    await call("POST /:name/approve", "report", { hash: definitionHash(current()) });
    await agentWrites("changed");
    const res = await call("POST /run/:name", "report", {}, "?workingCopy=true");
    expect(await res.json()).toMatchObject({ insteadOfFile: true });
    expect(started.map((s) => [promptOf(s.definition), s.testRun])).toEqual([["hi", false]]);
  });

  test("an unknown workflow is a 404", async () => {
    expect((await call("POST /run/:name", "missing")).status).toBe(404);
  });
});

/** Approves "hi" as version 1 and "changed" as version 2. */
async function approveTwo(): Promise<void> {
  await call("POST /:name/approve", "report", { hash: definitionHash(current()), autoStart: true });
  await agentWrites("changed");
  await call("POST /:name/approve", "report", { hash: definitionHash(current()) });
}

describe("version history", () => {
  const restore = (version: number, hash: string | null) => call("POST /:name/restore", "report", { version, hash });
  const fileDefinition = async () => Bun.JSON5.parse(await fileText()) as DagWorkflowDefinition;

  test("lists the versions newest first and names approvers only to who may approve", async () => {
    await approveTwo();
    const list = async () => (await call("GET /:name/versions", "report")).json();
    expect(await list()).toMatchObject([
      { number: 2, approvedBy: "alice", origin: "file", current: true },
      { number: 1, approvedBy: "alice", origin: "file", current: false },
    ]);
    mayTest = false;
    expect(await list()).toMatchObject([{ approvedBy: null }, { approvedBy: null }]);
    expect((await call("GET /:name/versions", "missing")).status).toBe(404);
  });

  test("returns the definition of a version and of the file", async () => {
    await approveTwo();
    const read = async (ref: string) => {
      const h = handlers.get("GET /:name/versions/:ref")!;
      return h({ params: { name: "report", ref } } as unknown as Context) as Promise<Response>;
    };
    expect(await (await read("1")).json()).toMatchObject({ definition: { steps: { a: { prompt: "hi" } } } });
    expect(await (await read("file")).json()).toMatchObject({ hash: definitionHash(current()) });
    for (const ref of ["3", "x", "1.5"]) expect((await read(ref)).status).toBe(404);
  });

  test("restores an older version, keeping its number, the switch and the current group", async () => {
    await approveTwo();
    await patch("report", { group: "Reports" });
    expect((await restore(1, definitionHash(current()))).status).toBe(200);
    expect(await fileDefinition()).toMatchObject({ group: "Reports", steps: { a: { prompt: "hi" } } });
    expect(describeApproval(current())).toMatchObject({ state: "approved", version: 1 });
    expect(getBinding("report").autoStart).toBe(true);
  });

  test("refuses when the file changed since the user looked, or the version does not exist", async () => {
    await approveTwo();
    const seen = definitionHash(current());
    expect((await restore(9, seen)).status).toBe(404);
    await agentWrites("newer");
    expect((await restore(1, seen)).status).toBe(409);
    expect((await restore(1, null)).status).toBe(409);
    expect((await fileDefinition()).steps.a).toMatchObject({ prompt: "newer" });
  });

  test("restores a workflow whose file is gone, without overwriting another workflow's file", async () => {
    await approveTwo();
    rmSync(path.join(dir, "nightly.json5"));
    store.delete("report");
    await Bun.write(path.join(dir, "report.json5"), FILE.replace('"report"', '"other"'));
    expect(await withoutFile()).toEqual([{ name: "report", version: 2, approved: true, invalidFile: null, runs: 0 }]);
    expect((await restore(2, null)).status).toBe(200);
    expect(reloads.at(-1)).toBe("report-2.json5");
    expect(await Bun.file(path.join(dir, "report.json5")).text()).toContain('"other"');
    expect(await withoutFile()).toEqual([]);
  });

  test("restores over an invalid file", async () => {
    await approveTwo();
    await Bun.write(path.join(dir, "nightly.json5"), "{ name: ");
    store.delete("report");
    loadErrors = [{ file: "nightly.json5", name: "report", error: "bad" }];
    expect(await withoutFile()).toMatchObject([{ invalidFile: "nightly.json5" }]);
    expect((await restore(2, null)).status).toBe(200);
    expect(promptOf(await fileDefinition())).toBe("changed");
  });

  test("a workflow whose file is gone can be deleted for good", async () => {
    await approveTwo();
    rmSync(path.join(dir, "nightly.json5"));
    store.delete("report");
    expect((await call("DELETE /:name", "report")).status).toBe(200);
    expect(await withoutFile()).toEqual([]);
    expect((await call("DELETE /:name", "report")).status).toBe(404);
  });

  test("a workflow nobody approved stays listed with its runs when its file is gone", async () => {
    createRun(ensureVersion(current()).id);
    rmSync(path.join(dir, "nightly.json5"));
    store.delete("report");
    expect(await withoutFile()).toEqual([{ name: "report", version: 1, approved: false, invalidFile: null, runs: 1 }]);
    expect(await (await call("GET /:name/runs", "report")).json()).toMatchObject([{ runId: "run-1", version: 1 }]);
    expect((await restore(1, null)).status).toBe(200);
    expect(describeApproval(current()).state).toBe("approved");
    expect(getBinding("report").autoStart).toBe(false);
  });
});

describe("DELETE /:name", () => {
  test("takes the approval, the versions and the runs along", async () => {
    await approveTwo();
    createRun(null);
    expect(await (await call("GET /:name/stored", "report")).json()).toEqual({ runs: 1, activeRuns: 0, versions: 2 });
    expect((await call("DELETE /:name", "report")).status).toBe(200);
    expect(listVersions("report")).toEqual([]);
    expect(await (await call("GET /:name/stored", "report")).json()).toEqual({ runs: 0, activeRuns: 0, versions: 0 });
    expect(await Bun.file(path.join(dir, "nightly.json5")).exists()).toBe(false);
    expect(await withoutFile()).toEqual([]);
  });

  test("is refused while a run is active, and changes nothing", async () => {
    await approveTwo();
    liveRuns = true;
    expect((await call("DELETE /:name", "report")).status).toBe(409);
    expect(store.has("report")).toBe(true);
    expect(await Bun.file(path.join(dir, "nightly.json5")).exists()).toBe(true);
    expect(listVersions("report")).toHaveLength(2);
  });
});

describe("missing workflows", () => {
  test("a name without any file is a plain 404", async () => {
    const res = await patch("missing", { group: "G" });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Workflow not found" });
  });

  test("a name whose file is invalid names the file and the reason", async () => {
    const loadError = { file: "broken.json5", name: "broken", error: "/edges: Expected array" };
    loadErrors = [loadError];
    const res = await patch("broken", { group: "G" });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: 'Workflow "broken" is not loaded because broken.json5 is invalid: /edges: Expected array',
      loadError,
    });
  });
});

describe("GET /meta/names", () => {
  test("lists the loaded workflows by name", async () => {
    store.set("backup", { ...store.get("report")!, name: "backup" });
    const res = await handlers.get("GET /meta/names")!({} as Context);
    expect(await (res as Response).json()).toEqual(["backup", "report"]);
  });
});
