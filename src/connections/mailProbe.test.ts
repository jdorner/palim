/**
 * Tests for the mail probe against small fake IMAP, POP3 and SMTP servers
 * on localhost: plain ones for the protocols, TLS ones for the certificate check.
 */

import { afterEach, describe, expect, test } from "bun:test";
import net from "node:net";
import tls from "node:tls";
import { SELF_SIGNED_TEST_TLS } from "@src/utils/selfSignedTestTls";
import { MailProbeError, type MailProtocol, probeMailServer, xoauth2 } from "./mailProbe";
import type { MailServerAccess } from "./types";

/** Answers one command line of a fake server; returns the lines to send back. */
type Script = (line: string) => string[];

/** Servers to close after each test. */
const servers: net.Server[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

/**
 * Starts a fake line-based server on a free localhost port.
 *
 * @param greeting - Lines sent on connect
 * @param script - Answers each received line
 * @param encrypted - Whether the server speaks TLS from the start, with a self-signed certificate
 * @returns The port and the lines received
 */
async function fakeServer(
  greeting: string[],
  script: Script,
  encrypted = false,
): Promise<{ port: number; received: string[] }> {
  const received: string[] = [];
  const onSocket = (socket: net.Socket) => {
    let buffer = "";
    socket.write(greeting.map((l) => `${l}\r\n`).join(""));
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let end = buffer.indexOf("\r\n");
      while (end !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        received.push(line);
        const answer = script(line);
        if (answer.length > 0) socket.write(answer.map((l) => `${l}\r\n`).join(""));
        end = buffer.indexOf("\r\n");
      }
    });
    socket.on("error", () => {});
  };
  const server = encrypted ? tls.createServer(SELF_SIGNED_TEST_TLS, onSocket) : net.createServer(onSocket);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as net.AddressInfo).port, received };
}

/**
 * A plain (unencrypted) server access for a fake server.
 *
 * @param port - The fake server's port
 * @param credential - Password or access token
 * @returns The server access
 */
function plain(port: number, credential: { password?: string; accessToken?: string }): MailServerAccess {
  return { host: "127.0.0.1", port, security: "none", allowSelfSigned: false, user: "me@example.com", ...credential };
}

/**
 * Runs a probe with a generous time limit.
 *
 * @param protocol - Protocol
 * @param server - Server access
 * @param timeoutMs - Time limit
 */
function probe(protocol: MailProtocol, server: MailServerAccess, timeoutMs = 2000): Promise<void> {
  return probeMailServer(protocol, server, AbortSignal.timeout(timeoutMs));
}

describe("probeMailServer (IMAP)", () => {
  const imap: Script = (line) => {
    if (line.startsWith('a2 LOGIN "me@example.com" "pa\\"ss"')) return ["a2 OK LOGIN completed"];
    if (line.startsWith("a2 LOGIN")) return ["a2 NO [AUTHENTICATIONFAILED] Invalid credentials"];
    if (line === `a2 AUTHENTICATE XOAUTH2 ${xoauth2("me@example.com", "good")}`) return ["a2 OK Success"];
    if (line.startsWith("a2 AUTHENTICATE")) return ["+ eyJzdGF0dXMiOiI0MDAifQ=="];
    if (line === "") return ["a2 NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)"];
    if (line.startsWith("a3 LOGOUT")) return ["* BYE", "a3 OK"];
    return [];
  };

  test("signs in with a quoted password and logs out", async () => {
    const { port, received } = await fakeServer(["* OK IMAP ready"], imap);
    await probe("imap", plain(port, { password: 'pa"ss' }));
    expect(received).toEqual(['a2 LOGIN "me@example.com" "pa\\"ss"', "a3 LOGOUT"]);
  });

  test("reports a refused password with the server's answer", async () => {
    const { port } = await fakeServer(["* OK IMAP ready"], imap);
    const err = await probe("imap", plain(port, { password: "wrong" })).catch((e) => e);
    expect(err).toBeInstanceOf(MailProbeError);
    expect(err.message).toBe("IMAP sign-in refused: NO [AUTHENTICATIONFAILED] Invalid credentials");
    expect(err.message).not.toContain("wrong");
  });

  test("signs in with XOAUTH2 and ends the error challenge of a refused token", async () => {
    const ok = await fakeServer(["* OK IMAP ready"], imap);
    await probe("imap", plain(ok.port, { accessToken: "good" }));

    const refused = await fakeServer(["* OK IMAP ready"], imap);
    const err = await probe("imap", plain(refused.port, { accessToken: "expired" })).catch((e) => e);
    expect(err.message).toContain("IMAP sign-in refused: NO [AUTHENTICATIONFAILED]");
    expect(refused.received[1]).toBe("");
  });

  test("refuses a server that does not greet with OK", async () => {
    const { port } = await fakeServer(["* BYE too many connections"], imap);
    const err = await probe("imap", plain(port, { password: "x" })).catch((e) => e);
    expect(err.message).toBe("IMAP server refused: * BYE too many connections");
  });

  test("refuses a user name with a line break", async () => {
    const { port } = await fakeServer(["* OK IMAP ready"], imap);
    const server = { ...plain(port, { password: "x" }), user: "me\r\na9 DELETE INBOX" };
    const err = await probe("imap", server).catch((e) => e);
    expect(err.message).toContain("line break");
  });
});

