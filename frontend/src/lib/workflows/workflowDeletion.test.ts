import { describe, expect, test } from "bun:test";
import { describeWorkflowDeletion } from "./workflowDeletion";

const answering = (body: unknown, status = 200) =>
  (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("describeWorkflowDeletion", () => {
  test("names the runs and versions that go with the workflow", async () => {
    const { text } = await describeWorkflowDeletion(answering({ runs: 8, activeRuns: 0, versions: 1 }), "report");
    expect(text).toContain("report");
    expect(text).toContain("8 runs, 1 version.");
  });

  test("leaves out what there is none of", async () => {
    const { text } = await describeWorkflowDeletion(answering({ runs: 0, activeRuns: 0, versions: 0 }), "report");
    expect(text).not.toContain("Deleted with it");
  });

  test("is not possible while a run is active", async () => {
    expect(await describeWorkflowDeletion(answering({ runs: 2, activeRuns: 1, versions: 1 }), "report")).toMatchObject({
      possible: false,
    });
  });

  test("warns in general when the numbers are not available", async () => {
    const { text } = await describeWorkflowDeletion(answering({}, 500), "report");
    expect(text).toContain("all its runs and versions");
  });
});
