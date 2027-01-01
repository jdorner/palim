import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  allowHostsFromSetting,
  BlockedTargetError,
  embeddedIPv4,
  findPrivateTarget,
  guardedFetch,
  type HostResolver,
  isBlockedAddress,
  parseAllowlist,
  RequestTimeoutError,
  resolveTargets,
  safeFetch,
} from "./safeFetch";
import { SELF_SIGNED_TEST_TLS } from "./selfSignedTestTls";

describe("isBlockedAddress", () => {
  test.each([
    "127.0.0.1",
    "127.255.255.254",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fd00::1",
    "fe80::1",
    "fe80::1%eth0",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:169.254.169.254",
    "::127.0.0.1",
    "64:ff9b::a00:1",
    "2002:c0a8:101::1",
    "not-an-ip",
  ])("blocks %s", (address) => {
    expect(isBlockedAddress(address)).toBe(true);
  });

  test.each([
    "8.8.8.8",
    "1.1.1.1",
    "172.32.0.1",
    "192.169.0.1",
    "2606:4700::1111",
    "::ffff:8.8.8.8",
    "2002:808:808::1",
  ])("allows %s", (address) => {
    expect(isBlockedAddress(address)).toBe(false);
  });
});

describe("embeddedIPv4", () => {
  test("extracts mapped, NAT64 and 6to4 addresses", () => {
    expect(embeddedIPv4("::ffff:10.0.0.1")).toBe("10.0.0.1");
    expect(embeddedIPv4("64:ff9b::7f00:1")).toBe("127.0.0.1");
    expect(embeddedIPv4("2002:a9fe:a9fe::")).toBe("169.254.169.254");
    expect(embeddedIPv4("2606:4700::1111")).toBeNull();
  });
});

describe("allowHostsFromSetting", () => {
  test("accepts arrays and comma or space separated strings", () => {
    expect(allowHostsFromSetting(["a", " b ", ""])).toEqual(["a", "b"]);
    expect(allowHostsFromSetting("a, b c")).toEqual(["a", "b", "c"]);
    expect(allowHostsFromSetting(undefined)).toEqual([]);
    expect(allowHostsFromSetting(42)).toEqual([]);
  });
});

describe("resolveTargets", () => {
  const resolveTo =
    (...addresses: string[]): HostResolver =>
    async () =>
      addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));

  test("refuses non-http schemes and credentials in the URL", async () => {
    const list = parseAllowlist();
    await expect(resolveTargets(new URL("file:///etc/passwd"), list, resolveTo())).rejects.toThrow(BlockedTargetError);
    await expect(resolveTargets(new URL("http://u:p@example.com/"), list, resolveTo("8.8.8.8"))).rejects.toThrow(
      "credentials",
    );
  });

  test("refuses a name with any private address among its answers", async () => {
    const run = resolveTargets(new URL("http://mixed.example/"), parseAllowlist(), resolveTo("8.8.8.8", "10.0.0.1"));
    await expect(run).rejects.toThrow("10.0.0.1");
  });

  test("refuses a name that does not resolve", async () => {
    const failing: HostResolver = async () => {
      throw new Error("ENOTFOUND");
    };
    await expect(resolveTargets(new URL("http://nope.example/"), parseAllowlist(), failing)).rejects.toThrow(
      "Cannot resolve",
    );
  });

  test("lets allowlisted names, suffixes and ranges through", async () => {
    const list = parseAllowlist(["llm.lan", ".corp.example", "192.168.1.0/24", "[fd00::5]"]);
    await expect(resolveTargets(new URL("http://LLM.lan/"), list, resolveTo("10.0.0.9"))).resolves.toEqual([
      { address: "10.0.0.9", family: 4 },
    ]);
    await expect(
      resolveTargets(new URL("http://wiki.corp.example/"), list, resolveTo("10.1.1.1")),
    ).resolves.toBeDefined();
    await expect(resolveTargets(new URL("http://printer/"), list, resolveTo("192.168.1.20"))).resolves.toBeDefined();
    await expect(resolveTargets(new URL("http://[fd00::5]/"), list, resolveTo())).resolves.toBeDefined();
    await expect(resolveTargets(new URL("http://192.168.2.1/"), list, resolveTo())).rejects.toThrow(BlockedTargetError);
    // A suffix entry does not match the bare domain.
    await expect(resolveTargets(new URL("http://corp.example/"), list, resolveTo("10.1.1.1"))).rejects.toThrow(
      BlockedTargetError,
    );
  });

  test("ignores malformed CIDR entries", () => {
    const list = parseAllowlist(["10.0.0.0/99", "10.0.0.0/x"]);
    expect(list.ranges.check("10.0.0.1", "ipv4")).toBe(false);
  });
});

