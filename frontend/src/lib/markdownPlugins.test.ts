import { describe, expect, test } from "bun:test";
import mermaid from "@comark/plugin-beautiful-mermaid";
import rangi from "@comark/plugin-rangi";
import { renderMermaidSVG } from "beautiful-mermaid";
import { parseMarkdown } from "comark";
import { githubDark, githubLight } from "rangi/themes";
import { createMarkdownPlugins, MARKDOWN_PARSER_OPTIONS } from "./markdownPlugins";

/** The plugin lists the render sites use: chat (with highlighting and Mermaid) and the portal. */
const SITES = {
  chat: () =>
    createMarkdownPlugins([rangi({ theme: { light: githubLight, dark: githubDark }, preStyles: true }), mermaid()]),
  portal: () => createMarkdownPlugins(),
};

/** Payloads that produced script-capable elements before (TD-02, TD-03). */
const PAYLOADS = [
  '<iframe src="javascript:alert(1)"></iframe>',
  '<a href="javascript:alert(1)">x</a>',
  '<img src=x onerror="alert(1)">',
  "<script>alert(1)</script>",
  '<form action="javascript:alert(1)"><button>x</button></form>',
  '::iframe{src="javascript:alert(1)"}\n::',
  ':iframe{src="javascript:alert(1)"}',
  "::script\nalert(1)\n::",
  ':img{src="x" onerror="alert(1)"}',
  '::div{onclick="alert(1)"}\nx\n::',
  ':a{href="javascript:alert(1)"}',
  ':a{href="JaVaScRiPt:alert(1)"}',
  ':a{href="vbscript:msgbox(1)"}',
  '::form{action="javascript:alert(1)"}\n::',
  ':object{data="javascript:alert(1)"}',
  ':embed{src="javascript:alert(1)"}',
  ':base{href="https://evil.example/"}',
  ':meta{http-equiv="refresh" content="0;url=javascript:alert(1)"}',
  "::style\nbody{display:none}\n::",
  "[x](javascript:alert(1))",
];

/** Element tags that must never reach the renderer. */
const FORBIDDEN_TAGS = new Set(["script", "iframe", "form", "object", "embed", "base", "meta", "link", "style"]);

type Node = string | [string, Record<string, unknown>, ...Node[]];

/** Collects every element of a parsed tree, depth first. */
function elements(nodes: Node[]): Array<[string, Record<string, unknown>]> {
  const out: Array<[string, Record<string, unknown>]> = [];
  for (const node of nodes) {
    if (typeof node === "string") continue;
    const [tag, attrs, ...children] = node;
    out.push([tag, attrs]);
    out.push(...elements(children));
  }
  return out;
}

/** Parses markdown with a site's plugin list. */
async function parse(markdown: string, site: keyof typeof SITES): Promise<Node[]> {
  const doc = await parseMarkdown(markdown, { ...MARKDOWN_PARSER_OPTIONS, plugins: SITES[site]() });
  return doc.nodes as Node[];
}

for (const site of Object.keys(SITES) as Array<keyof typeof SITES>) {
  describe(`markdown plugins (${site})`, () => {
    test.each(PAYLOADS)("leaves no script-capable element for %p", async (payload) => {
      for (const [tag, attrs] of elements(await parse(payload, site))) {
        expect(FORBIDDEN_TAGS.has(tag)).toBe(false);
        for (const [key, value] of Object.entries(attrs)) {
          expect(key.toLowerCase().startsWith("on")).toBe(false);
          if (typeof value === "string") expect(value).not.toMatch(/^\s*(javascript|vbscript):/i);
        }
      }
    });

    test("renders raw HTML as literal text", async () => {
      expect(await parse("<b>bold</b>", site)).toEqual([["p", {}, "<b>bold</b>"]]);
    });

    test("keeps links, alerts and task lists", async () => {
      const tags = elements(await parse("[x](https://example.com)\n\n> [!NOTE]\n> hi\n\n- [x] done", site));
      expect(tags).toContainEqual(["a", { href: "https://example.com" }]);
      expect(tags.some(([tag, attrs]) => tag === "blockquote" && attrs.as === "note")).toBe(true);
      expect(tags.some(([tag]) => tag === "input")).toBe(true);
    });

    test("keeps braces after tokens (no attributes plugin)", async () => {
      expect(await parse('exec {"command":"ls"}', site)).toEqual([["p", {}, 'exec {"command":"ls"}']]);
    });

    test.each([
      ["> [!NOTE]\n> hi", [["blockquote", { as: "note" }, "hi"]]],
      ["> [!warning] text **b**", [["blockquote", { as: "warning" }, "text ", ["strong", {}, "b"]]]],
      ["> [!TIP]\n>\n> para2", [["blockquote", { as: "tip" }, ["p", {}, "para2"]]]],
      ["> [!NOPE] x", [["blockquote", {}, "[!NOPE] x"]]],
      ["[!NOTE] not a quote", [["p", {}, "[!NOTE] not a quote"]]],
    ])("renders alert %p", async (markdown, expected) => {
      expect(await parse(markdown, site)).toEqual(expected as Node[]);
    });

    test("keeps square brackets as text (no components plugin)", async () => {
      const text = '{"books":[{"isbn":"string"}]} and ["x"] is a list';
      expect(await parse(text, site)).toEqual([["p", {}, text]]);
    });
  });
}

