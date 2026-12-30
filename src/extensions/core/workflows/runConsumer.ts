/**
 * The identity a run uses for secrets and connections.
 *
 * @module
 */

import { workflowConsumer, workflowTestConsumer } from "@shared/consumers";

/**
 * Returns the consumer a run's secrets and connections are checked against.
 * A run of a definition nobody approved is `workflow-test:<name>`, which the
 * grants for the workflow (`workflow:<name>`, `workflow:*`) do not cover.
 *
 * @param workflowName - The run's workflow
 * @param run - The run record; a missing one counts as not approved
 * @returns The consumer identity
 */
export function consumerOfRun(workflowName: string, run: { testRun: boolean } | null | undefined): string {
  return run && !run.testRun ? workflowConsumer(workflowName) : workflowTestConsumer(workflowName);
}