describe("safeFetch", () => {
  let server: ReturnType<typeof Bun.serve>;
  let origin: string;
  const seen: {
    path: string;
    method: string;
    host: string | null;
    auth: string | null;
    key: string | null;
    body: string;
  }[] = [];
  /** Resolves every name to the IPv4 loopback, where the test server listens. */
  const toLoopback: HostResolver = async () => [{ address: "127.0.0.1", family: 4 }];

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url);
        seen.push({
          path: url.pathname,
          method: req.method,
          host: req.headers.get("host"),
          auth: req.headers.get("authorization"),
          key: req.headers.get("x-api-key"),
          body: await req.text(),
        });
        switch (url.pathname) {
          case "/hello":
            return new Response("hello");
          case "/big":
            return new Response("x".repeat(100_000));
          case "/slow":
            return new Promise<Response>(() => {});
          case "/see-other":
            return new Response(null, { status: 303, headers: { location: "/hello" } });
          case "/same-origin":
            return new Response(null, { status: 302, headers: { location: "/hello" } });
          case "/other-origin":
            return new Response(null, { status: 302, headers: { location: `http://other.test:${server.port}/hello` } });
          case "/loop":
            return new Response(null, { status: 302, headers: { location: "/loop" } });
          case "/to-metadata":
            return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } });
          default:
            return new Response("not found", { status: 404 });
        }
      },
    });
    origin = `http://app.test:${server.port}`;
  });

  afterAll(() => {
    server.stop(true);
  });

  const opts = { resolve: toLoopback, allowHosts: ["app.test", "other.test"] };

  test("connects to the checked address and keeps the original Host header", async () => {
    seen.length = 0;
    const res = await safeFetch(`${origin}/hello`, opts);
    expect(res.status).toBe(200);
    expect(res.text()).toBe("hello");
    expect(res.url).toBe(`${origin}/hello`);
    expect(seen[0]?.host).toBe(`app.test:${server.port}`);
  });

  test("refuses a private target that is not allowlisted", async () => {
    await expect(safeFetch(`${origin}/hello`, { resolve: toLoopback })).rejects.toThrow(BlockedTargetError);
  });

  test("checks every redirect hop", async () => {
    await expect(safeFetch(`${origin}/to-metadata`, opts)).rejects.toThrow("169.254.169.254");
  });

  test("turns a 303 into a body-less GET", async () => {
    seen.length = 0;
    const res = await safeFetch(`${origin}/see-other`, { ...opts, method: "POST", body: "payload" });
    expect(res.text()).toBe("hello");
    expect(seen.map((s) => [s.method, s.body])).toEqual([
      ["POST", "payload"],
      ["GET", ""],
    ]);
  });

  test("keeps credentials on a same-origin redirect and drops them across origins", async () => {
    seen.length = 0;
    await safeFetch(`${origin}/same-origin`, { ...opts, headers: { Authorization: "Bearer t" } });
    expect(seen.map((s) => s.auth)).toEqual(["Bearer t", "Bearer t"]);

    seen.length = 0;
    await safeFetch(`${origin}/other-origin`, { ...opts, headers: { Authorization: "Bearer t" } });
    expect(seen.map((s) => s.auth)).toEqual(["Bearer t", null]);
    expect(seen[1]?.host).toBe(`other.test:${server.port}`);
  });

  test("drops the extra credential headers across origins only", async () => {
    const withKey = { ...opts, headers: { "X-API-Key": "k" }, credentialHeaders: ["X-API-Key"] };
    seen.length = 0;
    await safeFetch(`${origin}/same-origin`, withKey);
    expect(seen.map((s) => s.key)).toEqual(["k", "k"]);

    seen.length = 0;
    await safeFetch(`${origin}/other-origin`, withKey);
    expect(seen.map((s) => s.key)).toEqual(["k", null]);
  });

  test("stops after maxRedirects", async () => {
    await expect(safeFetch(`${origin}/loop`, { ...opts, maxRedirects: 3 })).rejects.toThrow("Too many redirects");
  });

  test("returns the 3xx response itself with maxRedirects 0", async () => {
    const res = await safeFetch(`${origin}/same-origin`, { ...opts, maxRedirects: 0 });
    expect(res.status).toBe(302);
  });

  test("cuts the body at maxBytes", async () => {
    const res = await safeFetch(`${origin}/big`, { ...opts, maxBytes: 1000 });
    expect(res.body.byteLength).toBe(1000);
    expect(res.truncated).toBe(true);

    const full = await safeFetch(`${origin}/big`, opts);
    expect(full.body.byteLength).toBe(100_000);
    expect(full.truncated).toBe(false);
  });

  test("times out with a RequestTimeoutError", async () => {
    await expect(safeFetch(`${origin}/slow`, { ...opts, timeoutMs: 100 })).rejects.toThrow(RequestTimeoutError);
  });

  test("rethrows the caller's abort reason", async () => {
    const controller = new AbortController();
    const running = safeFetch(`${origin}/slow`, { ...opts, signal: controller.signal });
    setTimeout(() => controller.abort(new Error("cancelled")), 20);
    await expect(running).rejects.toThrow("cancelled");
  });

  describe("TLS certificates", () => {
    let secure: ReturnType<typeof Bun.serve>;
    let secureOrigin: string;

    beforeAll(() => {
      secure = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        tls: SELF_SIGNED_TEST_TLS,
        fetch: (req) => {
          const { pathname } = new URL(req.url);
          if (pathname === "/same") return new Response(null, { status: 302, headers: { location: "/hello" } });
          if (pathname === "/other") {
            return new Response(null, {
              status: 302,
              headers: { location: `https://other.test:${secure.port}/hello` },
            });
          }
          return new Response("secure");
        },
      });
      secureOrigin = `https://app.test:${secure.port}`;
    });

    afterAll(() => {
      secure.stop(true);
    });

    test("refuses a self-signed certificate by default", async () => {
      await expect(safeFetch(`${secureOrigin}/hello`, opts)).rejects.toThrow("self signed certificate");
    });

    test("allowSelfSigned accepts it, by name and by address, also after a same-origin redirect", async () => {
      const options = { ...opts, allowHosts: [...opts.allowHosts, "127.0.0.1"], allowSelfSigned: true };
      expect((await safeFetch(`${secureOrigin}/hello`, options)).text()).toBe("secure");
      expect((await safeFetch(`${secureOrigin}/same`, options)).text()).toBe("secure");
      expect((await safeFetch(`https://127.0.0.1:${secure.port}/hello`, options)).text()).toBe("secure");
    });

    test("allowSelfSigned does not cover a redirect to another origin", async () => {
      await expect(safeFetch(`${secureOrigin}/other`, { ...opts, allowSelfSigned: true })).rejects.toThrow(
        "self signed certificate",
      );
    });

    test("a verified request does not reuse an unverified connection", async () => {
      expect((await safeFetch(`${secureOrigin}/hello`, { ...opts, allowSelfSigned: true })).status).toBe(200);
      await expect(safeFetch(`${secureOrigin}/hello`, opts)).rejects.toThrow("self signed certificate");
    });
  });

  test("refuses an invalid URL", async () => {
    await expect(safeFetch("not a url", opts)).rejects.toThrow("Invalid URL");
  });
});

