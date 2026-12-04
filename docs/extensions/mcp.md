# MCP

The MCP extension bridges [Model Context Protocol](https://modelcontextprotocol.io/) servers into Palim's skill system. It connects to configured MCP servers, introspects their tools, and generates skill files so the agent can use external tools without any MCP-specific awareness.

## Enabling

Enable the extension in the web UI under **Settings > Extensions** by toggling the switch next to "mcp".

## How It Works

1. MCP servers are configured via the web UI (Settings > MCP Servers page)
2. On sync, the extension connects to each enabled server and discovers its tools
3. For each server, it generates a skill file (SKILL.md) and proxy scripts
4. The agent sees these as regular skills and can invoke the tools via sandbox commands

## Settings

All settings are configurable in the web UI under **Settings > Extensions > MCP**.

### Auto-sync on Boot

When enabled, the extension automatically connects to all enabled MCP servers and regenerates skills on startup. When disabled, you must manually trigger a sync from the MCP Servers page.

Default: `false`

## Environment Variable Override

| Setting   | Environment Variable |
| --------- | -------------------- |
| Auto-sync | `EXT_MCP_AUTO_SYNC`  |

## Web UI

The extension registers an **MCP Servers** page in the sidebar where you can:

- Add new MCP servers (command, args, env)
- Enable/disable individual servers
- Trigger manual sync to regenerate skills
- View connected server status and available tools

## Server Configuration

Each MCP server entry consists of:

- **Command** - The executable to run (e.g. `uvx`, `npx`)
- **Args** - Command arguments (e.g. `["some-mcp-server@latest"]`)
- **Env** - Environment variables passed to the server process
- **Enabled** - Whether the server should be connected on sync

HTTP and SSE servers take a **URL** and optional **Headers** (e.g. `Authorization: Bearer …`) instead of command, args and env.

Palim speaks MCP protocol revision 2026-07-28 and falls back to 2025-11-25 for older servers. On connect it asks the server with `server/discover` which revisions it supports. A stdio server that does not answer within 2 seconds is treated as an older server. The SSE transport still works but is deprecated in the MCP specification: prefer streamable HTTP when a server offers it.

Env and header values often hold API keys. The API never returns them: reading a server shows each env variable and header with the value `***`. When you save a server, a value left as `***` keeps the stored value, so you only retype the values you change. The values are stored in plain text in the extension's database table, not in the secret vault.

## Generated Skills

After syncing, each server gets:

- A `SKILL.md` describing available tools. Tool names and descriptions come from the remote server and are untrusted: a tool whose name breaks the MCP naming rule (`[A-Za-z0-9._-]`, at most 128 characters) is not listed, each description is flattened to one line of at most 300 characters, and the skill tells the agent to treat the descriptions as data, not instructions.
- Proxy scripts in the skill's `scripts/` directory that the agent calls via `exec`

The agent reads a server's skill with `skill read <server-name>` to discover what tools are available.
