/**
 * Secret vault initialization utilities.
 *
 * Extracted from boot.ts to isolate crypto key derivation and vault
 * setup into a testable, focused module.
 *
 * @module
 */

import { join } from "node:path";
import { parse } from "@dotenvx/dotenvx";
import { PROJECT_DIR } from "@src/config";
import { mainLogger as log } from "@src/utils/logger";

/** Name of the `.env.keys` entry the vault master key is derived from. */
export const ENV_KEYS_PRIVATE_KEY_NAME = "DOTENV_PRIVATE_KEY";

/**
 * The vault master key plus earlier derivations of it that stored rows may
 * still be encrypted with.
 */
export interface MasterKey {
  /** The 32-byte AES master key to encrypt with. */
  key: Buffer;
  /**
   * Keys an older Palim version derived from the same source. The vault
   * re-encrypts rows it can only read with one of these (see `SecretVault.create`).
   */
  legacyKeys: Buffer[];
}

/**
 * Derive 32 bytes from `material` via HKDF-SHA256 with an empty salt.
 *
 * @param material - Input keying material
 * @param info - HKDF info string, which versions the derivation
 * @returns The derived 32-byte key
 */
async function hkdf(material: string, info: string): Promise<Buffer> {
  const ikm = new TextEncoder().encode(material);
  const baseKey = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: new TextEncoder().encode(info) },
    baseKey,
    256,
  );
  return Buffer.from(bits);
}

/**
 * Derives the master key for the SecretVault from the environment or the `.env.keys` file.
 *
 * Precedence:
 * 1. `SECRETS_MASTER_KEY` env var (hex or base64 decoded, must be >= 32 bytes)
 * 2. The parsed `DOTENV_PRIVATE_KEY` value in `.env.keys`, derived via HKDF-SHA256.
 *    Comments, whitespace and other entries in the file do not affect the key.
 *    The whole-file derivation of older versions is returned as a legacy key.
 * 3. Returns undefined if neither source is available
 *
 * @param envKeysPath - Path of the `.env.keys` file (defaults to the project's)
 * @returns The master key and its legacy derivations, or undefined if no key source is available
 */
export async function deriveMasterKey(envKeysPath = join(PROJECT_DIR, ".env.keys")): Promise<MasterKey | undefined> {
  // 1. Check SECRETS_MASTER_KEY environment variable
  const envKey = process.env.SECRETS_MASTER_KEY;
  if (envKey) {
    // Try hex first, then base64
    const decoded = /^[0-9a-fA-F]+$/.test(envKey) ? Buffer.from(envKey, "hex") : Buffer.from(envKey, "base64");

    if (decoded.length < 32) {
      log.error(`SECRETS_MASTER_KEY is too short: ${decoded.length} bytes (need >= 32)`);
      return undefined;
    }

    return { key: decoded.subarray(0, 32), legacyKeys: [] };
  }

  // 2. Check .env.keys file
  const envKeysFile = Bun.file(envKeysPath);
  if (await envKeysFile.exists()) {
    const rawContent = await envKeysFile.text();
    const privateKey = parse(rawContent, { processEnv: {} })[ENV_KEYS_PRIVATE_KEY_NAME]?.trim();
    if (!privateKey) {
      log.error(`${envKeysPath} has no ${ENV_KEYS_PRIVATE_KEY_NAME} entry to derive the vault master key from`);
      return undefined;
    }

    return {
      key: await hkdf(privateKey, "palim-secret-vault-v2"),
      // v1 hashed the raw file, so any edit to it changed the key.
      legacyKeys: [await hkdf(rawContent, "palim-secret-vault-v1")],
    };
  }

  // 3. No key source available
  return undefined;
}
