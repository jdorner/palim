/**
 * Checks that a mail server accepts a connection's credential: connects
 * (TLS, STARTTLS, or plain), signs in (password, or OAuth2 access token via
 * XOAUTH2), and logs out. Speaks just enough IMAP, POP3 and SMTP for that, so
 * the core can test mail connections without a mail library.
 *
 * The server's own answers end up in error messages (shortened); credentials
 * never do.
 *
 * @module
 */

import net from "node:net";
import tls from "node:tls";
import type { MailServerAccess } from "./types";

/** The protocols a mail server can be probed with. */
export type MailProtocol = "imap" | "pop3" | "smtp";

/** Longest server answer quoted in an error message. */
const MAX_QUOTE_LENGTH = 200;

/** Longest line accepted from a server (protects against a server that never ends a line). */
const MAX_LINE_LENGTH = 64 * 1024;

/** Display names of the protocols, for messages. */
export const MAIL_PROTOCOL_LABELS: Record<MailProtocol, string> = { imap: "IMAP", pop3: "POP3", smtp: "SMTP" };

/** A failed probe: the server refused or broke off; the message says which step. */
export class MailProbeError extends Error {
  /**
   * @param message - English explanation
   */
  constructor(message: string) {
    super(message);
    this.name = "MailProbeError";
  }
}

/**
 * Shortens a server answer for an error message.
 *
 * @param line - The server's answer
 * @returns The answer, at most {@link MAX_QUOTE_LENGTH} characters
 */
function quote(line: string): string {
  const trimmed = line.trim();
  return trimmed.length > MAX_QUOTE_LENGTH ? `${trimmed.slice(0, MAX_QUOTE_LENGTH)}…` : trimmed;
}

/**
 * The SASL XOAUTH2 initial response for a user and access token.
 *
 * @param user - User name
 * @param accessToken - OAuth2 access token
 * @returns The base64-encoded response
 */
export function xoauth2(user: string, accessToken: string): string {
  return Buffer.from(`user=${user}\x01auth=Bearer ${accessToken}\x01\x01`).toString("base64");
}

/**
 * The SASL PLAIN initial response for a user and password.
 *
 * @param user - User name
 * @param password - Password
 * @returns The base64-encoded response
 */
function saslPlain(user: string, password: string): string {
  return Buffer.from(`\0${user}\0${password}`).toString("base64");
}

/**
 * Quotes a string for an IMAP command (quoted string).
 *
 * @param value - The value
 * @returns The quoted value
 */
