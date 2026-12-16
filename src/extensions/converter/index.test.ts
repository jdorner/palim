/**
 * Tests for the converter extension's wait on its conversion jobs: a cancelled
 * `convert` step, or a timeout, cancels the conversion job instead of leaving
 * it running.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExtensionContext, StepExecutionContext, StepTypeHandler } from "@ext/types";
import { ReadWriteFs } from "just-bash";
import { createExtension } from "./index";

/** Bytes that `file-type` detects as a PNG. */
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00,
  0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00,
]);

/** Bytes that `file-type` detects as an AVIF image, which the converter cannot read. */
const AVIF_BYTES = new Uint8Array([
  0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66, 0x00, 0x00, 0x00, 0x00, 0x61, 0x76, 0x69,
  0x66, 0x6d, 0x69, 0x66, 0x31, 0x6d, 0x69, 0x61, 0x66,
]);

/** Fires a queue event as the managed queue does: with the job (or null when it is gone). */
type Emit = (event: "completed" | "failed", payload: Record<string, unknown>) => void;

/**
 * A loaded converter with a fake queue. By default its jobs never run;
 * `onAdd` can fire events while `add` is still running, and `emit` fires them later.
 */
async function loadConverter(
  timeoutMs = 60_000,
  onAdd?: (data: { requestId?: string }, emit: Emit) => Promise<void> | void,
) {
  const cancelled: { jobId: string; reason?: string }[] = [];
  const steps = new Map<string, StepTypeHandler>();
  const handlers = new Map<string, (payload: Record<string, unknown>) => void>();
  const emit: Emit = (event, payload) => handlers.get(event)?.(payload);
  const queue = {
    add: async (_name: string, data: { requestId?: string }) => {
      await onAdd?.(data, emit);
      return "job-1";
    },
    cancelJob: async (jobId: string, reason?: string) => {
      cancelled.push({ jobId, reason });
      return "cancelled";
    },
    onEvent: (event: string, handler: (payload: Record<string, unknown>) => void) => handlers.set(event, handler),
    close: async () => {},
  };
  const ctx = {
    log: { info() {}, warn() {}, error() {}, debug() {} },
    config: { get: <T>(key: string, fallback: T) => (key === "CONVERSION_TIMEOUT_MS" ? timeoutMs : fallback) as T },
    queues: { create: () => queue },
    stepTypes: { register: (type: string, handler: StepTypeHandler) => steps.set(type, handler) },
    routes: { register() {} },
  } as unknown as ExtensionContext;
  const extension = createExtension();
  await extension.initialize(ctx);
  return { extension, convert: steps.get("convert")!, cancelled, emit };
}

describe("converter conversion wait", () => {
  let workDir: string | undefined;

  afterEach(async () => {
    if (workDir) await rm(workDir, { recursive: true, force: true });
    workDir = undefined;
  });

  /** A step context over a work dir holding `scan.png`. */
  async function stepCtx(signal?: AbortSignal): Promise<StepExecutionContext> {
    workDir = await mkdtemp(path.join(tmpdir(), "palim-converter-"));
    await Bun.write(path.join(workDir, "scan.png"), PNG_BYTES);
    return {
      resolveTemplate: async (template: string) => ({ resolved: template, warnings: [] }),
      jobLog: async () => {},
      log: console as never,
      workDir,
      fs: new ReadWriteFs({ root: workDir }),
      signal,
    } as unknown as StepExecutionContext;
  }

  test("cancelling the step cancels the conversion job and fails with the cancel reason", async () => {
    const { extension, convert, cancelled } = await loadConverter();
    const controller = new AbortController();
    const running = convert.execute({ file: "scan.png" }, await stepCtx(controller.signal));
    await Bun.sleep(20);

    controller.abort(new Error("Cancelled by alice"));

    await expect(running).rejects.toThrow("Cancelled by alice");
    expect(cancelled).toEqual([{ jobId: "job-1", reason: "Cancelled by alice" }]);
    await extension.shutdown();
  });

  test("a timeout cancels the conversion job", async () => {
    const { extension, convert, cancelled } = await loadConverter(30);

    await expect(convert.execute({ file: "scan.png" }, await stepCtx())).rejects.toThrow("Conversion timed out");
    expect(cancelled).toEqual([{ jobId: "job-1", reason: "Conversion timed out" }]);
    await extension.shutdown();
  });
});

describe("converter waits for jobs that end before queue.add returns", () => {
  let workDir: string | undefined;

  afterEach(async () => {
    if (workDir) await rm(workDir, { recursive: true, force: true });
    workDir = undefined;
  });

  async function stepCtx(signal?: AbortSignal): Promise<StepExecutionContext> {
    workDir = await mkdtemp(path.join(tmpdir(), "palim-converter-"));
    await Bun.write(path.join(workDir, "scan.png"), PNG_BYTES);
    return {
      resolveTemplate: async (template: string) => ({ resolved: template, warnings: [] }),
      jobLog: async () => {},
      log: console as never,
      workDir,
      fs: new ReadWriteFs({ root: workDir }),
      signal,
    } as unknown as StepExecutionContext;
  }

  test("a job failing before add returns fails the step with its reason, not by timeout", async () => {
    const { extension, convert } = await loadConverter(60_000, (data, emit) =>
      emit("failed", { jobId: "job-1", failedReason: "unreadable image", job: { data } }),
    );

    await expect(convert.execute({ file: "scan.png" }, await stepCtx())).rejects.toThrow("unreadable image");
    await extension.shutdown();
  });

  test("a job completing before add returns delivers its result", async () => {
    const { extension, convert } = await loadConverter(60_000, (data, emit) =>
      emit("completed", { jobId: "job-1", returnvalue: { markdown: "# Scan" }, job: { data } }),
    );

    await expect(convert.execute({ file: "scan.png" }, await stepCtx())).resolves.toMatchObject({ markdown: "# Scan" });
    await extension.shutdown();
  });

  test("an event without its job is matched by the job ID", async () => {
    const { extension, convert, emit } = await loadConverter();
    const running = convert.execute({ file: "scan.png" }, await stepCtx());
    await Bun.sleep(20);

    emit("failed", { jobId: "job-1", failedReason: "gone", job: null });

    await expect(running).rejects.toThrow("gone");
    await extension.shutdown();
  });

  test("an abort while the job is being queued cancels the job once its ID is known", async () => {
    const controller = new AbortController();
    const { extension, convert, cancelled } = await loadConverter(60_000, async () => {
      controller.abort(new Error("Cancelled by alice"));
      await Bun.sleep(5);
    });

    await expect(convert.execute({ file: "scan.png" }, await stepCtx(controller.signal))).rejects.toThrow(
      "Cancelled by alice",
    );
    expect(cancelled).toEqual([{ jobId: "job-1", reason: "Cancelled: the request was abandoned" }]);
    await extension.shutdown();
  });
});

describe("converter supported file types", () => {
  test("an image type it cannot read fails at once, without queuing a job", async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), "palim-converter-"));
    try {
      await Bun.write(path.join(workDir, "photo.avif"), AVIF_BYTES);
      let queued = 0;
      const { extension, convert } = await loadConverter(60_000, () => {
        queued++;
      });
      const ctx = {
        resolveTemplate: async (template: string) => ({ resolved: template, warnings: [] }),
        jobLog: async () => {},
        log: console as never,
        workDir,
        fs: new ReadWriteFs({ root: workDir }),
      } as unknown as StepExecutionContext;

      await expect(convert.execute({ file: "photo.avif" }, ctx)).rejects.toThrow("Unsupported file type: image/avif");
      expect(queued).toBe(0);
      await extension.shutdown();
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });
});
