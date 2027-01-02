/**
 * The core `mail` connection type: a mail account on any server, read over
 * IMAP or POP3, sent from over SMTP, or both, signed in with a user name and
 * password (or app password). Gmail and Microsoft 365 accounts that
 * sign in with OAuth2 are `google` and `microsoft` connections with mail
 * scopes instead (see `oauthTypes.ts`).
 *
 * @module
 */

import { type ConnectionTestResult, IMAP_CAPABILITY, POP3_CAPABILITY, SMTP_CAPABILITY } from "@shared/connections";
import { Type } from "@sinclair/typebox";
import { MAIL_PROTOCOL_LABELS, type MailProtocol, probeMailServer } from "./mailProbe";
import type {
  ConnectionCapabilityInput,
  ConnectionMailAccess,
  ConnectionTypeDefinition,
  MailSecurity,
  ResolvedConnection,
} from "./types";

/** Identifier of the core mail connection type. */
export const MAIL_CONNECTION_TYPE = "mail";

/** Default ports by protocol and security. */
const DEFAULT_PORTS: Record<MailProtocol, Record<MailSecurity, number>> = {
  imap: { tls: 993, starttls: 143, none: 143 },
  pop3: { tls: 995, starttls: 110, none: 110 },
  smtp: { tls: 465, starttls: 587, none: 25 },
};

/**
 * The usual port of a mail server.
 *
 * @param protocol - The protocol
 * @param security - How the connection is protected
 * @returns The port
 */
export function defaultMailPort(protocol: MailProtocol, security: MailSecurity): number {
  return DEFAULT_PORTS[protocol][security];
}

/** Pattern of a host name or IP address. */
const HOST_PATTERN = "^[A-Za-z0-9._:\\[\\]-]+$";

/** Schema of a security field. */
function securityField(title: string, defaultValue: MailSecurity) {
  return Type.Union([Type.Literal("tls"), Type.Literal("starttls"), Type.Literal("none")], {
    title,
    description:
      "tls: encrypted from the start; starttls: upgraded after connecting; none: unencrypted (test servers only)",
    default: defaultValue,
  });
}

/**
 * Reads a string setting.
 *
 * @param config - Plain settings
 * @param key - Setting key
 * @returns The trimmed value, or an empty string
 */