function imapQuoted(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * A line-based connection to a mail server: reads CRLF-terminated lines, writes
 * commands, and upgrades to TLS for STARTTLS.
 */
class LineConnection {
  private socket: net.Socket;
  private buffer = "";
  private readonly lines: string[] = [];
  private waiter: { resolve: (line: string) => void; reject: (err: Error) => void } | null = null;
  private failure: Error | null = null;
  private readonly onData = (chunk: Buffer) => this.receive(chunk.toString("utf8"));
  private readonly onError = (err: Error) => this.fail(new MailProbeError(`Connection failed: ${err.message}`));
  private readonly onClose = () => this.fail(new MailProbeError("The server closed the connection"));

  /**
   * @param socket - The connected socket
   * @param server - The server, for TLS upgrades
   */
  private constructor(
    socket: net.Socket,
    private readonly server: MailServerAccess,
  ) {
    this.socket = socket;
    this.attach();
  }

  /**
   * Connects to a server (with TLS from the start when its security is `tls`).
   *
   * @param server - The server
   * @param signal - Aborts the connection
   * @returns The connection
   * @throws {MailProbeError} When the connection fails
   */
  static async open(server: MailServerAccess, signal: AbortSignal): Promise<LineConnection> {
    signal.throwIfAborted();
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const onAbort = () => {
        s.destroy();
        reject(signal.reason);
      };
      const done = (err?: Error) => {
        signal.removeEventListener("abort", onAbort);
        if (err) reject(new MailProbeError(`Cannot connect to ${server.host}:${server.port}: ${err.message}`));
        else resolve(s);
      };
      const s =
        server.security === "tls"
          ? tls.connect(
              {
                host: server.host,
                port: server.port,
                servername: net.isIP(server.host) ? undefined : server.host,
                rejectUnauthorized: !server.allowSelfSigned,
              },
              () => done(),
            )
          : net.connect({ host: server.host, port: server.port }, () => done());
      const onError = (err: Error) => done(err);
      s.once("error", onError);
      // A TLS socket also emits `connect`, before the handshake that may still fail (e.g. an untrusted certificate).
      s.once(server.security === "tls" ? "secureConnect" : "connect", () => s.off("error", onError));
      signal.addEventListener("abort", onAbort, { once: true });
    });
    const connection = new LineConnection(socket, server);
    signal.addEventListener("abort", () => connection.fail(signal.reason as Error), { once: true });
    return connection;
  }

  /** Listens to the current socket. */
  private attach(): void {
    this.socket.on("data", this.onData);
    this.socket.on("error", this.onError);
    this.socket.on("close", this.onClose);
  }

  /** Stops listening to the current socket. */
  private detach(): void {
    this.socket.off("data", this.onData);
    this.socket.off("error", this.onError);
    this.socket.off("close", this.onClose);
  }

  /**
   * Splits received text into lines.
   *
   * @param text - Received text
   */
  private receive(text: string): void {
    this.buffer += text;
    let end = this.buffer.indexOf("\n");
    while (end !== -1) {
      const line = this.buffer.slice(0, end).replace(/\r$/, "");
      this.buffer = this.buffer.slice(end + 1);
      if (this.waiter) {
        const { resolve } = this.waiter;
        this.waiter = null;
        resolve(line);
      } else {
        this.lines.push(line);
      }
      end = this.buffer.indexOf("\n");
    }
    if (this.buffer.length > MAX_LINE_LENGTH) this.fail(new MailProbeError("The server sent an overlong line"));
  }

  /**
   * Fails the connection: a pending and every later read rejects.
   *
   * @param err - The reason
   */
  private fail(err: Error): void {
    if (this.failure) return;
    this.failure = err;
    this.socket.destroy();
    if (this.waiter) {
      const { reject } = this.waiter;
      this.waiter = null;
      reject(err);
    }
  }

  /**
   * Reads the next line.
   *
   * @returns The line, without its line end
   * @throws When the connection failed, was closed, or was aborted
   */
  readLine(): Promise<string> {
    const line = this.lines.shift();
    if (line !== undefined) return Promise.resolve(line);
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.waiter = { resolve, reject };
    });
  }

  /**
   * Sends one line.
   *
   * @param line - The line, without line end
   * @throws {MailProbeError} When the line contains a line break
   */
  write(line: string): void {
    if (/[\r\n]/.test(line)) throw new MailProbeError("A user name or password contains a line break");
    this.socket.write(`${line}\r\n`);
  }

  /**
   * Upgrades the connection to TLS (after the server agreed to STARTTLS).
   *
   * @throws {MailProbeError} When the TLS handshake fails
   */
  async upgrade(): Promise<void> {
    this.detach();
    const plain = this.socket;
    const host = this.server.host;
    this.socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
      const secure = tls.connect(
        {
          socket: plain,
          servername: net.isIP(host) ? undefined : host,
          rejectUnauthorized: !this.server.allowSelfSigned,
        },
        () => {
          secure.off("error", onError);
          resolve(secure);
        },
      );
      const onError = (err: Error) => reject(new MailProbeError(`TLS handshake failed: ${err.message}`));
      secure.once("error", onError);
    });
    this.buffer = "";
    this.lines.length = 0;
    this.attach();
  }

  /** Closes the connection. */
  close(): void {
    this.failure ??= new MailProbeError("Connection closed");
    this.detach();
    this.socket.destroy();
  }
}

/**
 * Waits for the server's answer to a log-out, ignoring failures: the sign-in
 * already succeeded, and a server may just close the connection.
 *
 * @param answer - The pending answer
 */
async function politely(answer: Promise<unknown>): Promise<void> {
  await answer.catch(() => undefined);
}

/**
 * Reads IMAP lines until the tagged answer of a command.
 *
 * @param conn - The connection
 * @param tag - The command's tag
 * @param onContinue - Called for a continuation request (`+ …`); without it one is an error
 * @returns The tagged answer after the tag (e.g. `OK LOGIN completed`)
 */
async function imapTagged(conn: LineConnection, tag: string, onContinue?: () => void): Promise<string> {
  for (;;) {
    const line = await conn.readLine();
    if (line.startsWith(`${tag} `)) return line.slice(tag.length + 1);
    if (line.startsWith("+")) {
      if (!onContinue) throw new MailProbeError(`Unexpected IMAP answer: ${quote(line)}`);
      onContinue();
    }
  }
}

/**
 * Signs in to an IMAP server and logs out.
 *
 * @param conn - The connection
 * @param server - The server and credential
 * @throws {MailProbeError} When the server refuses
 */
async function probeImap(conn: LineConnection, server: MailServerAccess): Promise<void> {
  const greeting = await conn.readLine();
  if (!/^\* (OK|PREAUTH)\b/i.test(greeting)) throw new MailProbeError(`IMAP server refused: ${quote(greeting)}`);
  if (server.security === "starttls") {
    conn.write("a1 STARTTLS");
    const answer = await imapTagged(conn, "a1");
    if (!/^OK\b/i.test(answer)) throw new MailProbeError(`IMAP STARTTLS refused: ${quote(answer)}`);
    await conn.upgrade();
  }
  let answer: string;
  if (server.accessToken !== undefined) {
    conn.write(`a2 AUTHENTICATE XOAUTH2 ${xoauth2(server.user, server.accessToken)}`);
    // On failure the server sends an error challenge first; an empty line ends it.
    answer = await imapTagged(conn, "a2", () => conn.write(""));
  } else {
    conn.write(`a2 LOGIN ${imapQuoted(server.user)} ${imapQuoted(server.password ?? "")}`);
    answer = await imapTagged(conn, "a2");
  }
  if (!/^OK\b/i.test(answer)) throw new MailProbeError(`IMAP sign-in refused: ${quote(answer)}`);
  conn.write("a3 LOGOUT");
  await politely(imapTagged(conn, "a3"));
}

