Answers the webhook call that started the workflow. While a workflow has such a step, the call waits for it instead of getting an immediate `202`.

```json5
"reply": {
  "type": "webhook-response",
  // Optional, default 200
  "status": 200,
  // Optional
  "headers": { "X-Order-Id": "{{trigger.payload.orderId}}" },
  // Optional
  "body": "{{steps.check-order.result}}",
}
```

Without a `Content-Type` header, a body that is valid JSON is sent as `application/json` and any other body as `text/plain`.

- The answer is sent as soon as the step runs. Steps after it still run, so put slow work that the caller does not need behind it.
- The first `webhook-response` step that runs answers the call. Put one on each branch of an `if` or `case` to answer differently; a later one in the same run is only logged.
- If the step is not reached within the **Response Timeout** of the Webhooks extension, the caller gets a `202` with a `statusUrl`, and fetches the answer there later. Agent steps can take that long.
- If the run fails first, the caller gets a `500` without details. If it ends without reaching the step, a `200` that says so.
- In a run that no webhook started, for example a manual one, the step completes and its result shows the response.
- Headers that control the connection, cookies (`Set-Cookie`) and `Content-Security-Policy` are ignored.
