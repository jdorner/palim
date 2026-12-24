/**
 * The submissions module: what the user started, how far it is, and what the
 * workflows told them.
 *
 * @module
 */

import TrayIcon from "phosphor-svelte/lib/TrayIcon";
import { session } from "$app/auth.svelte";
import type { PortalModule } from "../index";
import SubmissionListPage from "./SubmissionListPage.svelte";
import SubmissionPage from "./SubmissionPage.svelte";
import { submissions } from "./store.svelte";

/** Submissions module definition. */
export const submissionsModule: PortalModule = {
  id: "submissions",
  nav: {
    path: "/submissions",
    labelKey: "nav.submissions",
    icon: TrayIcon,
  },
  routes: [
    { pattern: "/submissions", component: SubmissionListPage },
    { pattern: "/submissions/:id", component: SubmissionPage },
  ],
  isAvailable: () => session.canStartWorkflows,
  onEvent: (event) => submissions.handleEvent(event),
  reset: () => submissions.reset(),
};
