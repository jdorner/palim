// @ts-check
/**
 * Shows screenshots at the size they had on screen.
 *
 * The screenshot pipeline captures at 2× device pixels, so a 380 px wide panel
 * is a 760 px wide PNG. Without a size, Astro shows it 760 px wide: twice as
 * large as in the app. This plugin gives every image under
 * `assets/screenshots/` half its pixel size as width and height, and asks
 * Astro for a 1× and a 2× variant, so it stays sharp on high-density screens.
 *
 * It must run before Astro's own image handling, which user rehype plugins do.
 *
 * @module
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { visit } from "unist-util-visit";

/** Device pixel ratio of the screenshots (`VIEWPORT.scale` in `scripts/screenshots/index.ts`). */
const SCALE = 2;

/**
 * Reads width and height from a PNG's IHDR chunk.
 *
 * @param {string} file - Path of the PNG
 * @returns {{ width: number; height: number }} Its size in pixels
 */
function pngSize(file) {
  const header = readFileSync(file).subarray(0, 24);
  return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
}

/**
 * The rehype plugin.
 *
 * It writes the image reference that Astro's own `rehypeImages` would write
 * (`__ASTRO_IMAGE_`, the props for `getImage` as JSON) and drops `src`, which
 * makes `rehypeImages` skip the image. Going through `node.properties`
 * instead would turn the `densities` list into the string `"1 2"`.
 *
 * @returns {(tree: import("hast").Root, file: import("vfile").VFile) => void} The transformer
 */
export default function rehypeScreenshotSize() {
  return (tree, file) => {
    /** How often each `src` occurred so far, as `rehypeImages` counts it. */
    const occurrences = new Map();
    visit(tree, "element", (node) => {
      if (node.tagName !== "img") return;
      const src = node.properties?.src;
      if (typeof src !== "string") return;
      const index = occurrences.get(src) ?? 0;
      occurrences.set(src, index + 1);
      if (!src.includes("assets/screenshots/") || !src.endsWith(".png") || !file.path) return;
      const decoded = decodeURI(src);
      const { width, height } = pngSize(path.resolve(path.dirname(file.path), decoded));
      const { src: _src, className, ...rest } = node.properties;
      node.properties = {
        ...(className ? { className } : {}),
        __ASTRO_IMAGE_: JSON.stringify({
          ...rest,
          src: decoded,
          width: Math.round(width / SCALE),
          height: Math.round(height / SCALE),
          densities: [1, SCALE],
          index,
        }),
      };
    });
  };
}
