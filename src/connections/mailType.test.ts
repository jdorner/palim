/**
 * Tests for mail connections: the core `mail` type, the mail capabilities of
 * Google and Microsoft connections, and how the service hands out and tests
 * their mail servers.
 */

import { afterEach, describe, expect, test } from "bun:test";
import net from "node:net";
import { Type } from "@sinclair/typebox";
import { SecretVault } from "@src/secrets/vault";
import { createTestDb } from "@src/test/db";
import { mailConnectionType } from "./mailType";
import { OAUTH_CONNECTION_TYPES } from "./oauthTypes";
import { CONNECTION_CORE_CONSUMER, ConnectionService, type ConnectionWrite } from "./service";
import { ConnectionTypeRegistry, connectionCapabilities, connectionTypeProblem } from "./typeRegistry";
import type { ResolvedConnection } from "./types";

const ACTOR = "user:admin";

async function setup() {
  const db = createTestDb();
  const vault = await SecretVault.create({ database: db, masterKey: Buffer.alloc(32, 7) });
  return new ConnectionService(db, () => vault, new ConnectionTypeRegistry());
}

const imapAccount: ConnectionWrite = {
  type: "mail",
  authMode: "password",
  config: { username: "me@example.com", incomingHost: "imap.example.com" },
  secrets: { password: "s3cret" },
  consumers: ["workflow:inbox"],
};

describe("mail connection type", () => {
  test("has IMAP or POP3 by its incoming protocol, and SMTP with an outgoing server", () => {
    const caps = (config: Record<string, unknown>) =>
      connectionCapabilities(mailConnectionType, { authMode: "password", config });
    expect(caps({ incomingHost: "h" })).toEqual(["imap"]);
    expect(caps({ incomingProtocol: "pop3", incomingHost: "h" })).toEqual(["pop3"]);
    expect(caps({ incomingHost: "h", smtpHost: "smtp.example.com" })).toEqual(["imap", "smtp"]);
    expect(caps({ incomingHost: "h", smtpHost: " " })).toEqual(["imap"]);
    expect(caps({ smtpHost: "smtp.example.com" })).toEqual(["smtp"]);
  });

  test("hands out the servers with the usual ports and the password", async () => {
    const service = await setup();
    await service.create(
      "office",
      {
        ...imapAccount,
        config: {
          ...imapAccount.config,
          incomingProtocol: "pop3",
          incomingSecurity: "starttls",
          smtpHost: "smtp.example.com",
          smtpSecurity: "tls",
        },
      },
      ACTOR,
    );
    const resolved = await service.resolve("office", "workflow:inbox");
    expect(resolved.mail).toEqual({
      pop3: {
        host: "imap.example.com",
        port: 110,
        security: "starttls",
        allowSelfSigned: false,
        user: "me@example.com",
        password: "s3cret",
      },
      smtp: {
        host: "smtp.example.com",
        port: 465,
        security: "tls",
        allowSelfSigned: false,
        user: "me@example.com",
        password: "s3cret",
      },
    });
    expect(service.get("office")?.capabilities).toEqual(["pop3", "smtp"]);
  });

  test("keeps an explicit port and lists only the incoming capability without SMTP", async () => {
    const service = await setup();
    await service.create(
      "inbox",
      { ...imapAccount, config: { ...imapAccount.config, incomingPort: 1993, allowSelfSigned: true } },
      ACTOR,
    );
    const resolved = await service.resolve("inbox", "workflow:inbox");
    expect(resolved.mail?.imap).toMatchObject({ port: 1993, security: "tls", allowSelfSigned: true });
    expect(resolved.mail?.smtp).toBeUndefined();
    expect(service.get("inbox")?.capabilities).toEqual(["imap"]);
  });

  test("takes an account that only sends, and stores nothing of the incoming server", async () => {
    const service = await setup();
    const config = { username: "me@example.com", incomingProtocol: "imap", smtpHost: "smtp.example.com" };
    await service.create("sender", { ...imapAccount, config }, ACTOR);
    expect(service.get("sender")).toMatchObject({
      capabilities: ["smtp"],
      config: {
        username: "me@example.com",
        smtpHost: "smtp.example.com",
        smtpSecurity: "starttls",
        allowSelfSigned: false,
      },
    });
    expect(Object.keys(service.get("sender")!.config)).not.toContain("incomingProtocol");
    const resolved = await service.resolve("sender", "workflow:inbox");
    expect(Object.keys(resolved.mail!)).toEqual(["smtp"]);
    expect(resolved.mail?.smtp).toMatchObject({ host: "smtp.example.com", port: 587 });
  });

  test("takes settings as stored before a direction could be left out", async () => {
    const service = await setup();
    // A receive-only account used to carry the default of the unused outgoing security.
    const config = {
      username: "me@example.com",
      incomingProtocol: "imap",
      incomingHost: "imap.example.com",
      incomingSecurity: "tls",
      smtpHost: "",
      smtpSecurity: "starttls",
      allowSelfSigned: false,
    };
    await service.create("old", { ...imapAccount, config }, ACTOR);
    expect(service.get("old")?.capabilities).toEqual(["imap"]);
    expect(mailConnectionType.capabilitiesOf!({ authMode: "password", config })).toEqual(["imap"]);
  });

  test.each([{}, { incomingHost: "", smtpHost: " " }, { incomingPort: 993, smtpSecurity: "tls" }])(
    "refuses an account with neither server: %p",
    async (servers) => {
      const service = await setup();
      const config = { username: "me@example.com", ...servers };
      await expect(service.create("none", { ...imapAccount, config }, ACTOR)).rejects.toThrow(
        'at least one of these is needed: Incoming Mail ("incomingHost"), Outgoing Mail ("smtpHost")',
      );
    },
  );

  test("drops a server that is removed from the account", async () => {
    const service = await setup();
    const both = { ...imapAccount.config, smtpHost: "smtp.example.com" };
    await service.create("office", { ...imapAccount, config: both }, ACTOR);
    await service.update("office", { ...imapAccount, config: { username: "me", smtpHost: "smtp.example.com" } }, ACTOR);
    expect(service.get("office")?.capabilities).toEqual(["smtp"]);
  });

  test("refuses an invalid host", async () => {
    const service = await setup();
    await expect(
      service.create("bad", { ...imapAccount, config: { ...imapAccount.config, incomingHost: "imap example" } }, ACTOR),
    ).rejects.toThrow("Invalid settings");
  });
});

