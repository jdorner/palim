/**
 * Unit tests for the secret vault key derivation utility.
 */

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deriveMasterKey } from "./secretFactory";

const PRIVATE_KEY = "4f".repeat(32);
const tmp = mkdtempSync(join(tmpdir(), "palim-secret-factory-"));
let fileCounter = 0;

/** Write an `.env.keys` file with the given content and return its path. */
async function envKeysFile(content: string): Promise<string> {
  const path = join(tmp, `env-keys-${fileCounter++}`);
  await Bun.write(path, content);
  return path;
}

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("deriveMasterKey", () => {
  let originalEnv: string | undefined;

  beforeEach(() => {
    originalEnv = process.env.SECRETS_MASTER_KEY;
  });

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.SECRETS_MASTER_KEY;
    } else {
      process.env.SECRETS_MASTER_KEY = originalEnv;
    }
  });

  describe("SECRETS_MASTER_KEY", () => {
    test("accepts a valid 32-byte hex key without legacy keys", async () => {
      process.env.SECRETS_MASTER_KEY = "a".repeat(64);

      const result = await deriveMasterKey(join(tmp, "missing"));
      expect(result?.key).toEqual(Buffer.alloc(32, 0xaa));
      expect(result?.legacyKeys).toEqual([]);
    });

    test("truncates a longer hex key to 32 bytes", async () => {
      process.env.SECRETS_MASTER_KEY = "ab".repeat(64);

      const result = await deriveMasterKey(join(tmp, "missing"));
      expect(result?.key).toEqual(Buffer.alloc(32, 0xab));
    });

    test("accepts a base64 key and truncates it to 32 bytes", async () => {
      process.env.SECRETS_MASTER_KEY = Buffer.alloc(48, 0xcd).toString("base64");

      const result = await deriveMasterKey(join(tmp, "missing"));
      expect(result?.key).toEqual(Buffer.alloc(32, 0xcd));
    });

    test.each([
      ["hex", "a".repeat(20)],
      ["base64", Buffer.alloc(16, 0xff).toString("base64")],
    ])("returns undefined for a %s key shorter than 32 bytes", async (_, value) => {
      process.env.SECRETS_MASTER_KEY = value;

      expect(await deriveMasterKey(join(tmp, "missing"))).toBeUndefined();
    });

    test("takes precedence over .env.keys", async () => {
      process.env.SECRETS_MASTER_KEY = "a".repeat(64);
      const path = await envKeysFile(`DOTENV_PRIVATE_KEY=${PRIVATE_KEY}\n`);

      expect((await deriveMasterKey(path))?.key).toEqual(Buffer.alloc(32, 0xaa));
    });
  });

  describe(".env.keys", () => {
    beforeEach(() => {
      delete process.env.SECRETS_MASTER_KEY;
    });

    test("returns undefined when no key source exists", async () => {
      expect(await deriveMasterKey(join(tmp, "missing"))).toBeUndefined();
    });

    test("derives a 32-byte key from DOTENV_PRIVATE_KEY", async () => {
      const result = await deriveMasterKey(await envKeysFile(`DOTENV_PRIVATE_KEY=${PRIVATE_KEY}\n`));

      expect(result?.key.length).toBe(32);
      expect(result?.legacyKeys).toHaveLength(1);
    });

    test("ignores comments, whitespace, quoting and other entries", async () => {
      const plain = await deriveMasterKey(await envKeysFile(`DOTENV_PRIVATE_KEY=${PRIVATE_KEY}`));
      const decorated = await deriveMasterKey(
        await envKeysFile(
          `#/--- private decryption keys ---/\n\n# .env\nDOTENV_PRIVATE_KEY="${PRIVATE_KEY}"\n\n# .env.production\nDOTENV_PRIVATE_KEY_PRODUCTION=${"11".repeat(32)}\n`,
        ),
      );

      expect(decorated?.key).toEqual(plain!.key);
      // The legacy whole-file derivation is what used to change on such edits.
      expect(decorated?.legacyKeys[0]).not.toEqual(plain!.legacyKeys[0]);
    });

    test("changes when the private key changes", async () => {
      const a = await deriveMasterKey(await envKeysFile(`DOTENV_PRIVATE_KEY=${PRIVATE_KEY}\n`));
      const b = await deriveMasterKey(await envKeysFile(`DOTENV_PRIVATE_KEY=${"5e".repeat(32)}\n`));

      expect(a?.key).not.toEqual(b!.key);
    });

    test("returns the whole-file derivation of earlier versions as legacy key", async () => {
      const content = `# .env\nDOTENV_PRIVATE_KEY=${PRIVATE_KEY}\n`;
      const ikm = await crypto.subtle.importKey("raw", new TextEncoder().encode(content), "HKDF", false, [
        "deriveBits",
      ]);
      const v1 = await crypto.subtle.deriveBits(
        {
          name: "HKDF",
          hash: "SHA-256",
          salt: new Uint8Array(0),
          info: new TextEncoder().encode("palim-secret-vault-v1"),
        },
        ikm,
        256,
      );

      const result = await deriveMasterKey(await envKeysFile(content));
      expect(result?.legacyKeys).toEqual([Buffer.from(v1)]);
    });

    test("returns undefined when the file has no DOTENV_PRIVATE_KEY", async () => {
      expect(
        await deriveMasterKey(await envKeysFile(`DOTENV_PRIVATE_KEY_PRODUCTION=${PRIVATE_KEY}\n`)),
      ).toBeUndefined();
    });
  });
});
