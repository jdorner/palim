import { describe, expect, test } from "bun:test";
import { FailureLimiter } from "./failureLimiter";

const refuse = () => new Response(null, { status: 401 });
const status = (result: unknown) => (result instanceof Response ? result.status : result);

describe("FailureLimiter", () => {
  test("passing requests never count", async () => {
    const limiter = new FailureLimiter({ max: 2 });
    for (let i = 0; i < 50; i++) expect(await limiter.guard("a", () => "ok")).toBe("ok");
  });

  test("blocks a client after too many refusals, valid requests included, until the window ends", async () => {
    let now = 1000;
    const limiter = new FailureLimiter({ max: 2, windowMs: 60_000, now: () => now });
    expect(status(await limiter.guard("a", refuse))).toBe(401);
    now += 20_000;
    expect(status(await limiter.guard("a", refuse))).toBe(401);

    const blocked = (await limiter.guard("a", () => "ok")) as Response;
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBe("40");
    expect(await limiter.guard("b", () => "ok")).toBe("ok");

    now += 40_000;
    expect(await limiter.guard("a", () => "ok")).toBe("ok");
    expect(status(await limiter.guard("a", refuse))).toBe(401);
  });

  test("parallel guesses cannot exceed the limit, even when one is right", async () => {
    const limiter = new FailureLimiter({ max: 3 });
    const guesses = Array.from({ length: 20 }, (_, i) =>
      limiter.guard("a", async () => {
        await Bun.sleep(1);
        return i === 19 ? "ok" : refuse();
      }),
    );
    const results = (await Promise.all(guesses)).map(status);
    expect(results.filter((r) => r === 401)).toHaveLength(3);
    expect(results.filter((r) => r === 429)).toHaveLength(17);
  });

  test("forgets the oldest clients beyond the size cap", async () => {
    const limiter = new FailureLimiter({ max: 1, maxEntries: 2 });
    for (const client of ["a", "b", "c"]) await limiter.guard(client, refuse);
    expect(await limiter.guard("a", () => "ok")).toBe("ok");
    expect(status(await limiter.guard("b", () => "ok"))).toBe(429);
    expect(status(await limiter.guard("c", () => "ok"))).toBe(429);
  });
});
