# Contributing to Palim

Thanks for your interest in contributing! This document covers the essentials to get you up and running.

## Local Setup

See the [README](./README.md) Quick Start section:

```bash
bun install
bun run setup
bun run dev
```

Requirements:

- **Bun** >=1.4.3 and <1.6.0
- **An LLM endpoint** (with OpenAI-compatible API)

## Code Style

We use [Biome](https://biomejs.dev/) for linting and formatting. Configuration lives in `biome.json`.

```bash
bun run check     # Lint + format (auto-fixes where possible)
```

Please run this before committing - CI will fail on lint errors.

Key conventions:

- File naming: `camelCase.ts` for backend, extension entry points are always `index.ts`
- JSDoc on all exported functions, classes, interfaces, and type aliases
- TypeBox schemas for input validation (no raw `any` casts)
- Prefer `Bun.file()` / `Bun.write()` over `node:fs`
- No hardcoded URLs or ports - use `src/config.ts` or environment variables

## Testing

We use Bun's built-in test runner.

```bash
bun run test                        # Run all tests
bun --env-file=.env.test test path/to/file.test.ts  # Run a single test file (without your .env)
```

Conventions:

- Test files are **co-located** next to the source file: `foo.ts` → `foo.test.ts`
- Use `describe()` + `test()` (not `it()`)
- No mocking frameworks - use in-memory implementations or lightweight fakes
- No snapshot tests
- Tests must pass without external services (no running LLM server, no Telegram token)

Example structure:

```typescript
import { describe, expect, test } from "bun:test";
import { myFunction } from "./myModule";

describe("myFunction", () => {
  describe("basic behavior", () => {
    test("returns expected result for valid input", () => {
      expect(myFunction("hello")).toBe("HELLO");
    });
  });

  describe("edge cases", () => {
    test("throws on empty input", () => {
      expect(() => myFunction("")).toThrow();
    });
  });
});
```

## Pull Requests

### Branch Naming

Use a descriptive prefix:

- `feat/short-description` - New features
- `fix/short-description` - Bug fixes
- `refactor/short-description` - Code restructuring
- `docs/short-description` - Documentation only

### Commit Messages

Write clear, concise commit messages:

```text
feat: add webhook retry logic

fix: prevent duplicate session creation on reconnect

docs: update secrets section in README
```

Use [Conventional Commits](https://www.conventionalcommits.org/) style (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`).

### PR Checklist

Before opening a PR, make sure:

- [ ] `bun run check` passes (no lint errors)
- [ ] `bun run test` passes
- [ ] New code has JSDoc comments on exports
- [ ] New features include co-located tests
- [ ] The PR description summarizes what changed and why
- [ ] Changes that users notice are listed under **Unreleased** in `CHANGELOG.md`

## Releases

For maintainers. A version tag on `main` publishes the release: `.github/workflows/release.yml` checks the tag, pushes the image to `ghcr.io/jdorner/palim`, and creates the GitHub release with the notes from `CHANGELOG.md`.

1. In a pull request, set the new `version` in `package.json` and move the entries under **Unreleased** in `CHANGELOG.md` to a heading `## [0.3.0] - YYYY-MM-DD`. Add **Before you update** if something needs the user's attention, and update the links at the end of the file.
2. Merge it and wait until CI on `main` is green.
3. Tag the merged commit and push the tag:

   ```bash
   git switch main && git pull
   git tag -a v0.3.0 -m "Palim 0.3.0"
   git push origin v0.3.0
   ```

4. Check the release page and the image.
5. To publish the image to another registry as well, run `bun run publish` on the same commit with a clean working tree. `scripts/publish.ts` describes the settings (`REGISTRY_*`).

While the version starts with `0.`, raise the minor version for new features and changes that need attention, and the patch version for fixes. A tag such as `v0.3.0-rc.1` becomes a pre-release and doesn't move the `latest` image.
