/**
 * Tests for the e-mail extension: message texts, sending against a small fake
 * SMTP server, and the notification channel.
 */

import { afterEach, describe, expect, test } from "bun:test";
import net from "node:net";
import type { HitlChannel, HitlNotification, HitlRecipient, MailServerAccess } from "@ext/types";
import { createExtension } from "./index";
import { composeMail } from "./message";
import { sendMail } from "./smtp";

const ALICE: HitlRecipient = {
  id: "u1",
  username: "alice",
  displayName: null,
  email: "alice@example.com",
  locale: "de",
};
const TASK: HitlNotification = {
  reason: "created",
  title: "Rechnung <4711>\nprüfen",
  priority: "high",
  dueAt: Date.UTC(2027, 0, 5, 12),
  timeZone: "Europe/Berlin",
  url: "https://portal.example.com/#/tasks/t1",
};

const servers: net.Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

/** Starts a fake SMTP server that refuses recipients at `refused.example`. */
async function fakeSmtp(): Promise<{ access: MailServerAccess; received: string[] }> {
  const received: string[] = [];
  const server = net.createServer((socket) => {
    let buffer = "";
    let data = false;
    socket.on("error", () => {});
    socket.write("220 ready\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (let end = buffer.indexOf("\r\n"); end !== -1; end = buffer.indexOf("\r\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        received.push(line);
        if (data) {
          if (line === ".") {
            data = false;
            socket.write("250 queued\r\n");
          }
        } else if (line.startsWith("EHLO")) socket.write("250-fake\r\n250 AUTH PLAIN\r\n");
        else if (line.startsWith("AUTH")) socket.write("235 ok\r\n");
        else if (line.includes("refused.example")) socket.write("550 no such user\r\n");
        else if (line === "DATA") {
          data = true;
          socket.write("354 go\r\n");
        } else if (line === "QUIT") socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  return {
    access: {
      host: "127.0.0.1",
      port,
      security: "none",
      allowSelfSigned: false,
      user: "palim@example.com",
      password: "pw",
    },
    received,
  };
}

describe("composeMail", () => {
  test("writes in the recipient's language, with title, due time and link", () => {
    const mail = composeMail(TASK, ALICE);
    expect(mail.subject).toBe("Neue Aufgabe: Rechnung <4711> prüfen");
    expect(mail.text).toContain("Hohe Priorität");
    expect(mail.text).toMatch(/Fällig: 5\. Januar 2027.*13:00 MEZ/);
    expect(mail.text).toContain("Im Portal öffnen: https://portal.example.com/#/tasks/t1");
    expect(mail.html).toContain("Rechnung &lt;4711&gt; prüfen");
    expect(mail.html).not.toContain("<4711>");
  });

  test("falls back to English and does without a link", () => {
    const mail = composeMail({ ...TASK, reason: "due", url: null, dueAt: null }, { ...ALICE, locale: null });
    expect(mail.subject).toBe("Reminder: Rechnung <4711> prüfen");
    expect(mail.text).toContain("You find it in the portal.");
    expect(mail.html).not.toContain("href");
  });
});

describe("sendMail", () => {
  const mail = { from: "palim@example.com", subject: "Prüfung", text: "Hallo", html: "<p>Hallo</p>" };

  test("sends through the server of the connection", async () => {
    const { access, received } = await fakeSmtp();
    await sendMail(access, { ...mail, to: "alice@example.com" }, AbortSignal.timeout(5000));
    expect(received).toContain("RCPT TO:<alice@example.com>");
    expect(received).toContain("Auto-Submitted: auto-generated");
  });

  test("marks a refused recipient as permanent, a missing server not", async () => {
    const { access } = await fakeSmtp();
    const refused = await sendMail(access, { ...mail, to: "x@refused.example" }, AbortSignal.timeout(5000)).catch(
      (err) => err,
    );
    expect(refused).toMatchObject({ permanent: true });
    expect(refused.message).toContain("550");

    const gone = await sendMail(
      { ...access, port: 1 },
      { ...mail, to: "a@b.example" },
      AbortSignal.timeout(5000),
    ).catch((err) => err);
    expect(gone).toBeInstanceOf(Error);
    expect(gone.permanent).toBeUndefined();
  });
});

describe("channel", () => {
  /** Initializes the extension with a fake context. */
  async function setup(
    config: Record<string, string>,
    access?: MailServerAccess,
    connection: { consumers: string[]; config: Record<string, unknown> } = { consumers: ["ext:email"], config: {} },
  ) {
    let channel: HitlChannel | undefined;
    let warnings: string[] = [];
    const extension = createExtension();
    await extension.initialize({
      config: { get: (key: string) => config[key] },
      connections: {
        get: (name: string) => (name === "office" ? { name, ...connection } : null),
        resolve: async (_name: string, { consumer }: { consumer: string }) => {
          expect(consumer).toBe("ext:email");
          return { mail: access ? { smtp: access } : undefined };
        },
        registerUsageProvider: () => {},
      },
      status: { setWarnings: (next: string[]) => (warnings = next) },
      events: { on: () => {} },
      internal: {
        hitl: {
          registerChannel: (_id: string, registered: HitlChannel) => {
            channel = registered;
            return () => {
              channel = undefined;
            };
          },
        },
      },
    } as never);
    return { extension, warnings, channel: channel!, current: () => channel };
  }

  test("is ready only with an existing connection and says what is missing", async () => {
    const without = await setup({});
    expect(without.channel.isReady()).toBe(false);
    expect(without.warnings).toHaveLength(1);
    expect((await setup({ CONNECTION: "gone" })).channel.isReady()).toBe(false);
    const configured = await setup({ CONNECTION: "office" });
    expect(configured.channel.isReady()).toBe(true);
    expect(configured.warnings).toEqual([]);
    expect(configured.channel.canReach({ ...ALICE, email: null })).toBe(false);
  });

  test("warns when the connection does not allow the extension or gives no sender address", async () => {
    const config = { username: "joe" };
    const refused = await setup({ CONNECTION: "office" }, undefined, { consumers: ["workflow:*"], config });
    expect(refused.warnings).toEqual([expect.stringContaining("does not allow ext:email")]);
    const allowed = { consumers: ["workflow:*", "ext:*"], config };
    const noSender = await setup({ CONNECTION: "office" }, undefined, allowed);
    expect(noSender.warnings).toEqual([expect.stringContaining("Set a sender address")]);
    expect((await setup({ CONNECTION: "office", FROM: "a@b.example" }, undefined, allowed)).warnings).toEqual([]);
  });

  test("sends from the connection's user, or the sender set in the settings, and unregisters on shutdown", async () => {
    const { access, received } = await fakeSmtp();
    const first = await setup({ CONNECTION: "office" }, access);
    await first.channel.deliver(TASK, ALICE, AbortSignal.timeout(5000));
    expect(received).toContain("MAIL FROM:<palim@example.com>");
    const second = await setup({ CONNECTION: "office", FROM: "Palim <no-reply@example.com>" }, access);
    await second.channel.deliver(TASK, ALICE, AbortSignal.timeout(5000));
    expect(received).toContain("MAIL FROM:<no-reply@example.com>");
    await second.extension.shutdown();
    expect(second.current()).toBeUndefined();
  });

  test("asks for a sender when the connection's user is no address", async () => {
    const { access } = await fakeSmtp();
    const { channel } = await setup({ CONNECTION: "office" }, { ...access, user: "smtp-user" });
    await expect(channel.deliver(TASK, ALICE, AbortSignal.timeout(5000))).rejects.toThrow("sender address");
  });
});