describe("markdown plugins (chat extras)", () => {
  test("still highlights code and parses Mermaid", async () => {
    const nodes = await parse("```ts\nconst a = 1;\n```\n\n```mermaid\ngraph TD; A-->B\n```", "chat");
    const tags = elements(nodes).map(([tag]) => tag);
    expect(tags).toContain("pre");
    expect(tags).toContain("span");
    expect(tags).toContain("mermaid");
  });
});

/**
 * Diagram sources that try to break out of a label, edge label, style or
 * class definition. The Mermaid component inserts the rendered SVG with
 * `{@html}`, the last such sink, so its output must stay inert.
 */
const MERMAID_PAYLOADS = [
  'graph TD\nA["\\"><script>alert(1)</script>"]-->B',
  'graph TD\nA["<img src=x onerror=alert(1)>"]-->B',
  'graph TD\nA-->|"\\"><svg onload=alert(1)>"|B',
  'graph TD\nA["x"] --> B\nstyle A fill:"onload=alert(1)',
  'graph TD\nA-->B\nstyle A fill:red;" onload="alert(1)',
  "graph TD\nA-->B\nstyle A fill:</style><script>alert(1)</script>",
  'graph TD\nA-->B\nclassDef x fill:red" onload="alert(1)\nclass A x',
  "sequenceDiagram\nA->>B: <script>alert(1)</script>",
  'stateDiagram-v2\n[*] --> S1: "><script>alert(1)</script>',
  'classDiagram\nclass A["\\"><script>alert(1)</script>"]',
];

/** Element tags that must never appear in a rendered diagram. */
const FORBIDDEN_SVG_TAGS = new Set([...FORBIDDEN_TAGS].filter((tag) => tag !== "style").concat("foreignobject"));

/** Parses an SVG string with a real HTML parser and returns every element's tag and attributes. */
async function svgElements(svg: string): Promise<Array<[string, Array<[string, string]>]>> {
  const out: Array<[string, Array<[string, string]>]> = [];
  const rewriter = new HTMLRewriter().on("*", {
    element(el) {
      out.push([el.tagName.toLowerCase(), [...el.attributes]]);
    },
  });
  await rewriter.transform(new Response(svg)).text();
  return out;
}

describe("Mermaid rendering", () => {
  test.each(MERMAID_PAYLOADS)("renders %p without a script-capable element", async (source) => {
    let svg: string;
    try {
      svg = renderMermaidSVG(source);
    } catch {
      return; // Rejected sources render the error text, not SVG.
    }
    const elements = await svgElements(svg);
    expect(elements.length).toBeGreaterThan(0);
    for (const [tag, attrs] of elements) {
      expect(FORBIDDEN_SVG_TAGS.has(tag)).toBe(false);
      for (const [key, value] of attrs) {
        expect(key.toLowerCase().startsWith("on")).toBe(false);
        expect(value).not.toMatch(/^\s*(javascript|vbscript):/i);
      }
    }
  });

  test("keeps the payload as text", async () => {
    const svg = renderMermaidSVG('graph TD\nA["<script>alert(1)</script>"]-->B');
    expect(svg).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });
});
