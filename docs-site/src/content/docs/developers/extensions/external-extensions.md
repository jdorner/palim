---
title: External Extensions
description: Author extensions that live outside the core project tree, with automatic TypeScript resolution and dependency management.
sidebar:
  label: External Extensions
  order: 3
---

Extensions can also live **outside** the core project tree, in `<DATA_DIR>/extensions/` (default `.palim/extensions/` in the project root). This is useful for project-specific or user-specific extensions that should not be committed to the core repository.

```text
.palim/extensions/
├── my-extension/
│   ├── index.ts          # Extension entry point (same structure as built-in)
│   ├── package.json      # Dependency declarations
│   ├── tsconfig.json     # Auto-generated (do not edit)
│   ├── schema.ts         # Optional database schema
│   └── skills/           # Optional bundled skills
│       └── my-skill/
│           ├── SKILL.md
│           └── scripts/
│               └── my-command.ts
└── another-extension/
    └── index.ts
```

External extensions use the exact same `Extension` interface and `@ext/types` / `@ext/sdk` imports as built-in extensions. The system handles TypeScript resolution and dependency management automatically.

External extensions run in the server process, outside the agent sandbox, so their directory must not be writable by the agent. Palim refuses to start when `DATA_DIR` and `AGENT_WORK_DIR` (which the sandbox mounts read-write) overlap in either direction.

## How It Works

At boot (before extension initialization), the system runs an `ExternalDependencyResolver` that:

1. **Generates `tsconfig.json`** in each external extension directory with path aliases (`@ext/types`, `@ext/sdk`, `@ext/ui`, and `@palim/ui`) and includes TypeScript and Svelte sources. It links the host `svelte` package for correct Svelte language-server resolution; the UI kit is compiled into extension bundles rather than imported from private `$lib` paths.

2. **Installs dependencies** declared in the extension's `package.json` by running `bun install --frozen-lockfile --ignore-scripts` in the extension directory. A shipped `bun.lock` is used as is: when it no longer matches `package.json`, the install fails (run `bun install` in the folder and ship the updated lockfile). Without a lockfile, Bun resolves the version ranges and writes none. Lifecycle scripts (`preinstall`, `postinstall`, ...) never run, and `bun install` sees only a minimal environment (paths, proxies, certificates, `BUN_*` and `npm_config_*`), not the server's secrets.

3. **Validates peer dependencies** against the core project's installed packages and logs warnings for any missing ones.

The resolver also runs when an extension is hot-loaded at runtime via `loadOne()`.

## package.json

Each external extension should have a `package.json`. Use `dependencies` for packages the extension needs that are NOT in the core project, and `peerDependencies` for packages you rely on from the host:

```json
{
  "name": "my-extension",
  "version": "1.2.0",
  "description": "What the extension does",
  "module": "index.ts",
  "type": "module",
  "dependencies": {
    "some-niche-package": "^2.0.0"
  },
  "peerDependencies": {
    "drizzle-orm": "^0.45.2",
    "@sinclair/typebox": "^0.34.52"
  }
}
```

**Dependency resolution rules:**

- **Peer dependencies** are verified to exist in the core project's `node_modules` but never installed separately. If missing, a warning is logged.
- **Dependencies matching a host package** at a compatible version are skipped (no duplication). The core's copy is reused at runtime.
- **Dependencies not in the host** are installed into the extension's local `node_modules/`.
- **Version conflicts** (extension requests a range incompatible with the installed host version) are logged as warnings, and the extension's version is installed locally.

**Version and description:** `package.json` is the single place for the extension's version. Read the manifest's name, version, description, and deprecation notice from it, so they can't drift apart:

```typescript
import pkg from "./package.json";

const manifest = {
  name: pkg.name,
  version: pkg.version,
  description: pkg.description,
  deprecated: pkg.deprecated, // optional: why it is deprecated and what to use instead
  // ...
} satisfies ExtensionManifest;
```