function setting(config: Record<string, unknown>, key: string): string {
  const value = config[key];
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Reads a security setting.
 *
 * @param config - Plain settings
 * @param key - Setting key
 * @param fallback - Value when unset
 * @returns The security
 */
function securityOf(config: Record<string, unknown>, key: string, fallback: MailSecurity): MailSecurity {
  const value = config[key];
  return value === "tls" || value === "starttls" || value === "none" ? value : fallback;
}

/**
 * Reads a port setting.
 *
 * @param config - Plain settings
 * @param key - Setting key
 * @param fallback - Port when unset
 * @returns The port
 */
function portOf(config: Record<string, unknown>, key: string, fallback: number): number {
  const value = config[key];
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}

/**
 * The incoming protocol of a mail connection.
 *
 * @param config - Plain settings
 * @returns `imap` or `pop3`
 */
function incomingProtocolOf(config: Record<string, unknown>): "imap" | "pop3" {
  return config.incomingProtocol === "pop3" ? "pop3" : "imap";
}

/**
 * The capabilities of a mail connection: its incoming protocol when it has an
 * incoming server, and `smtp` when it has an outgoing one.
 *
 * @param connection - The connection's settings
 * @returns The capabilities
 */
function mailCapabilitiesOf(connection: ConnectionCapabilityInput): string[] {
  const capabilities: string[] = [];
  if (setting(connection.config, "incomingHost")) {
    capabilities.push(incomingProtocolOf(connection.config) === "pop3" ? POP3_CAPABILITY : IMAP_CAPABILITY);
  }
  if (setting(connection.config, "smtpHost")) capabilities.push(SMTP_CAPABILITY);
  return capabilities;
}

/**
 * The mail servers of a `mail` connection, signed in with its password.
 *
 * @param connection - The resolved connection
 * @returns The incoming and the SMTP server, as far as the connection has them
 * @throws If the password is missing
 */
function mailAccessOf(connection: ResolvedConnection): ConnectionMailAccess {
  const { config } = connection;
  const password = connection.secrets.password;
  if (!password) throw new Error(`Connection "${connection.name}" has no password`);
  const user = setting(config, "username");
  const allowSelfSigned = config.allowSelfSigned === true;
  const access: ConnectionMailAccess = {};
  const incomingHost = setting(config, "incomingHost");
  if (incomingHost) {
    const protocol = incomingProtocolOf(config);
    const incomingSecurity = securityOf(config, "incomingSecurity", "tls");
    access[protocol] = {
      host: incomingHost,
      port: portOf(config, "incomingPort", defaultMailPort(protocol, incomingSecurity)),
      security: incomingSecurity,
      allowSelfSigned,
      user,
      password,
    };
  }
  const smtpHost = setting(config, "smtpHost");
  if (smtpHost) {
    const smtpSecurity = securityOf(config, "smtpSecurity", "starttls");
    access.smtp = {
      host: smtpHost,
      port: portOf(config, "smtpPort", defaultMailPort("smtp", smtpSecurity)),
      security: smtpSecurity,
      allowSelfSigned,
      user,
      password,
    };
  }
  return access;
}

/**
 * Tests the mail servers of a connection: signs in to each and logs out. The
 * hosts may be private addresses: whoever may change connections chose them,
 * or they are a provider's fixed servers.
 *
 * @param mail - The connection's mail servers
 * @param signal - Aborts the test (time limit)
 * @returns `ok` when every server accepted the sign-in, with a short message
 */
export async function testMailAccess(mail: ConnectionMailAccess, signal: AbortSignal): Promise<ConnectionTestResult> {
  const tested: string[] = [];
  for (const protocol of ["imap", "pop3", "smtp"] as const) {
    const server = mail[protocol];
    if (!server) continue;
    try {
      await probeMailServer(protocol, server, signal);
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
    tested.push(`${MAIL_PROTOCOL_LABELS[protocol]} (${server.host})`);
  }
  if (tested.length === 0) return { ok: false, message: "No mail server to test" };
  return { ok: true, message: `Signed in to ${tested.join(" and ")}` };
}

/**
 * Tests a `mail` connection by signing in to its servers.
 *
 * @param connection - The resolved connection
 * @param options - Abort signal for the time limit
 * @returns The test result
 */
async function testMailConnection(
  connection: ResolvedConnection,
  options: { signal: AbortSignal },
): Promise<ConnectionTestResult> {
  if (!connection.mail) return { ok: false, message: "No mail server to test" };
  return testMailAccess(connection.mail, options.signal);
}

/** The core `mail` connection type. */
export const mailConnectionType: ConnectionTypeDefinition = {
  label: "Mail account",
  description:
    "A mailbox read over IMAP or POP3, an SMTP server to send from, or both. For Gmail or Microsoft 365 with OAuth2 sign-in, use a Google or Microsoft connection with mail scopes.",
  icon: "EnvelopeIcon",
  capabilities: [IMAP_CAPABILITY, POP3_CAPABILITY, SMTP_CAPABILITY],
  capabilitiesOf: mailCapabilitiesOf,
  fields: Type.Object({
    username: Type.String({
      title: "User name",
      description: "Usually the e-mail address",
      minLength: 1,
    }),
    incomingProtocol: Type.Union([Type.Literal("imap"), Type.Literal("pop3")], {
      title: "Incoming mail protocol",
      default: "imap",
    }),
    incomingHost: Type.String({
      title: "Incoming mail server",
      description: "e.g. imap.example.com",
      pattern: HOST_PATTERN,
    }),
    incomingSecurity: securityField("Incoming mail security", "tls"),
    incomingPort: Type.Optional(
      Type.Integer({
        title: "Incoming mail port",
        description: "Leave empty for the usual port: IMAP 993 (143 without TLS), POP3 995 (110 without TLS)",
        minimum: 1,
        maximum: 65535,
      }),
    ),
    smtpHost: Type.String({
      title: "Outgoing mail server (SMTP)",
      description: "e.g. smtp.example.com",
      pattern: HOST_PATTERN,
    }),
    smtpSecurity: securityField("Outgoing mail security", "starttls"),
    smtpPort: Type.Optional(
      Type.Integer({
        title: "Outgoing mail port",
        description: "Leave empty for the usual port: 587 with starttls, 465 with tls, 25 without",
        minimum: 1,
        maximum: 65535,
      }),
    ),
    allowSelfSigned: Type.Boolean({
      title: "Allow self-signed certificates",
      description: "Accept untrusted TLS certificates (e.g. a local server); never for a real mailbox",
      default: false,
    }),
  }),
  fieldGroups: [
    {
      id: "incoming",
      label: "Incoming Mail",
      key: "incomingHost",
      fields: ["incomingProtocol", "incomingHost", "incomingSecurity", "incomingPort"],
    },
    {
      id: "outgoing",
      label: "Outgoing Mail",
      key: "smtpHost",
      fields: ["smtpHost", "smtpSecurity", "smtpPort"],
    },
  ],
  authModes: {
    password: {
      label: "Password",
      description: "The account's password, or an app password where the provider requires one",
      fields: Type.Object({
        password: Type.String({ title: "Password", minLength: 1, sensitive: true }),
      }),
    },
  },
  test: testMailConnection,
  mailAccess: mailAccessOf,
};