describe("probeMailServer (POP3)", () => {
  const pop3: Script = (line) => {
    if (line === "USER me@example.com") return ["+OK"];
    if (line === "PASS secret") return ["+OK logged in"];
    if (line.startsWith("PASS")) return ["-ERR authentication failed"];
    if (line === `AUTH XOAUTH2 ${xoauth2("me@example.com", "good")}`) return ["+OK Welcome"];
    if (line.startsWith("AUTH XOAUTH2")) return ["+ eyJzdGF0dXMiOiI0MDAifQ=="];
    if (line === "") return ["-ERR [AUTH] Invalid credentials"];
    if (line === "QUIT") return ["+OK bye"];
    return [];
  };

  test("signs in with USER/PASS", async () => {
    const { port, received } = await fakeServer(["+OK POP3 ready"], pop3);
    await probe("pop3", plain(port, { password: "secret" }));
    expect(received).toEqual(["USER me@example.com", "PASS secret", "QUIT"]);
  });

  test("reports a refused password", async () => {
    const { port } = await fakeServer(["+OK POP3 ready"], pop3);
    const err = await probe("pop3", plain(port, { password: "nope" })).catch((e) => e);
    expect(err.message).toBe("POP3 sign-in refused: -ERR authentication failed");
  });

  test("signs in with XOAUTH2 and reports a refused token", async () => {
    const ok = await fakeServer(["+OK POP3 ready"], pop3);
    await probe("pop3", plain(ok.port, { accessToken: "good" }));
    const refused = await fakeServer(["+OK POP3 ready"], pop3);
    const err = await probe("pop3", plain(refused.port, { accessToken: "bad" })).catch((e) => e);
    expect(err.message).toBe("POP3 sign-in refused: -ERR [AUTH] Invalid credentials");
  });
});

