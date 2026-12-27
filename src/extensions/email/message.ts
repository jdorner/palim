/**
 * The text of notification e-mails, in the language of the recipient.
 *
 * @module
 */

import type { HitlNotification, HitlRecipient } from "@ext/types";

/** The texts of one language. */
interface Texts {
  subject: Record<HitlNotification["reason"], (title: string) => string>;
  intro: Record<HitlNotification["reason"], string>;
  high: string;
  due: string;
  open: string;
  /** Shown instead of a link when the portal's address is unknown. */
  noLink: string;
  footer: string;
}

const EN: Texts = {
  subject: {
    created: (title) => `New task: ${title}`,
    reassigned: (title) => `Task assigned to you: ${title}`,
    due: (title) => `Reminder: ${title}`,
    test: () => "Test notification from Palim",
  },
  intro: {
    created: "A new task is waiting for you:",
    reassigned: "This task is now assigned to you:",
    due: "This task is due and still open:",
    test: "This is how you will be told about new tasks.",
  },
  high: "High priority",
  due: "Due",
  open: "Open in the portal",
  noLink: "You find it in the portal.",
  footer: "You can change how you are notified in the settings of the portal.",
};

const DE: Texts = {
  subject: {
    created: (title) => `Neue Aufgabe: ${title}`,
    reassigned: (title) => `Dir zugewiesene Aufgabe: ${title}`,
    due: (title) => `Erinnerung: ${title}`,
    test: () => "Testbenachrichtigung von Palim",
  },
  intro: {
    created: "Eine neue Aufgabe wartet auf dich:",
    reassigned: "Diese Aufgabe ist jetzt dir zugewiesen:",
    due: "Diese Aufgabe ist fällig und noch offen:",
    test: "So erfährst du künftig von neuen Aufgaben.",
  },
  high: "Hohe Priorität",
  due: "Fällig",
  open: "Im Portal öffnen",
  noLink: "Du findest sie im Portal.",
  footer: "Wie du benachrichtigt wirst, kannst du in den Einstellungen des Portals ändern.",
};

/** A due time with its time zone, which is named because the reader may be in another one. */
function formatDue(at: number, timeZone: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
    timeZoneName: "short",
  }).format(at);
}

/** Escapes text for HTML. */
function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * Writes the e-mail for a notification.
 *
 * @param notification - What to tell
 * @param recipient - Who is told; the language is German for `de`, else English
 * @returns Subject and body, as plain text and HTML
 */
export function composeMail(
  notification: HitlNotification,
  recipient: HitlRecipient,
): { subject: string; text: string; html: string } {
  const locale = recipient.locale === "de" ? "de" : "en";
  const texts = locale === "de" ? DE : EN;
  const { reason, url } = notification;
  // A title may span lines (it is a resolved template); a subject may not.
  const title = (notification.title ?? "").replace(/\s+/g, " ").trim();
  const details = [
    ...(notification.priority === "high" ? [texts.high] : []),
    ...(notification.dueAt !== null
      ? [`${texts.due}: ${formatDue(notification.dueAt, notification.timeZone, locale)}`]
      : []),
  ];
  const noLink = url || reason === "test" ? [] : [texts.noLink];

  const text = [
    texts.intro[reason],
    ...(title || details.length > 0 ? [[title, ...details].filter(Boolean).join("\n")] : []),
    ...(url ? [`${texts.open}: ${url}`] : noLink),
    `-- \n${texts.footer}`,
  ].join("\n\n");
  const html = [
    `<p>${escapeHtml(texts.intro[reason])}</p>`,
    ...(title ? [`<p><strong>${escapeHtml(title)}</strong></p>`] : []),
    ...(details.length > 0 ? [`<p>${details.map(escapeHtml).join("<br>")}</p>`] : []),
    ...(url
      ? [`<p><a href="${escapeHtml(url)}">${escapeHtml(texts.open)}</a></p>`]
      : noLink.map((line) => `<p>${escapeHtml(line)}</p>`)),
    `<p style="color:#666;font-size:12px">${escapeHtml(texts.footer)}</p>`,
  ].join("\n");
  return { subject: texts.subject[reason](title), text, html };
}