/**
 * Signs in to a POP3 server and quits.
 *
 * @param conn - The connection
 * @param server - The server and credential
 * @throws {MailProbeError} When the server refuses
 */
async function probePop3(conn: LineConnection, server: MailServerAccess): Promise<void> {
  const expectOk = async (what: string): Promise<void> => {
    const line = await conn.readLine();
    if (!line.startsWith("+OK")) throw new MailProbeError(`POP3 ${what} refused: ${quote(line)}`);
  };
  await expectOk("server");
  if (server.security === "starttls") {
    conn.write("STLS");
    await expectOk("STLS");
    await conn.upgrade();
  }
  if (server.accessToken !== undefined) {
    conn.write(`AUTH XOAUTH2 ${xoauth2(server.user, server.accessToken)}`);
    let line = await conn.readLine();
    if (line.startsWith("+ ") || line === "+") {
      conn.write("");
      line = await conn.readLine();
    }
    if (!line.startsWith("+OK")) throw new MailProbeError(`POP3 sign-in refused: ${quote(line)}`);
  } else {
    conn.write(`USER ${server.user}`);
    await expectOk("sign-in");
    conn.write(`PASS ${server.password ?? ""}`);
    await expectOk("sign-in");
  }
  conn.write("QUIT");
  await politely(conn.readLine());
}

/**
 * Reads one (possibly multi-line) SMTP reply.
 *
 * @param conn - The connection
 * @returns The reply code and its text (lines joined by spaces)
 */
async function smtpReply(conn: LineConnection): Promise<{ code: number; text: string }> {
  const texts: string[] = [];
  for (;;) {
    const line = await conn.readLine();
    texts.push(line.slice(4));
    if (line.length < 4 || line[3] !== "-") {
      const code = Number.parseInt(line.slice(0, 3), 10);
      return { code: Number.isNaN(code) ? 0 : code, text: line.length < 4 ? line : texts.join(" ") };
    }
  }
}

/**
 * Signs in to an SMTP server and quits.
 *
 * @param conn - The connection
 * @param server - The server and credential
 * @throws {MailProbeError} When the server refuses
 */
async function probeSmtp(conn: LineConnection, server: MailServerAccess): Promise<void> {
  const expect = async (what: string, code: number): Promise<{ code: number; text: string }> => {
    const reply = await smtpReply(conn);
    if (reply.code !== code) throw new MailProbeError(`SMTP ${what} refused: ${reply.code} ${quote(reply.text)}`);
    return reply;
  };
  await expect("server", 220);
  conn.write("EHLO palim");
  await expect("EHLO", 250);
  if (server.security === "starttls") {
    conn.write("STARTTLS");
    await expect("STARTTLS", 220);
    await conn.upgrade();
    conn.write("EHLO palim");
    await expect("EHLO", 250);
  }
  if (server.accessToken !== undefined) {
    conn.write(`AUTH XOAUTH2 ${xoauth2(server.user, server.accessToken)}`);
    let reply = await smtpReply(conn);
    // On failure the server sends an error challenge first; an empty line ends it.
    if (reply.code === 334) {
      conn.write("");
      reply = await smtpReply(conn);
    }
    if (reply.code !== 235) throw new MailProbeError(`SMTP sign-in refused: ${reply.code} ${quote(reply.text)}`);
  } else {
    conn.write(`AUTH PLAIN ${saslPlain(server.user, server.password ?? "")}`);
    await expect("sign-in", 235);
  }
  conn.write("QUIT");
  await politely(smtpReply(conn));
}

/** The probe of each protocol. */
const PROBES: Record<MailProtocol, (conn: LineConnection, server: MailServerAccess) => Promise<void>> = {
  imap: probeImap,
  pop3: probePop3,
  smtp: probeSmtp,
};

/**
 * Connects to a mail server, signs in with its credential, and logs out.
 *
 * @param protocol - The server's protocol
 * @param server - The server and credential
 * @param signal - Aborts the probe (time limit)
 * @throws {MailProbeError} When the connection, the TLS handshake or the sign-in fails, or the time is up
 */
export async function probeMailServer(
  protocol: MailProtocol,
  server: MailServerAccess,
  signal: AbortSignal,
): Promise<void> {
  if (server.password === undefined && server.accessToken === undefined) {
    throw new MailProbeError(`${MAIL_PROTOCOL_LABELS[protocol]}: no password or access token to sign in with`);
  }
  const label = MAIL_PROTOCOL_LABELS[protocol];
  try {
    const conn = await LineConnection.open(server, signal);
    try {
      await PROBES[protocol](conn, server);
    } finally {
      conn.close();
    }
  } catch (err) {
    if (signal.aborted) {
      throw new MailProbeError(`${label} server ${server.host}:${server.port} did not answer in time`);
    }
    throw err;
  }
}
