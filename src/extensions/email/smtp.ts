/**
 * Sends one e-mail through the SMTP server of a mail connection.
 *
 * @module
 */

import type { MailServerAccess } from "@ext/types";
import { createTransport } from "nodemailer";

/** An e-mail to send. */
export interface OutgoingMail {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Time limit of each phase of the SMTP dialogue. */
const PHASE_TIMEOUT_MS = 20_000;

/**
 * Sends an e-mail.
 *
 * @param server - The server and credential
 * @param mail - The e-mail
 * @param signal - Aborts the sending
 * @throws Error with `permanent: true` when the server refuses the recipient for good
 */
export async function sendMail(server: MailServerAccess, mail: OutgoingMail, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  const transport = createTransport({
    host: server.host,
    port: server.port,
    secure: server.security === "tls",
    requireTLS: server.security === "starttls",
    ignoreTLS: server.security === "none",
    tls: { rejectUnauthorized: !server.allowSelfSigned },
    auth:
      server.accessToken !== undefined
        ? { type: "OAuth2", user: server.user, accessToken: server.accessToken }
        : { user: server.user, pass: server.password ?? "" },
    connectionTimeout: PHASE_TIMEOUT_MS,
    greetingTimeout: PHASE_TIMEOUT_MS,
    socketTimeout: PHASE_TIMEOUT_MS,
    // The message is built from strings only: never read files or URLs.
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  const close = () => transport.close();
  signal.addEventListener("abort", close, { once: true });
  try {
    await transport.sendMail({ ...mail, headers: { "Auto-Submitted": "auto-generated" } });
  } catch (err) {
    const { code, responseCode } = err as { code?: string; responseCode?: number };
    const refused = code === "EENVELOPE" && responseCode !== undefined && responseCode >= 500;
    throw refused ? Object.assign(new Error((err as Error).message), { permanent: true }) : err;
  } finally {
    signal.removeEventListener("abort", close);
    transport.close();
  }
}
