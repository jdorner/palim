---
title: Web Fetch
description: Lets the agent fetch webpages and convert HTML to readable markdown via a web sandbox command.
---

The Web Fetch extension gives the agent the ability to fetch and read webpages via the `web` and `curl` sandbox commands. Both convert HTML to readable markdown; `wget` points the agent to them.

## Enabling

Enable the extension in the web UI under **Settings > Extensions** by toggling the switch next to "web-fetch".

## How It Works

The extension provides a skill with a sandbox script. When the agent needs to look something up online, it runs the `web fetch` command in the sandbox shell. The script fetches the URL, converts HTML to markdown, and returns truncated plaintext.

Requests go through the SDK's `safeFetch`: private, loopback and link-local targets (`localhost`, `192.168.x.x`, the `169.254.169.254` metadata address and so on) are refused, on the first request and on every redirect, unless they are allowlisted. Downloads stop at 5 MiB. See [API security model](/reference/api-security-model/#outbound-requests-to-agent-chosen-targets).

## APIs with a Connection

`curl --connection <name> <path>` calls an API with the access data of a [connection](/reference/connections/), without the agent ever seeing it:

```sh
connections list
curl --connection gitea "/api/v1/repos/acme/app/issues?state=open"
curl --connection gitea -X POST -H "Content-Type: application/json" -d '{"title":"Bug"}' "/api/v1/repos/acme/app/issues"
```

- The script posts the request to `POST /ext/web-fetch/connection-request`. The host resolves the connection as the consumer `agent:sandbox`, joins the path to its base URL, adds its sign-in headers and query parameters (replacing same-named headers of the agent), and sends it through `safeFetch`. Only the response goes back.
- **Only the base URL:** a path that leads to another origin is refused, and the sign-in headers are dropped on a redirect that leaves the origin. The base URL's own host may be internal only when the connection [allows the internal network](/reference/connections/#internal-network); other internal targets need `allowHosts`.
- **Release:** a connection is open to the agent only when its consumers match `agent:sandbox`: `agent:sandbox`, `agent:*`, or `*`. New connections have no consumers, so none is open by default. `connections list` (`GET /ext/web-fetch/connections`) shows the agent the open HTTP connections: name, type, status, base URL, description.
- **Who may call it:** the route needs `chat:write`, like sending a chat prompt. The sandbox calls it with the identity of the job (the chat user, or a built-in account in workflow steps and background work).
- **Audit:** the vault logs every secret read for the consumer `agent:sandbox`; the extension logs the user, the connection, the method and the path of each request.
- The same identity serves the chat agent and workflow agent steps. A non-2xx answer fails the command with the status and the first 2000 characters of the body.
- Mind what an API answers: an endpoint that echoes the request headers would show the token to the agent. Open only connections to APIs you trust with that.

## Settings

<!-- generated:settings web-fetch -->

A hostname entry allows every address the name resolves to; an IP or CIDR entry allows those addresses whatever name points at them. Changes apply to the next request. The env override also takes a comma-separated list.

## Command Reference

### Fetch a webpage

```sh
web fetch [options] "<url>"
```

**Arguments:**

- `url` - Full URL to fetch (must start with `http://` or `https://`)

**Options:**

- `-m`, `--max-length <n>` - Max characters to return (default: 12000)
- `-H`, `--header "Name: Value"` - HTTP header to send (repeatable)

### curl and wget

For convenience the extension also registers a `curl` command that runs through
the same fetch-and-convert path as `web fetch`. It has these options, and short
ones can be joined (`-sSL`, `-XPOST`):

- `-X`, `-H`, `-s`, `-L`, `-o` and `--max-length`
- `-d`, `--data-binary` and `--json` for the request body; `@<file>` sends a text file from the sandbox and `@-` sends stdin. `--data-raw` sends a leading `@` as text. As in curl, `--json` sets the JSON headers and the others send `Content-Type: application/x-www-form-urlencoded`, unless `-H` sets another one.
- `-S`, `-f`, `--compressed`, `-m` and `--connect-timeout` are accepted without effect: an HTTP error always fails the command, and the timeout is always 15 seconds. `-A` only has an effect with `--connection`.

Any other option, or a second URL, fails the command before a request is sent, so
the agent never takes a different request for the one it asked for.

A `wget` command is registered too, but it only prints a message pointing you at
`web fetch` or `curl` instead.

## Examples

```sh
# Read documentation
web fetch "https://bun.sh/docs/runtime/bunfig"

# Limit output length
web fetch --max-length 5000 "https://example.com/article"

# Custom authorization header
web fetch -H "Authorization: Bearer mytoken123" "https://api.example.com/data"

# Multiple headers with length limit
web fetch -H "Authorization: Bearer tok" -H "Accept: application/json" -m 8000 "https://api.example.com/v2/items"
```

## Notes

- Only HTTP and HTTPS URLs are supported
- HTML is automatically converted to markdown
- Output is truncated to avoid exceeding context limits (default 12000 chars)
- Requests have a 15-second timeout
- Addresses on the local network are refused unless allowlisted (see Settings)
- A standard browser User-Agent header is always sent; a `User-Agent` given with `-H` is ignored
- JavaScript-rendered content may be incomplete
