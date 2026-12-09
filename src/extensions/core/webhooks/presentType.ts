/**
 * Chat card type of the webhooks extension: `webhook`. The card shows an
 * existing webhook with its receive URL to copy, or a form prefilled from the
 * agent's proposal; the user sets the secret in the card, so it never passes
 * through the chat (see ARCHITECTURE.md, "Chat cards").
 *
 * @module
 */

import { type Static, Type } from "@sinclair/typebox";
import { registerPresentType } from "@src/present";
import type { WebhookRegistration } from "./types";

/** Valid webhook slug (same rule as the create route). */
export const WEBHOOK_SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Proposal of a `webhook` card. There is deliberately no field for the
 * secret, and no `none` auth type (only allowed in development).
 */
export const WebhookProposal = Type.Object(
  {
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 200, description: "Human-readable label" })),
    authType: Type.Optional(
      Type.Union([Type.Literal("hmac-sha256"), Type.Literal("bearer")], {
        description: "How the sender authenticates (default hmac-sha256)",
      }),
    ),
    headerName: Type.Optional(
      Type.String({ minLength: 1, maxLength: 100, description: "Header with the signature (HMAC only)" }),
    ),
  },
  { additionalProperties: false },
);

/** What the card type reads from the extension. */
export interface WebhookPresentDeps {
  /** A webhook by slug. */
  findWebhook: (slug: string) => WebhookRegistration | undefined;
  /** The server origin, for the receive URL. */
  origin: () => string;
}

/**
 * The URL a sender posts to.
 *
 * @param origin - The server origin
 * @param slug - The webhook slug
 * @returns The receive URL
 */
export function receiveUrl(origin: string, slug: string): string {
  return `${origin.replace(/\/+$/, "")}/ext/webhooks/receive/${slug}`;
}

/**
 * Registers the `webhook` card type.
 *
 * @param deps - Lookup of webhooks and the server origin
 * @returns A function that unregisters the type again
 * @throws {Error} If a type of the same name is already registered
 */
export function registerWebhookPresentType(deps: WebhookPresentDeps): () => void {
  return registerPresentType("webhook", {
    description:
      "A webhook (a webhook trigger's ref) with its receive URL to copy. If it does not exist, pass a proposal " +
      '(--data \'{"name":"GitHub pushes","authType":"hmac-sha256"}\'; never a secret): ' +
      "the user sets the secret and creates it in the card.",
    refHint: "<webhook-slug>",
    dataSchema: WebhookProposal,
    validate: (ref) => {
      if (deps.findWebhook(ref)) return undefined;
      return WEBHOOK_SLUG_RE.test(ref)
        ? undefined
        : `invalid webhook slug "${ref}" (lowercase letters, digits and dashes, starting with a letter or digit)`;
    },
    summarize: (ref, data) => {
      const url = receiveUrl(deps.origin(), ref);
      const existing = deps.findWebhook(ref);
      if (existing) {
        const state = existing.enabled ? "enabled" : "disabled";
        return `Webhook ${ref} "${existing.name}" (${existing.authType}, ${state}): POST ${url}`;
      }
      const authType = (data as Static<typeof WebhookProposal> | undefined)?.authType ?? "hmac-sha256";
      return `Proposed webhook ${ref} (${authType}): the user sets the secret and creates it in the card; senders will POST to ${url}`;
    },
    notes: {
      create: "The user created webhook {ref}.",
      enable: "The user enabled webhook {ref}.",
    },
  });
}
