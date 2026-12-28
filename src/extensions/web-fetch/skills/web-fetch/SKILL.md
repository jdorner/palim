---

name: web-fetch
description: Fetch and read webpages to retrieve information from the internet, and call APIs signed in by a connection (curl --connection)
---

# Web Access

## Overview

The `web` command allows you to fetch webpages and extract their text content. Use it to look up information, read documentation, check online resources, or retrieve data from URLs.

## When to use

- When the user asks you to look something up online
- When you need to read a webpage, article, or documentation page
- When the user provides a URL and wants you to retrieve its content
- When you need current information that may be available on the web

## Command reference

### Fetch a webpage

```sh
web fetch [options] "<url>"
```

Fetches the given URL and returns the page content as plain text. Output is truncated to a reasonable length to avoid overwhelming context.

**Arguments:**

- `url`: The full URL to fetch (must start with `http://` or `https://`)

**Options:**

- `-m`, `--max-length <n>`: Max characters to return (default: 12000)
- `-H`, `--header "Name: Value"`: HTTP header to send (repeatable)

## Examples

### Read a documentation page

```sh
web fetch "https://bun.sh/docs/runtime/bunfig"
```

### Fetch with a shorter limit

```sh
web fetch --max-length 5000 "https://example.com/article"
```

### Fetch with an authorization header

```sh
web fetch -H "Authorization: Bearer mytoken123" "https://api.example.com/data"
```

### Fetch with multiple custom headers and a length limit

```sh
web fetch -H "Authorization: Bearer tok" -H "Accept: application/json" -m 8000 "https://api.example.com/v2/items"
```

## APIs with a connection

An administrator can open a **connection** (an API with its base URL and sign-in) to you. Then you call that API without ever seeing its token:

```sh
connections list                                   # the connections you may use
curl --connection <name> [options] "<path>"        # path relative to the connection's base URL
```

The host adds the sign-in (header or query parameter) to the request. All options of this `curl` work (`-X`, `-H`, `-d`, `--json`, `-o`, `--max-length`; see `curl --help`). An option it does not have is an error and nothing is sent.

```sh
curl --connection gitea "/api/v1/repos/acme/app/issues?state=open"
curl --connection gitea --json '{"title":"Bug"}' "/api/v1/repos/acme/app/issues"
curl --connection gitea --json @issue.json "/api/v1/repos/acme/app/issues"   # body from a text file
```

- The path must stay on the connection's server; a full URL to another host is refused.
- When an API has a connection, use it instead of putting a token into `-H`.
- If `connections list` shows none, or a connection is refused, tell the user: an administrator must add the consumer `agent:sandbox` (or `agent:*`) to the connection on the Connections page. Don't retry.
- A non-2xx answer shows the status and the start of the body; read it, it usually says what was wrong.

## Notes

- Only HTTP and HTTPS URLs are supported
- The command converts HTML content automatically to markdown
- Output is truncated to avoid exceeding context limits (default 12000 chars)
- Requests have a 15-second timeout
- Addresses on the local network (`localhost`, `10.x`, `192.168.x`, `169.254.169.254`, …) are refused unless an administrator allowed them; don't retry such a URL, tell the user instead
- A standard browser User-Agent header is always sent to avoid bot-blocking
- If a page requires JavaScript rendering, the extracted content may be incomplete
- Respect robots.txt and terms of service — use responsibly