describe("guardedFetch", () => {
  const loopback = { address: "127.0.0.1", family: 4 };

  test("streams the response and shows the requested URL, not the pinned address", async () => {
    let finish = () => {};
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("first"));
              finish = () => controller.close();
            },
          }),
        ),
    });
    try {
      const url = `http://app.test:${server.port}/events`;
      const res = await guardedFetch({ allowHosts: ["app.test"], resolve: async () => [loopback] })(url);
      expect(res.url).toBe(url);
      // Readable while the response is still open.
      const chunk = await res.body!.getReader().read();
      expect(new TextDecoder().decode(chunk.value)).toBe("first");
      finish();
    } finally {
      server.stop(true);
    }
  });

  test("refuses a name that turns from a public to an internal address", async () => {
    let address = "93.184.216.34";
    const list = parseAllowlist();
    const resolve: HostResolver = async () => [{ address, family: 4 }];
    await expect(resolveTargets(new URL("http://rebind.test/"), list, resolve)).resolves.toHaveLength(1);
    address = "127.0.0.1";
    await expect(guardedFetch({ resolve })("http://rebind.test/")).rejects.toThrow(BlockedTargetError);
  });

  test("returns a redirect instead of following it", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Response(null, { status: 307, headers: { location: "http://169.254.169.254/" } }),
    });
    try {
      const res = await guardedFetch({ allowHosts: ["127.0.0.1"] })(`http://127.0.0.1:${server.port}/`);
      expect(res.status).toBe(307);
    } finally {
      server.stop(true);
    }
  });

  test("tries the next address when the first refuses the connection", async () => {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => new Response(await req.text()) });
    try {
      const resolve: HostResolver = async () => [{ address: "::1", family: 6 }, loopback];
      const res = await guardedFetch({ allowHosts: ["app.test"], resolve })(`http://app.test:${server.port}/`, {
        method: "POST",
        body: "payload",
      });
      expect(await res.text()).toBe("payload");
    } finally {
      server.stop(true);
    }
  });

  test("skips the certificate check only for the given origin", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      tls: SELF_SIGNED_TEST_TLS,
      fetch: () => new Response("ok"),
    });
    const origin = `https://127.0.0.1:${server.port}`;
    const send = (unverifiedOrigin: string) => guardedFetch({ allowHosts: ["127.0.0.1"], unverifiedOrigin })(origin);
    try {
      await expect(send("https://mcp.example")).rejects.toThrow("self signed certificate");
      expect((await send(origin)).status).toBe(200);
    } finally {
      server.stop(true);
    }
  });
});

describe("findPrivateTarget", () => {
  test("names the internal address, null for public, undefined when unknown", async () => {
    const mixed: HostResolver = async () => [
      { address: "8.8.8.8", family: 4 },
      { address: "10.0.0.1", family: 4 },
    ];
    expect(await findPrivateTarget("http://NAS.lan/x", mixed)).toEqual({ hostname: "nas.lan", address: "10.0.0.1" });
    expect(await findPrivateTarget("http://[::1]:80/")).toEqual({ hostname: "::1", address: "::1" });
    expect(await findPrivateTarget("https://8.8.8.8/")).toBeNull();
    expect(await findPrivateTarget("not a url")).toBeUndefined();
    const failing: HostResolver = async () => {
      throw new Error("ENOTFOUND");
    };
    expect(await findPrivateTarget("http://gone.test/", failing)).toBeUndefined();
  });
});
