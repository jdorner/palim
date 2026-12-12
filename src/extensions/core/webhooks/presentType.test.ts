import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PresentEntry } from "@shared/present";
import { buildPresentCommand } from "@src/present";
import type { CommandContext } from "just-bash";
import { receiveUrl, registerWebhookPresentType } from "./presentType";
import type { WebhookRegistration } from "./types";

const ctx = {} as CommandContext;

const github: WebhookRegistration = {
  slug: "github",
  name: "GitHub pushes",
  authType: "hmac-sha256",
  secret: "s3cret-value",
  headerName: "X-Hub-Signature-256",
  enabled: false,
  createdAt: 0,
};

let unregister: () => void;

beforeEach(() => {
  unregister = registerWebhookPresentType({
    findWebhook: (slug) => (slug === github.slug ? github : undefined),
    origin: () => "https://palim.example/",
  });
});

afterEach(() => unregister());

describe("webhook card type", () => {
  test("builds the receive URL from the public origin", () => {
    expect(receiveUrl("https://palim.example/", "github")).toBe("https://palim.example/ext/webhooks/receive/github");
  });

  test("present shows an existing webhook with its URL, never its secret", async () => {
    const buffer: PresentEntry[] = [];
    const result = await buildPresentCommand(buffer)(["webhook", "github"], ctx);
    expect(result.exitCode).toBe(0);
    expect(buffer[0]?.summary).toBe(
      'Webhook github "GitHub pushes" (hmac-sha256, disabled): POST https://palim.example/ext/webhooks/receive/github',
    );
    expect(result.stdout).not.toContain(github.secret);
  });

  test("present records a proposal and refuses a secret or a bad slug", async () => {
    const buffer: PresentEntry[] = [];
    const present = buildPresentCommand(buffer);
    expect(
      (await present(["webhook", "stripe", "--data", '{"name":"Stripe","authType":"bearer"}'], ctx)).exitCode,
    ).toBe(0);
    expect(buffer[0]?.summary).toContain("Proposed webhook stripe (bearer)");

    const secret = await present(["webhook", "stripe", "--data", '{"secret":"abcdefgh"}'], ctx);
    expect(secret.exitCode).toBe(1);
    const none = await present(["webhook", "stripe", "--data", '{"authType":"none"}'], ctx);
    expect(none.exitCode).toBe(1);
    const bad = await present(["webhook", "Bad_Slug"], ctx);
    expect(bad.stderr).toContain("invalid webhook slug");
    expect(buffer).toHaveLength(1);
  });
});
