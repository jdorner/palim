/**
 * Tests for the extension setting name helpers shared by the config resolver
 * and the docs generator.
 */

import { describe, expect, test } from "bun:test";
import { camelCaseToEnvKey, envKeyToCamelCase, settingEnvVar } from "./extensions";

describe("extension setting names", () => {
  test("a camelCase property and its env key map to each other", () => {
    for (const [name, key] of [
      ["server", "SERVER"],
      ["maxPayloadSize", "MAX_PAYLOAD_SIZE"],
      ["maxImageSizeMb", "MAX_IMAGE_SIZE_MB"],
      ["resizeImagePx", "RESIZE_IMAGE_PX"],
      ["top10Items", "TOP10_ITEMS"],
    ] as const) {
      expect(camelCaseToEnvKey(name)).toBe(key);
      expect(envKeyToCamelCase(key)).toBe(name);
    }
  });

  test("a name with consecutive capitals does not survive the round trip", () => {
    expect(envKeyToCamelCase(camelCaseToEnvKey("maxURL"))).not.toBe("maxURL");
  });

  test("the env variable carries the extension name with dashes as underscores", () => {
    expect(settingEnvVar("error-workflow", "MONITORED_QUEUES")).toBe("EXT_ERROR_WORKFLOW_MONITORED_QUEUES");
    expect(settingEnvVar("converter", camelCaseToEnvKey("resizeImagePx"))).toBe("EXT_CONVERTER_RESIZE_IMAGE_PX");
  });
});
