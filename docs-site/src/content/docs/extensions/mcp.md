---
title: MCP
description: Bridges Model Context Protocol servers into Palim's skill system.
---

The MCP extension bridges [Model Context Protocol](https://modelcontextprotocol.io/) servers into Palim's skill system. It connects to configured MCP servers, introspects their tools, and generates skill files so the agent can use external tools without any MCP-specific awareness.

To use Palim from an MCP client such as Claude Code instead, see [MCP Server](/extensions/mcp-server/).

## Enabling

Enable the extension in the web UI under **Settings > Extensions** by toggling the switch next to "mcp".

## How It Works

1. MCP servers are configured on the **MCP Servers** page in the sidebar
2. On sync, the extension connects to each enabled server and discovers its tools
3. For each server, it generates a skill `mcp-<server>` with a SKILL.md and a sandbox command of the same name
4. The agent sees these as regular skills and calls the tools with that command

## Settings

<!-- generated:settings mcp -->

Without auto-sync, start a sync from the MCP Servers page.

## Web UI

The extension registers an **MCP Servers** page in the sidebar where you can:

- Add new MCP servers (stdio, streamable HTTP, or SSE)
- Import servers from the JSON configuration of Claude Desktop, Cursor, or VS Code. A server that cannot be reached is added too; the page reports the error, and you can sync it later
- Enable/disable individual servers. Disabling a server removes its skill; until you enable it again, it cannot be synced and its tools cannot be called
- Trigger manual sync to regenerate skills
- View connected server status and available tools

## Server Configuration

Each MCP server entry has a **Name** (lowercase letters, digits and hyphens; it names the skill `mcp-<name>`), a **Type** (`stdio`, `streamable-http` or `sse`) and an **Enabled** switch (whether the server is connected on sync). A `stdio` server takes:

- **Command** - The executable to run (e.g. `uvx`, `npx`)
- **Args** - Command arguments (e.g. `["some-mcp-server@latest"]`)
- **Env** - Environment variables passed to the server process
- **Working directory** - Optional directory the process starts in

The form edits command and args; env and working directory come from an
import (or the API) and are kept when you edit the server in the form.

HTTP and SSE servers take a **URL**, **Allow internal network** and optional **Headers** (e.g. `Authorization: Bearer …`) instead of command, args and env, or a **Connection** (see [Remote Servers with Connections](#remote-servers-with-connections)).

**Allow internal network** is off by default: Palim then contacts the server only at a public address. Turn it on for a server in your own network or on the same machine (`localhost`, `192.168.x.x`, …).

- Saving a server whose address is internal is refused until the setting is on. Every request checks the address again, so a public name that points to an internal address later is refused, too.
- For a server that uses a connection, the [connection's setting](/reference/connections/#internal-network) counts.
- In an imported JSON configuration, add `"allowPrivateNetwork": true` to the server's entry. An internal server without it is added, but cannot be synced until you turn the setting on.
- Servers from before this setting got it on the first start after the update: on when their address was internal then, otherwise off.

The setting covers only the address Palim connects to. An MCP server's tools run on that server, outside Palim's checks: a browser or fetch server can reach whatever its own machine can reach, so choose servers with that in mind.

Palim speaks MCP protocol revision 2026-07-28 and falls back to 2025-11-25 for older servers. On connect it asks the server with `server/discover` which revisions it supports. A stdio server that does not answer within 2 seconds is treated as an older server. The SSE transport still works but is deprecated in the MCP specification: prefer streamable HTTP when a server offers it.

Env and header values often hold API keys. The API never returns them: reading a server shows each env variable and header with the value `***`. When you save a server, a value left as `***` keeps the stored value, so you only retype the values you change. The values are stored in plain text in the extension's database table, not in the secret vault.

## Remote Servers with Connections

Instead of a URL and headers, an HTTP or SSE server can name a [connection](/reference/connections/) from the Connections page. The connection gives the server's address and the sign-in: its base URL, sign-in headers, and query parameters. Any connection with the capability `http` fits, e.g. an `http` connection with a bearer token, or an `mcp` connection that signs in with OAuth 2.1.

- **URL:** with a connection the URL is optional. Empty, the connection's address is the server's endpoint; otherwise the URL is a path relative to it. A URL that leads to another origin fails.
- **Headers:** the server's own headers are sent too; the connection's sign-in headers replace same-named ones.
- **Consumer:** the extension uses the connection as the consumer `ext:mcp`, so the connection's consumers must allow it (`ext:mcp`, `ext:*`, or `*`). Saving a server checks that the connection exists, has the capability `http`, and allows `ext:mcp`.
- **Tokens:** the connection is resolved before every use, so an OAuth2 access token is always current; when it changes, the extension reconnects with the new one. When the connection needs a new sign-in, syncing and tool calls fail with "sign in again" until it is signed in on the Connections page.

The Connections page lists the servers that use a connection under **Used by**, and deleting such a connection through the API asks for confirmation (`409`).

The header configuration without a connection keeps working.

### Remote Servers with OAuth

The extension adds the connection type **MCP server (OAuth)** (`mcp`) for remote servers that sign in as the [MCP authorization specification](https://modelcontextprotocol.io/specification/latest/basic/authorization) describes (OAuth 2.1 with PKCE). You enter only the **Server URL**; when you sign in on the Connections page, Palim finds the rest:

1. It sends the server a request without a token. A `401` answer's `WWW-Authenticate` header names the Protected Resource Metadata (RFC 9728) and the scopes to ask for; without it, the well-known addresses are tried.
2. The Protected Resource Metadata names the authorization server; its metadata (RFC 8414 or OpenID Connect discovery) gives the endpoints. The authorization server must support PKCE with `S256`, and the metadata's resource must cover the server URL.
3. Without a client ID, Palim needs a client at the authorization server:
   - When the authorization server announces `client_id_metadata_document_supported` and `WEB_PUBLIC_URL` is an `https` address, Palim uses the URL of its client metadata document (`<WEB_PUBLIC_URL>/api/connection-oauth/client-metadata.json`) as client ID (Client ID Metadata Documents, as the MCP specification prefers). Nothing is registered; the authorization server fetches the document during the sign-in, so it must be able to reach that address.
   - Otherwise Palim registers itself as a client by Dynamic Client Registration (RFC 7591), with the redirect address of the Connections page, as a public client (or `client_secret_post` when the server takes no public clients). Later sign-ins reuse that client while the issuer and redirect address stay the same.

Every consent and token request carries the server URL as resource indicator (RFC 8707). The connection's fields:

| Field         | Description                                                                                                                                                       |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server URL    | The MCP server's endpoint (Streamable HTTP or SSE)                                                                                                                |
| Allow internal network | The server's host may be a private address (default: off) |
| Scopes        | Optional. Empty: the scopes the server asks for in its challenge, else those its metadata lists                                                                   |
| Client ID     | Optional. Only for an authorization server that takes neither Palim's client metadata document nor dynamic client registration: a client registered there by hand |
| Client secret | Optional, for such a pre-registered client                                                                                                                        |

Set up an MCP server with OAuth like this:

1. On the Connections page, add a connection of type **MCP server (OAuth)** with the server URL and the consumer `ext:mcp`, and sign in.
2. On the MCP Servers page, add a `streamable-http` (or `sse`) server and pick the connection.

The connection's test connects to the server with the access token and reports its name. The server's own host may be a private address only with **Allow internal network**; the authorization server and every other address its metadata names must be public.

## Generated Skills

After syncing, each server gets:

- A `SKILL.md` describing available tools. Tool names and descriptions come from the remote server and are untrusted: a tool whose name breaks the MCP naming rule (`[A-Za-z0-9._-]`, at most 128 characters) is not listed, each description is flattened to one line of at most 300 characters, and the skill tells the agent to treat the descriptions as data, not instructions.
- A sandbox command `mcp-<server>` that forwards tool calls to the server:

```sh
mcp-<server> --help                         # list the tools
mcp-<server> <tool> --help                  # a tool's parameter schema
mcp-<server> <tool> --args='{"key": "value"}'  # call a tool
```

The agent reads a server's skill with `skill read mcp-<server>` to discover what tools are available.
