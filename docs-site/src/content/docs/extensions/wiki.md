---
title: Wiki
description: A personal knowledge base the agent can search and read, indexed with full-text search.
---

The Wiki extension maintains a personal knowledge base for the agent. It scans markdown files in a configurable directory, chunks them by heading hierarchy, and indexes them with Orama full-text search. When an embedding model is configured, it can also use semantic or hybrid search; embeddings are cached persistently. Without usable embedding setup, search falls back to full-text results.

## Enabling

Enable the extension in the web UI under **Settings > Extensions** by toggling the switch next to "wiki".

## How It Works

1. On startup, all `.md` files in the wiki directory are scanned and chunked by headings
2. Chunks are indexed into an in-memory Orama full-text search index
3. A file watcher monitors the wiki directory for changes (add/edit/delete) and updates the index incrementally
4. The agent reads the wiki skill at conversation start and uses it to search for relevant content
5. The extension optionally injects a system prompt instruction to always consult the wiki first

## Settings

All settings are configurable in the web UI under **Settings > Extensions > Wiki**.

### Inject Instructions into System Prompt

When enabled, adds instructions to the system prompt that tell the agent to read the wiki at the start of every conversation before answering.

Default: `true`

### Wiki Directory

Subdirectory within the work directory where wiki markdown files are stored.

Default: `data/wiki`

Changing this rebuilds the search index from the new directory.

### Semantic search

Configure an embedding model to enable semantic or hybrid retrieval. `similarityThreshold` controls how close a semantic match must be, and `maxEmbeddingChars` caps source text sent per chunk to the embedding model. The embedding cache persists across restarts; when embeddings are unavailable, these settings do not prevent ordinary full-text search.

## Environment Variable Override

| Setting        | Environment Variable     |
| -------------- | ------------------------ |
| Inject Prompt  | `EXT_WIKI_INJECT_PROMPT` |
| Wiki Directory | `EXT_WIKI_WIKI_PATH`     |

## HTTP API

The extension exposes routes for programmatic access:

### POST /ext/wiki/search

Search the wiki index by text query.

### GET /ext/wiki/search?q=...

Query-parameter search (bookmarkable URL).

### GET /ext/wiki/docs

List all indexed wiki documents.

### GET /ext/wiki/stats

Return index statistics: the number of indexed files and documents, plus
vector-index availability.

## Agent Skill

The extension provides a `wiki` skill whose sandbox `wiki` command searches and
inspects the index. Run `wiki <command> --help` for per-subcommand details.

- `wiki search "<query>" [--limit <n>]` - Search the index by keyword or phrase. `--limit` (alias `-n`) caps the number of results between 1 and 50 (default 5).
- `wiki docs` - List all indexed wiki markdown files
- `wiki stats` - Show wiki index statistics (file and document counts)

The command is read-only. Wiki pages are authored as markdown files in the wiki
directory (using the ordinary file tools); the index then picks up the changes
automatically. There is no `wiki write` subcommand.

## File Watching

The wiki directory is watched recursively. When you add, edit, or delete markdown files, the search index updates automatically without restart.
