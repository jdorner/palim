// @ts-check
import { unified } from "@astrojs/markdown-remark";
import mdx from "@astrojs/mdx";
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import starlightImageZoom from "starlight-image-zoom";
import starlightLinksValidator from "starlight-links-validator";
import rehypeBaseLinks from "./src/plugins/rehypeBaseLinks.mjs";
import rehypeScreenshotSize from "./src/plugins/rehypeScreenshotSize.mjs";
import remarkGeneratedSettings from "./src/plugins/remarkGeneratedSettings.mjs";

/** Path the site is served below. Pages link without it; `rehypeBaseLinks` adds it. */
const BASE = "/palim";

// https://astro.build/config
export default defineConfig({
  // Served by GitHub Pages as a project site (`.github/workflows/docs.yml`),
  // so every page lives below `base`.
  site: "https://jdorner.github.io",
  base: BASE,
  // The images are UI screenshots: lossy compression blurs their small text,
  // and flat areas stay small without it.
  image: {
    service: { entrypoint: "astro/assets/services/sharp", config: { webp: { lossless: true } } },
  },
  markdown: {
    // `<!-- generated:settings … -->` markers become settings tables from Palim's code.
    // Screenshots are captured at 2×: show them at their on-screen size.
    // Pages link with absolute site paths (`/guide/portal/`): put `base` in front.
    processor: unified({
      remarkPlugins: [remarkGeneratedSettings],
      rehypePlugins: [rehypeScreenshotSize, [rehypeBaseLinks, { base: BASE }]],
    }),
  },
  integrations: [
    starlight({
      title: "Palim",
      description:
        "An AI agent that turns chats into workflows. It runs on your own machine, works with your data, and automates the things you do not want to do manually.",
      logo: {
        src: "./src/assets/palim_logo.png",
        alt: "Palim",
        replacesTitle: true,
      },
      // Click a screenshot to see it at full size. The build fails on a link to
      // a page or heading that does not exist.
      plugins: [starlightImageZoom(), starlightLinksValidator()],
      // Adds the base to the hero buttons' links.
      routeMiddleware: "./src/routeData.ts",
      customCss: ["./src/styles/brand.css"],
      head: [
        {
          tag: "link",
          attrs: {
            rel: "icon",
            type: "image/svg+xml",
            href: `${BASE}/favicon.svg`,
          },
        },
      ],
      social: [
        {
          icon: "github",
          label: "GitHub",
          href: "https://github.com/jdorner/palim",
        },
      ],
      // English is the root locale, so its pages carry no language prefix.
      // A translation is added as another entry here plus a matching folder
      // under src/content/docs/ (e.g. `de: { label: "Deutsch", lang: "de" }`).
      defaultLocale: "root",
      locales: {
        root: { label: "English", lang: "en" },
      },
      // Two halves: Start, User Guide, Recipes and Extensions describe using
      // Palim; Reference and Developers hold the technical detail.
      sidebar: [
        {
          label: "Start",
          items: [{ slug: "start/what-is-palim" }, { slug: "start/installation" }, { slug: "start/quickstart" }],
        },
        {
          label: "User Guide",
          items: [
            { label: "Chat", slug: "guide/chat" },
            { label: "Building Workflows in the Chat", slug: "guide/workflows-in-chat" },
            { label: "The Workflow Editor", slug: "guide/workflow-editor" },
            { label: "Runs and Jobs", slug: "guide/runs" },
            { label: "Triggers", slug: "guide/triggers" },
            { label: "Connections, Secrets, and Variables", slug: "guide/connections-secrets-variables" },
            { label: "Data Tables", slug: "guide/data-tables" },
            { label: "Extensions and the Hub", slug: "guide/extensions" },
            { label: "Users and Roles", slug: "guide/users-and-roles" },
            {
              label: "Portal",
              slug: "guide/portal",
              attrs: { "data-portal-sidebar-link": "true" },
              badge: {
                text: "Experimental",
                variant: "caution",
                class: "portal-experimental-badge",
              },
            },
          ],
        },
        {
          label: "Recipes",
          items: [
            { label: "Document Inbox", slug: "recipes/document-inbox" },
            { label: "Reporting Failures", slug: "recipes/error-reports" },
          ],
        },
        {
          label: "Extensions",
          items: [{ autogenerate: { directory: "extensions" } }],
        },
        // The technical half starts collapsed; a group opens by itself when it
        // holds the current page.
        {
          label: "Reference",
          collapsed: true,
          items: [
            {
              label: "Workflows",
              items: [
                { label: "Workflow Definitions", slug: "reference/workflows/definitions" },
                { label: "Forms", slug: "reference/workflows/forms" },
                { label: "Template Functions", slug: "reference/workflows/template-functions" },
                { label: "Scheduler", slug: "reference/workflows/scheduler" },
                { label: "File Watcher", slug: "reference/workflows/filewatcher" },
                { label: "Webhooks", slug: "reference/workflows/webhooks" },
              ],
            },
            {
              // Generated by scripts/generate-reference.ts
              label: "Step Types",
              collapsed: true,
              items: [{ autogenerate: { directory: "reference/step-types" } }],
            },
            {
              // Generated by scripts/generate-reference.ts
              label: "Trigger Types",
              collapsed: true,
              items: [{ autogenerate: { directory: "reference/trigger-types" } }],
            },
            { label: "Configuration", slug: "reference/configuration" },
            { label: "Connections", slug: "reference/connections" },
            { label: "Secrets Management", slug: "reference/secrets" },
            { label: "API Security Model", slug: "reference/api-security-model" },
            { label: "Docker / Podman", slug: "reference/docker" },
            { label: "Backup and Restore", slug: "reference/backup" },
          ],
        },
        {
          label: "Developers",
          collapsed: true,
          items: [
            { slug: "developers/architecture" },
            { slug: "developers/screenshots" },
            {
              label: "Writing Extensions",
              items: [{ autogenerate: { directory: "developers/extensions" } }],
            },
          ],
        },
      ],
    }),
    // MDX pages (only the home page) do not get `markdown.processor`'s plugins.
    // Starlight adds MDX itself unless it is already there; it must come after
    // Starlight's code block integration.
    mdx({ optimize: true, rehypePlugins: [[rehypeBaseLinks, { base: BASE }]] }),
  ],
});