The Extension Hub shows `deprecated` from the newest release's `package.json` (or the branch head's, when there are no releases), without loading the extension. See [Deprecating an Extension](/developers/extensions/getting-started/#deprecating-an-extension).

### Publishing for the Extension Hub

The [Extension Hub](/extensions/extension-hub/) installs external extensions from a git repository with one folder per extension. A folder is offered when it has:

- an `index.ts`, and
- a `package.json` whose `name` equals the folder name and whose `version` is a [semver](https://semver.org) version (`1.2.0`, `2.0.0-rc.1`).

Releases are tags named `<name>@<version>`, matching the `package.json` version of the tagged commit:

```bash
# bump "version" in my-extension/package.json, commit, then:
git tag my-extension@1.2.0
git push origin my-extension@1.2.0
```

Untagged extensions can still be installed from a branch (updates then follow the branch) or a commit. If the repository's root `.gitignore` excludes generated files, anchor the patterns to the root (`/package.json`, not `package.json`), or the extensions' own `package.json` files are not committed.

## Generated tsconfig.json

The auto-generated `tsconfig.json` looks like this (paths are relative to your extension directory):

```json
{
  "_managed": true,
  "compilerOptions": {
    "target": "ESNext",
    "module": "Preserve",
    "moduleResolution": "bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,
    "noFallthroughCasesInSwitch": true,
    "allowImportingTsExtensions": true,
    "verbatimModuleSyntax": true,
    "noEmit": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "typeRoots": ["<relative-path>/node_modules/@types"],
    "paths": {
      "@ext/types": ["<relative-path>/src/extensions/types.ts"],
      "@ext/sdk": ["<relative-path>/src/extensions/sdk.ts"],
      "@ext/ui": ["<relative-path>/src/extensions/ui/index.ts"],
      "@palim/ui": ["<relative-path>/frontend/src/lib/extensionKit.ts"],
      "$lib/*": ["<relative-path>/frontend/src/lib/*"],
      "*": ["./node_modules/*", "<relative-path>/node_modules/*"]
    }
  },
  "include": ["./**/*.ts", "./**/*.svelte"],
  "exclude": ["node_modules"]
}
```

**Important:** Do not manually edit this file. The resolver overwrites it on every boot (detected by `"_managed": true`). If you need a custom tsconfig, set `"_managed": false` at the root level — the resolver will then leave your file untouched.

## Runtime Resolution

At runtime, external extensions are loaded via dynamic `import()` from the core process. This means:

- Bun resolves modules relative to the core project's context, so host packages "just work" without needing them in the extension's `node_modules`.
- Extension-specific packages installed in the extension's `node_modules/` are also resolvable (Bun checks local `node_modules` first, then walks up).
- The `tsconfig.json` only affects **TypeScript tooling** (IDE, type checker) — it has no effect at runtime.

## Discovery and Loading

External extensions are discovered at boot by scanning `EXTERNAL_EXTENSIONS_DIR` for `*/index.ts` patterns. They go through the same validation, dependency resolution (topological sort), and initialization flow as built-in extensions.

**Hot loading:** a filesystem watcher picks up changes in `<DATA_DIR>/extensions/` at runtime (debounced by one second):

- A new folder with an `index.ts` is loaded; a removed folder (or removed `index.ts`) is unloaded.
- A changed `index.ts` reloads the extension (unload, then load).
- As at boot, only an extension enabled in the settings is started. A new one, or one the operator disabled, is loaded as suspended.
- Changes below `<extension>/ui/` rebuild the extension's [UI pages](/developers/extensions/extension-ui/), and open pages remount with the new code.
- Changes below `<extension>/locales/` reload translation catalogs for the next client fetch.
- A reload purges the extension directory from Bun's module cache before import, so changed sibling modules and `package.json` are picked up.

Other files (helpers imported by `index.ts`) do not trigger a reload; touch `index.ts` to reload after editing them. Under `bun run dev`, Bun's watch-mode module cache means Extension Hub replacements require a server restart; normal `bun run start` and production builds are unaffected. The Extension Hub explicitly calls the watcher sync API after moving an installed folder, rather than relying only on filesystem events.

## Error Handling

- If `bun install` fails for an extension, that extension is skipped during initialization (other extensions still load normally).
- If the tsconfig cannot be written (permissions, disk full), a warning is logged and the extension still loads (runtime works fine, but IDE may show errors).
- If `package.json` is malformed, the extension is skipped entirely.
