// @ts-check
/**
 * Replaces settings markers in a page with tables generated from Palim's code.
 *
 * `scripts/generate-reference.ts` boots Palim, reads every bundled extension's
 * settings schema, and writes `src/generated/settings.json` (not committed).
 * This plugin turns the markers into Markdown at build time, so a page keeps
 * its hand-written prose while its settings cannot drift from the code:
 *
 * - `<!-- generated:settings <extension> -->` - the extension's settings with
 *   their environment variable, default, and description
 * - `<!-- generated:settings-all -->` - the same for every extension, one
 *   section each, for the configuration reference
 *
 * A marker for an unknown extension, or one without settings, fails the build.
 *
 * @module
 */

import { readFileSync } from "node:fs";

/** Where `generate-reference.ts` writes the settings data. */
const DATA_FILE = new URL("../generated/settings.json", import.meta.url);

/** Matches a marker comment and captures its kind and argument. */
const MARKER = /^<!--\s*generated:(settings|settings-all)(?:\s+([a-z0-9-]+))?\s*-->$/;

/**
 * @typedef {object} SettingRow
 * @property {string} key - Setting key in the schema
 * @property {string} title - Name shown in the UI
 * @property {string} env - Environment variable that overrides it
 * @property {string | null} default - Default value as text, or null for none
 * @property {boolean} builtinDefault - True when the default is a built-in text too long to show
 * @property {boolean} json - True when the environment variable takes JSON (lists, objects)
 * @property {string} description - What the setting does
 *
 * @typedef {object} ExtensionSettings
 * @property {string} name - Extension name
 * @property {string} label - Title of its docs page, else its name
 * @property {string | null} page - Docs page describing the extension, or null
 * @property {SettingRow[]} settings - Its settings, in schema order
 */

/** @type {Map<string, ExtensionSettings> | undefined} */
let cache;

/**
 * Loads the generated settings data once per build.
 *
 * @returns {Map<string, ExtensionSettings>} The extensions by name
 * @throws {Error} When the data has not been generated
 */
function load() {
  if (cache) return cache;
  let raw;
  try {
    raw = readFileSync(DATA_FILE, "utf8");
  } catch {
    throw new Error("src/generated/settings.json is missing: run `bun run generate` in docs-site/ first");
  }
  /** @type {{ extensions: ExtensionSettings[] }} */
  const data = JSON.parse(raw);
  cache = new Map(data.extensions.map((e) => [e.name, e]));
  return cache;
}

/**
 * Turns text with `inline code` and **bold** into phrasing nodes.
 *
 * @param {string} text - The text
 * @returns {import("mdast").PhrasingContent[]} The nodes
 */
function inline(text) {
  /** @type {import("mdast").PhrasingContent[]} */
  const nodes = [];
  for (const part of text.split(/(`[^`]+`|\*\*[^*]+\*\*)/)) {
    if (!part) continue;
    if (part.startsWith("`")) nodes.push({ type: "inlineCode", value: part.slice(1, -1) });
    else if (part.startsWith("**"))
      nodes.push({ type: "strong", children: [{ type: "text", value: part.slice(2, -2) }] });
    else nodes.push({ type: "text", value: part });
  }
  return nodes;
}

/**
 * Builds a table.
 *
 * @param {string[]} header - Column titles
 * @param {import("mdast").PhrasingContent[][][]} rows - Cells, each a list of phrasing nodes
 * @returns {import("mdast").Table} The table node
 */
function table(header, rows) {
  /** @param {import("mdast").PhrasingContent[][]} cells */
  const row = (cells) => ({
    type: /** @type {const} */ ("tableRow"),
    children: cells.map((children) => ({ type: /** @type {const} */ ("tableCell"), children })),
  });
  return {
    type: "table",
    align: header.map(() => null),
    children: [row(header.map((h) => [{ type: "text", value: h }])), ...rows.map(row)],
  };
}

/**
 * The settings table of one extension.
 *
 * @param {ExtensionSettings} ext - The extension
 * @returns {import("mdast").Table} The table
 */
function settingsTable(ext) {
  return table(
    ["Setting", "Environment variable", "Default", "Description"],
    ext.settings.map((s) => [
      [{ type: "text", value: s.title }],
      [{ type: "inlineCode", value: s.env }],
      s.default !== null
        ? [{ type: "inlineCode", value: s.default }]
        : [{ type: "text", value: s.builtinDefault ? "built-in text" : "none" }],
      inline(s.description),
    ]),
  );
}

/**
 * The sentence about environment variables below a settings table.
 *
 * @param {ExtensionSettings} ext - The extension
 * @returns {import("mdast").Paragraph} The paragraph
 */
function envNote(ext) {
  let text = "An environment variable takes precedence over the value saved in the UI; changing it needs a restart.";
  if (ext.settings.some((s) => s.json)) text += ' Lists are given as JSON, e.g. `["a","b"]`.';
  return { type: "paragraph", children: inline(text) };
}

/**
 * The nodes that replace `<!-- generated:settings <name> -->`.
 *
 * @param {ExtensionSettings | undefined} ext - The extension, if known
 * @param {string} name - The name in the marker
 * @returns {import("mdast").RootContent[]} The nodes
 * @throws {Error} When the extension is unknown or has no settings
 */
function extensionSection(ext, name) {
  if (!ext) throw new Error(`generated:settings: no bundled extension "${name}"`);
  if (ext.settings.length === 0) throw new Error(`generated:settings: extension "${name}" has no settings`);
  return [
    {
      type: "paragraph",
      children: inline(
        `Change these under **Settings > Extensions** (click **${ext.name}** or the gear icon next to it), or with the environment variable.`,
      ),
    },
    settingsTable(ext),
    envNote(ext),
  ];
}

/**
 * The nodes that replace `<!-- generated:settings-all -->`.
 *
 * @param {Map<string, ExtensionSettings>} all - Every extension
 * @returns {import("mdast").RootContent[]} The nodes
 */
function allSections(all) {
  /** @type {import("mdast").RootContent[]} */
  const nodes = [];
  for (const ext of [...all.values()].filter((e) => e.settings.length > 0)) {
    nodes.push({ type: "heading", depth: 3, children: [{ type: "text", value: ext.label }] });
    if (ext.page) {
      nodes.push({
        type: "paragraph",
        children: [
          { type: "text", value: "More on " },
          { type: "link", url: ext.page, children: [{ type: "text", value: "its page" }] },
          { type: "text", value: "." },
        ],
      });
    }
    nodes.push(settingsTable(ext));
  }
  return nodes;
}

/**
 * The remark plugin.
 *
 * @returns {(tree: import("mdast").Root) => void} The transformer
 */
export default function remarkGeneratedSettings() {
  return (tree) => {
    const children = tree.children;
    for (let i = children.length - 1; i >= 0; i--) {
      const node = children[i];
      if (node?.type !== "html") continue;
      const match = MARKER.exec(node.value.trim());
      if (!match) continue;
      const all = load();
      const replacement =
        match[1] === "settings-all" ? allSections(all) : extensionSection(all.get(match[2] ?? ""), match[2] ?? "");
      children.splice(i, 1, ...replacement);
    }
  };
}
