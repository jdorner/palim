import { describe, expect, test } from "bun:test";
import { HubError } from "./errors";
import { GIT_REPOSITORY_ENV_VARS, gitEnv, tryGit } from "./git";

describe("tryGit", () => {
  test("returns null when git answers no", async () => {
    expect(await tryGit(["rev-parse", "--verify", "--quiet", "refs/heads/does-not-exist^{commit}"])).toBeNull();
  });

  test("throws when git times out instead of answering no", async () => {
    const run = tryGit(["-c", "alias.slow=!sleep 5", "slow"], { timeoutMs: 50 });
    await expect(run).rejects.toBeInstanceOf(HubError);
    await expect(run).rejects.toThrow(/timed out/);
  });
});

describe("gitEnv", () => {
  test("lists every variable that points git at a repository", () => {
    const local = Bun.spawnSync(["git", "rev-parse", "--local-env-vars"]).stdout.toString().trim().split("\n");
    expect<string[]>([...GIT_REPOSITORY_ENV_VARS].sort()).toEqual(local.sort());
  });

  test("drops an inherited GIT_DIR so git uses its working directory", () => {
    const saved = process.env.GIT_DIR;
    process.env.GIT_DIR = "/somewhere/else/.git";
    try {
      expect(gitEnv().GIT_DIR).toBeUndefined();
      expect(gitEnv("token").GIT_DIR).toBeUndefined();
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = saved;
    }
  });
});