describe("probeMailServer (SMTP)", () => {
  const plainAuth = Buffer.from("\0me@example.com\0secret").toString("base64");
  const smtp: Script = (line) => {
    if (line === "EHLO palim") return ["250-smtp.example.com", "250-AUTH PLAIN XOAUTH2", "250 SIZE 1000"];
    if (line === `AUTH PLAIN ${plainAuth}`) return ["235 2.7.0 Accepted"];
    if (line.startsWith("AUTH PLAIN")) return ["535 5.7.8 Username and Password not accepted"];
    if (line === `AUTH XOAUTH2 ${xoauth2("me@example.com", "good")}`) return ["235 2.7.0 Accepted"];
    if (line.startsWith("AUTH XOAUTH2")) return ["334 eyJzdGF0dXMiOiI0MDAifQ=="];
    if (line === "") return ["535-5.7.8 Username and Password", "535 5.7.8 not accepted"];
    if (line === "QUIT") return ["221 bye"];
    return [];
  };

  test("signs in with AUTH PLAIN after a multi-line EHLO reply", async () => {
    const { port, received } = await fakeServer(["220-smtp.example.com", "220 ESMTP ready"], smtp);
    await probe("smtp", plain(port, { password: "secret" }));
    expect(received).toEqual(["EHLO palim", `AUTH PLAIN ${plainAuth}`, "QUIT"]);
  });

  test("reports a refused password with code and text", async () => {
    const { port } = await fakeServer(["220 ESMTP ready"], smtp);
    const err = await probe("smtp", plain(port, { password: "nope" })).catch((e) => e);
    expect(err.message).toBe("SMTP sign-in refused: 535 5.7.8 Username and Password not accepted");
  });

  test("signs in with XOAUTH2 and joins a multi-line refusal", async () => {
    const ok = await fakeServer(["220 ESMTP ready"], smtp);
    await probe("smtp", plain(ok.port, { accessToken: "good" }));
    const refused = await fakeServer(["220 ESMTP ready"], smtp);
    const err = await probe("smtp", plain(refused.port, { accessToken: "bad" })).catch((e) => e);
    expect(err.message).toBe("SMTP sign-in refused: 535 5.7.8 Username and Password 5.7.8 not accepted");
  });
});

describe("probeMailServer (failures)", () => {
  test("reports a server that does not answer in time", async () => {
    const { port } = await fakeServer([], () => []);
    const err = await probe("imap", plain(port, { password: "x" }), 200).catch((e) => e);
    expect(err).toBeInstanceOf(MailProbeError);
    expect(err.message).toBe(`IMAP server 127.0.0.1:${port} did not answer in time`);
  });

  test("reports a closed port", async () => {
    const { port } = await fakeServer([], () => []);
    for (const server of servers.splice(0)) server.close();
    const err = await probe("smtp", plain(port, { password: "x" })).catch((e) => e);
    expect(err.message).toContain(`Cannot connect to 127.0.0.1:${port}`);
  });

  test("refuses a server without credential", async () => {
    const err = await probe("imap", plain(1, {})).catch((e) => e);
    expect(err.message).toContain("no password or access token");
  });
});

describe("probeMailServer (TLS certificates)", () => {
  const pop3: Script = (line) => (line === "QUIT" ? ["+OK bye"] : ["+OK"]);

  test("reports an untrusted certificate at once instead of running into the time limit", async () => {
    const { port, received } = await fakeServer(["+OK POP3 ready"], pop3, true);
    const server: MailServerAccess = { ...plain(port, { password: "secret" }), security: "tls" };
    const err = await probe("pop3", server).catch((e) => e);
    expect(err).toBeInstanceOf(MailProbeError);
    expect(err.message).toBe(`Cannot connect to 127.0.0.1:${port}: self signed certificate`);
    expect(received).toEqual([]);
  });

  test("accepts it when the connection allows self-signed certificates", async () => {
    const { port, received } = await fakeServer(["+OK POP3 ready"], pop3, true);
    await probe("pop3", { ...plain(port, { password: "secret" }), security: "tls", allowSelfSigned: true });
    expect(received).toEqual(["USER me@example.com", "PASS secret", "QUIT"]);
  });

  test("reports an untrusted certificate after STARTTLS", async () => {
    const encrypted = await fakeServer([], pop3, true);
    // Agrees to STLS, then hands the raw connection to the TLS server.
    const server = net.createServer((socket) => {
      socket.on("error", () => {});
      socket.write("+OK POP3 ready\r\n");
      socket.once("data", () => {
        const upstream = net.connect(encrypted.port, "127.0.0.1", () => {
          socket.pipe(upstream).pipe(socket);
          socket.write("+OK begin TLS\r\n");
        });
        upstream.on("error", () => {});
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as net.AddressInfo;
    const err = await probe("pop3", { ...plain(port, { password: "secret" }), security: "starttls" }).catch((e) => e);
    expect(err).toBeInstanceOf(MailProbeError);
    expect(err.message).toBe("TLS handshake failed: self signed certificate");
    expect(encrypted.received).toEqual([]);
  });
});
