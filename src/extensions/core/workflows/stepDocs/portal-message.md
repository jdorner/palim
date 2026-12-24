Tells the person who started the run from the portal something: what came out of it, or how far it is. They read it on the page of their submission, under **My requests**, while the run goes on.

```json5
"tell-result": {
  "type": "portal-message",
  // Markdown; each line break is kept
  "message": "{{length(steps.review.result.data.bookings)}} bookings were taken over.",
  // Optional: paths in the work directory, or values that hold files
  "files": ["{{steps.write-report.result.path}}"],
}
```

- Give it a `message`, `files`, or both. A run may send several messages, also in the middle.
- An entry of `files` is a path relative to the work directory, a file object from a file field (`{{trigger.payload.data.receipt}}`), or a list of them. A missing file fails the step. At most 20 files.
- Files are shown only while their content stays the same, so write them under a name of their own for each run, not to one file every run overwrites.
- The submitter sees neither step names nor errors nor who reviewed something. Put on each branch what they should know, e.g. the reason of a rejection: `{{steps.review.result.comment}}`.
- `secret` and `env` cannot be used here.
- In a run that was not started from the portal (by hand, a rerun, by another workflow), the step sends nothing, logs that, and completes with `sent: false`.
