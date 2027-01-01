```json5
"notify-slack": {
  "type": "http-request",
  "url": "{{env.SLACK_WEBHOOK_URL}}",
  "method": "POST",
  "body": "{\"text\": \"Invoice {{steps.extract-data.result.invoice}} processed.\"}",
}
```

- `headers` is an object of key-value strings. **Omit it entirely if you have no custom headers**; do not set it to an empty string.
- When a `body` is present and no `Content-Type` header is set, `application/json` is applied automatically.
- Use `responseFormat: "json"` to read fields of the response downstream, e.g. `{{steps.<slug>.result.body.id}}`.
- A status outside `expectedStatus` (or outside 2xx when it is not set) fails the step.
- Private and loopback targets (`localhost`, `10.x`, `192.168.x`, `169.254.169.254`, …) are refused, also after a redirect, unless an administrator listed them in the `allowHosts` setting of `core-wf-steps`. With a connection, its own host may be private when the connection has "Allow internal network" on. A response body over 10 MiB fails the step.

```json5
// With custom headers:
"headers": { "Authorization": "Bearer {{secret.API_TOKEN}}" }
```

**With a connection** (preferred for APIs that need a sign-in): set `connection` to the name of a connection with capability `http` (`workflow connections` lists them) and give `url` as a path relative to its base URL. The connection adds the token, password, or API key; the workflow never sees it. Do not add an `Authorization` header yourself: the connection's auth replaces it.

```json5
"get-issue": {
  "type": "http-request",
  "connection": "github-api",
  "url": "/repos/acme/app/issues/{{trigger.payload.number}}",
  "method": "GET",
  "responseFormat": "json",
}
```

- `connection` is a plain name, not a template. The connection's consumers must allow the workflow (`workflow:<name>` or `workflow:*`); otherwise the step fails.
- A `url` that leads to another host than the base URL fails the step.
