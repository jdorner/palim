import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createSandboxTools } from "./file";
import { createShell } from "./sandbox";

describe("exec tool", () => {
  // Regression: the exec tool ignored its abort signal, so cancelling a chat
  // job left a long command (a `grep -r` over gigabytes) running to the end.
  test("stops a running command when its signal aborts", async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), "exec-abort-"));
    try {
      const sh = await createShell({ skills: [], resolveSkill: () => undefined, workDir });
      const exec = createSandboxTools(sh).find((tool) => tool.name === "exec")!;
      const controller = new AbortController();
      setTimeout(() => controller.abort(new Error("Cancelled")), 50);

      const started = performance.now();
      const result = await exec.execute(
        "call-1",
        { command: "i=0; while [ $i -lt 5000 ]; do i=$((i+1)); sleep 0.001; done; echo done" },
        controller.signal,
      );

      expect(performance.now() - started).toBeLessThan(2000);
      const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
      expect(text).not.toContain("done");
      expect(result.details.exitCode).not.toBe(0);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });
});
