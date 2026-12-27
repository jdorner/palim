/**
 * E-mail extension: notifies people by e-mail about the human tasks assigned
 * to them. Registers the notification channel `email`, which sends through a
 * mail connection with SMTP to the address of the account.
 *
 * @module
 */

import { connectionField, consumerMatches } from "@ext/sdk";
import type { Extension, ExtensionContext, ExtensionManifest } from "@ext/types";
import { Type } from "@sinclair/typebox";
import { composeMail } from "./message";
import { sendMail } from "./smtp";

/** ID of the notification channel. */
export const EMAIL_CHANNEL = "email";

/** Identity the extension resolves its connection with. */
const CONSUMER = "ext:email";

const manifest = {
  name: "email",
  version: "1.0.0",
  description: "Notify people by e-mail about the tasks assigned to them",
  settingsSchema: Type.Object({
    connection: Type.Optional(
      connectionField({
        capabilities: ["smtp"],
        title: "Mail connection",
        description: "Connection the e-mails are sent through. It must have SMTP and allow the extension email.",
      }),
    ),
    from: Type.Optional(
      Type.String({
        title: "Sender address",
        description: "Address the e-mails come from. Defaults to the user name of the connection.",
        maxLength: 254,
      }),
    ),
  }),
} satisfies ExtensionManifest;

/**
 * Creates a fresh e-mail extension instance.
 *
 * @returns The extension
 */
export function createExtension(): Extension {
  let unregister: (() => void) | undefined;

  return {
    manifest,

    async initialize(ctx: ExtensionContext) {
      const setting = (key: string) => String(ctx.config.get(key) ?? "").trim();

      /** What keeps e-mails from being sent, or null. */
      const setupProblem = (): string | null => {
        const name = setting("CONNECTION");
        if (!name) return "No mail connection is selected, so no e-mails are sent.";
        const connection = ctx.connections.get(name);
        if (!connection) return `The mail connection "${name}" does not exist, so no e-mails are sent.`;
        if (!connection.consumers.some((pattern) => consumerMatches(CONSUMER, pattern))) {
          return `The mail connection "${name}" does not allow ${CONSUMER}, so no e-mails are sent. Allow it on the connections page.`;
        }
        const { username } = connection.config;
        if (!setting("FROM") && typeof username === "string" && !username.includes("@")) {
          return `The user name of the mail connection "${name}" is no e-mail address, so no e-mails are sent. Set a sender address.`;
        }
        return null;
      };
      const checkSetup = () => {
        const problem = setupProblem();
        ctx.status.setWarnings(problem ? [problem] : []);
      };

      ctx.connections.registerUsageProvider((name) =>
        name === setting("CONNECTION") ? [{ label: "E-mail notifications" }] : [],
      );

      const hitl = ctx.internal?.hitl;
      if (!hitl) {
        ctx.status.setWarnings(["Human tasks are disabled (HITL_ENABLED), so there is nothing to notify about."]);
        return;
      }

      unregister = hitl.registerChannel(EMAIL_CHANNEL, {
        label: "E-Mail",
        isReady: () => {
          const name = setting("CONNECTION");
          return name !== "" && ctx.connections.get(name) !== null;
        },
        canReach: (recipient) => recipient.email !== null,
        async deliver(notification, recipient, signal) {
          checkSetup(); // the connection may have changed since, which no event tells
          const { mail } = await ctx.connections.resolve(setting("CONNECTION"), { consumer: CONSUMER });
          if (!mail?.smtp) throw new Error("The mail connection has no SMTP server");
          const from = setting("FROM") || mail.smtp.user;
          if (!from.includes("@")) throw new Error("Set a sender address in the settings of the extension email");
          await sendMail(mail.smtp, { from, to: recipient.email!, ...composeMail(notification, recipient) }, signal);
        },
      });

      checkSetup();
      ctx.events.on("settings:changed", (event) => {
        if ("extensionName" in event && event.extensionName === manifest.name) checkSetup();
      });
    },

    async shutdown() {
      unregister?.();
      unregister = undefined;
    },
  };
}

export default createExtension();
