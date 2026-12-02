# Web Fetch

The Web Fetch extension gives the agent the ability to fetch and read webpages via the `web` and `curl` sandbox commands. Both convert HTML to readable markdown; `wget` points the agent to them.

## Enabling

Enable the extension in the web UI under **Settings > Extensions** by toggling the switch next to "web-fetch".

## How It Works

The extension provides a skill with a sandbox script. When the agent needs to look something up online, it runs the `web fetch` command in the sandbox shell. The script fetches the URL, converts HTML to markdown, and returns truncated plaintext.

Requests go through the SDK's `safeFetch`: private, loopback and link-local targets (`localhost`, `192.168.x.x`, the `169.254.169.254` metadata address and so on) are refused, on the first request and on every redirect, unless they are allowlisted. Downloads stop at 5 MiB. See [API security model](../api-security-model.md#outbound-requests-to-agent-chosen-targets).

## Settings

| Setting      | Env override                | Default | Description                                                                                                                                       |
| ------------ | --------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `allowHosts` | `EXT_WEB_FETCH_ALLOW_HOSTS` | `[]`    | Private or loopback targets the agent may fetch: hostnames (`llm.lan`), domain suffixes (`.corp.example`), IPs or CIDR ranges (`192.168.1.0/24`). |

A hostname entry allows every address the name resolves to; an IP or CIDR entry allows those addresses whatever name points at them. Changes apply to the next request. The env override takes a comma-separated list or a JSON array.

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