/** Fake servers to close after each test. */
const servers: net.Server[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

/**
 * Starts a fake IMAP server that accepts one password.
 *
 * @param password - The accepted password
 * @returns The port
 */
async function fakeImap(password: string): Promise<number> {
  const server = net.createServer((socket) => {
    socket.write("* OK ready\r\n");
    socket.on("data", (chunk) => {
      for (const line of chunk.toString().split("\r\n").filter(Boolean)) {
        if (line.startsWith("a2 LOGIN")) {
          socket.write(line.endsWith(`"${password}"`) ? "a2 OK done\r\n" : "a2 NO [AUTHENTICATIONFAILED] no\r\n");
        } else if (line.startsWith("a3")) socket.end("a3 OK\r\n");
      }
    });
    socket.on("error", () => {});
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as net.AddressInfo).port;
}

describe("ConnectionService.test (mail)", () => {
  test("signs in to the mail server and stores the result", async () => {
    const port = await fakeImap("s3cret");
    const service = await setup();
    const config = { ...imapAccount.config, incomingHost: "127.0.0.1", incomingPort: port, incomingSecurity: "none" };
    await service.create("local", { ...imapAccount, config }, ACTOR);
    expect(await service.test("local")).toEqual({ ok: true, message: "Signed in to IMAP (127.0.0.1)" });
    expect(service.get("local")?.status).toBe("ok");

    await service.update("local", { ...imapAccount, config, secrets: { password: "wrong" } }, ACTOR);
    const failed = await service.test("local");
    expect(failed).toEqual({ ok: false, message: "IMAP sign-in refused: NO [AUTHENTICATIONFAILED] no" });
    expect(service.get("local")).toMatchObject({ status: "error", lastError: failed.message });
  });
});

describe("mail capabilities of OAuth2 types", () => {
  const google = OAUTH_CONNECTION_TYPES.google!;
  const microsoft = OAUTH_CONNECTION_TYPES.microsoft!;

  test("Google gets IMAP, POP3 and SMTP with the mail scope", () => {
    const caps = (scopes: string) =>
      connectionCapabilities(google, { authMode: "authorizationCode", config: { scopes } });
    expect(caps("")).toEqual(["http"]);
    expect(caps("https://www.googleapis.com/auth/drive.readonly")).toEqual(["http"]);
    expect(caps("https://mail.google.com/")).toEqual(["http", "imap", "pop3", "smtp"]);
  });

  test("Microsoft gets each mail capability with its Outlook scope", () => {
    const caps = (scopes: string) => connectionCapabilities(microsoft, { authMode: "deviceCode", config: { scopes } });
    expect(caps("User.Read")).toEqual(["http"]);
    expect(caps("https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send")).toEqual([
      "http",
      "imap",
      "smtp",
    ]);
  });

  test("signs in to the provider's servers as the signed-in account with the access token", async () => {
    const connection: ResolvedConnection = {
      name: "gmail",
      type: "google",
      authMode: "authorizationCode",
      config: { scopes: "https://mail.google.com/" },
      secrets: {},
      oauth: { accessToken: "ya29.token", scopes: ["https://mail.google.com/"], account: "me@gmail.com" },
    };
    const mail = await google.mailAccess!(connection);
    expect(mail.imap).toEqual({
      host: "imap.gmail.com",
      port: 993,
      security: "tls",
      allowSelfSigned: false,
      user: "me@gmail.com",
      accessToken: "ya29.token",
    });
    expect(mail.smtp?.host).toBe("smtp.gmail.com");
    expect(() => google.mailAccess!({ ...connection, oauth: { accessToken: "t", scopes: [] } })).toThrow(
      "does not know the signed-in account",
    );
  });

  test("a Google connection without the mail scope gets no mail servers when resolved", async () => {
    const service = await setup();
    await service.create(
      "drive",
      {
        type: "google",
        authMode: "authorizationCode",
        config: { clientId: "id", scopes: "https://www.googleapis.com/auth/drive.readonly" },
        secrets: { clientSecret: "x" },
        consumers: [],
      },
      ACTOR,
    );
    expect(service.get("drive")?.capabilities).toEqual(["http"]);
    // Not signed in: resolving fails before any mail access is built.
    await expect(service.resolve("drive", CONNECTION_CORE_CONSUMER)).rejects.toThrow();
  });
});

describe("connectionTypeProblem (field groups)", () => {
  const problem = (fieldGroups: unknown) =>
    connectionTypeProblem("relay", {
      label: "Relay",
      capabilities: [],
      fields: Type.Object({ a: Type.String(), b: Type.String(), key: Type.String({ sensitive: true }) }),
      fieldGroups: fieldGroups as never,
      authModes: { none: { label: "None" } },
    });
  const group = { id: "one", label: "One", key: "a", fields: ["a"] };

  test("accepts groups of shared plain fields", () => {
    expect(problem(undefined)).toBeNull();
    expect(problem([group, { id: "two", label: "Two", key: "b", fields: ["b"] }])).toBeNull();
  });

  test("refuses groups the form could not show", () => {
    expect(problem("a")).toContain("not a list");
    expect(problem([{ ...group, label: "" }])).toContain("label");
    expect(problem([group, { ...group, key: "b", fields: ["b"] }])).toContain("own id");
    expect(problem([{ ...group, key: "b" }])).toContain("key field");
    expect(problem([{ ...group, fields: ["a", "missing"] }])).toContain('"missing"');
    expect(problem([{ ...group, fields: ["a", "key"] }])).toContain('"key"');
    expect(problem([group, { ...group, id: "two" }])).toContain("more than one group");
  });
});

describe("connectionTypeProblem (mail)", () => {
  const base = {
    label: "Mailer",
    authModes: { token: { label: "Token", fields: Type.Object({ token: Type.String({ sensitive: true }) }) } },
  };

  test("needs mailAccess() for a mail capability", () => {
    expect(connectionTypeProblem("mailer", { ...base, capabilities: ["smtp"] })).toContain("no mailAccess()");
    expect(connectionTypeProblem("mailer", { ...base, capabilities: ["smtp"], mailAccess: () => ({}) })).toBeNull();
  });

  test("needs capabilitiesOf to be a function", () => {
    expect(
      connectionTypeProblem("mailer", { ...base, capabilities: ["chat"], capabilitiesOf: "chat" as never }),
    ).toContain("capabilitiesOf");
  });

  test("keeps only declared capabilities and treats a throw as none", () => {
    const definition = { ...base, capabilities: ["chat", "files"] };
    expect(
      connectionCapabilities(
        { ...definition, capabilitiesOf: () => ["files", "admin"] },
        { authMode: "token", config: {} },
      ),
    ).toEqual(["files"]);
    expect(
      connectionCapabilities(
        {
          ...definition,
          capabilitiesOf: () => {
            throw new Error("broken");
          },
        },
        { authMode: "token", config: {} },
      ),
    ).toEqual([]);
  });
});
