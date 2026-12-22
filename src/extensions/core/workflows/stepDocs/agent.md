Runs an LLM prompt. The agent's text response becomes the step result.

```json5
"extract-data": {
  "type": "agent",
  "tools": ["exec", "read_file"],
  "prompt": "Extract the invoice number and total from:\n{{trigger.payload}}\nReturn as JSON.",
}
```

Agent step with skills — the agent gets the full skill context and can read skill instructions at runtime:

```json5
"update-tasks": {
  "type": "agent",
  "tools": ["exec", "write_file"],
  "skills": ["task-list", "memory-management"],
  "prompt": "Review the current task list and mark completed items.\nUpdate the memory file with a summary of changes.",
}
```

- `prompt` is one string (lines separated by `\n`, an array of lines is refused); it supports `{{template}}` expressions.
- `tools` lists the tool names the agent may call; `skills` lists the skills it may read. A skill also brings its commands: a prompt that runs `curl`, `wget` or `web` needs `"skills": ["web-fetch"]`, `workflow` needs `workflows`, and so on. Without the skill the command does not exist in the step.
- Optional `outputSchema` (JSON5 type hints, e.g. `{ category: "string", total: "number", day: "date" }`; NOT JSON Schema: write `day: "date"`, never `day: { type: "string", format: "date" }`) makes the agent answer with a JSON object of that shape. The object becomes the result, so later steps read `{{steps.<slug>.result.category}}`. Do not describe the answer in the prompt (no request for JSON, no list of keys, no example answer): the engine adds the shape from the schema, and a second description can contradict it. Type hints: `"string"`, `"number"`, `"boolean"`, `"date"` (text `YYYY-MM-DD`; use it for every date a later step or a form date field reads), `"object"` (open), `"any"`, a nested map, or `[item]`. Every field must be filled with its type; a field that may be empty (e.g. no category) is written `category: "any"`, the only hint that accepts `null`, and the prompt does not say how to write "empty". Without `outputSchema` the result is free text.
- Prefer deterministic step types over `agent`; use an `agent` step only when no deterministic type fits.
