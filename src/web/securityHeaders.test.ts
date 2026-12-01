import { describe, expect, test } from "bun:test";
import { Elysia } from "elysia";
import { compression } from "./compression";
import { CONTENT_SECURITY_POLICY, STRICT_TRANSPORT_SECURITY, securityHeaders } from "./securityHeaders";

const HTML = `<!doctype html><html><head><title>x</title></head><body>${"x".repeat(2048)}</body></html>`;

/** An app shaped like the server: headers first, compression, an early-return hook and assorted handlers. */
function buildApp() {
  return new Elysia()
    .use(securityHeaders())
    .use(compression())
    .onRequest(({ request }) => {
      if (new URL(request.url).pathname === "/portal") return Response.redirect("http://palim.test/portal/", 302);
    })
    .get("/", () => new Response(HTML, { headers: { "content-type": "text/html; charset=utf-8" } }))
    .get("/api/json", () => ({ ok: true }))
    .get(
      "/ext/page",
      () =>
        new Response("<p>own</p>", {
          headers: { "content-type": "text/html", "content-security-policy": "default-src 'none'" },
        }),
    )
    .get("/api/denied", ({ status }) => status(401, { error: "Unauthorized" }));
}

/** Fetches `path` from the app (HTTP unless `https`), asking for compressed responses. */
const get = (path: string, https = false) =>
  buildApp().handle(
    new Request(`${https ? "https" : "http"}://palim.test${path}`, { headers: { "accept-encoding": "br, gzip" } }),
  );

describe("securityHeaders", () => {
  test.each(["/", "/api/json", "/api/denied", "/missing", "/portal"])("sets the CSP on %s", async (path) => {
    const res = await get(path);
    expect(res.headers.get("content-security-policy")).toBe(CONTENT_SECURITY_POLICY);
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("same-origin");
  });

  test("keeps the headers on a compressed HTML page", async () => {
    const res = await get("/");
    expect(res.headers.get("content-encoding")).toBe("br");
    expect(res.headers.get("content-security-policy")).toBe(CONTENT_SECURITY_POLICY);
  });

  test("keeps a route's own policy", async () => {
    expect((await get("/ext/page")).headers.get("content-security-policy")).toBe("default-src 'none'");
  });

  test("sends HSTS only over HTTPS", async () => {
    expect((await get("/")).headers.get("strict-transport-security")).toBeNull();
    expect((await get("/", true)).headers.get("strict-transport-security")).toBe(STRICT_TRANSPORT_SECURITY);
  });

  test("forbids inline scripts and framing", () => {
    const directives = new Map(
      CONTENT_SECURITY_POLICY.split("; ").map((d) => [d.split(" ")[0], d.split(" ").slice(1)] as const),
    );
    expect(directives.get("script-src")).toEqual(["'self'"]);
    expect(directives.get("frame-ancestors")).toEqual(["'none'"]);
    expect(directives.get("object-src")).toEqual(["'none'"]);
  });
});
