/**
 * Fixed paths inside the agent sandbox. Kept apart from `sandbox.ts` so code
 * the sandbox itself imports (the `present` program) can use them.
 *
 * @module
 */

/** The sandbox user's home directory. */
export const SANDBOX_HOME_DIR = "/home/user";

/** Where `AGENT_WORK_DIR` is mounted read/write in the sandbox (the shell's start directory). */
export const SANDBOX_WORK_DIR = `${SANDBOX_HOME_DIR}/work`;
