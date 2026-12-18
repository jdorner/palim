---
title: MCP Server
description: Lets MCP clients such as Claude Code, Cursor, or VS Code list, start, and follow Palim's workflows.
---

The MCP Server extension makes Palim itself a [Model Context Protocol](https://modelcontextprotocol.io/) server. Clients such as Claude Code, Cursor, or VS Code can then list your workflows, start runs, read their results, and answer steps that wait for a signal. For example, you can ask Claude Code: "Start the Palim workflow `monthly-report` for November and tell me the result."

It offers workflows only: no chat, files, Data Tables, or editing of workflows.

:::note[Not the same as the MCP extension]
The [MCP](/extensions/mcp/) extension works the other way round: it connects Palim's agent to other MCP servers. You can use both, or only one of them.
:::

## Installation

The extension (`mcp-server`) is an external extension: it is not part of Palim. Install it from a repository that offers it with the [Extension Hub](/guide/extensions/#the-extension-hub), or put its folder into `<DATA_DIR>/extensions/` (see [External Extensions](/developers/extensions/external-extensions/)). Then switch on **mcp-server** under **Settings > Extensions**.

## Setup

You need to be an admin, and the [secret vault](/reference/secrets/) must be configured.

1. **Create an account for MCP clients.** On the **Users** page, add a role on the **Roles** tab with only the permission `workflows:write`, then a user with that role on the **Users** tab, e.g. `mcp`. See [Users and Roles](/guide/users-and-roles/). An account with the `admin` role and a portal account are refused.
2. **Choose the account.** Open the settings of **mcp-server** under **Settings > Extensions** and select it as **Run as user**.
3. **Set the token.** Create a long random value, e.g. with `openssl rand -base64 32`, and save it there as the secret `MCP_TOKEN`. Clients sign in with it.
4. **Limit the workflows** (recommended). Under **Allowed workflows**, choose what clients may see and start. An empty list allows all workflows. See [Allowed workflows](#allowed-workflows).

While something is missing, the extension shows a warning in the settings and the endpoint answers `503`.

## Connect a client

The server speaks MCP over Streamable HTTP at this address:

```text
<Palim's address>/ext/mcp-server/mcp
```

A client must support Streamable HTTP and be able to send a fixed `Authorization` header; signing in with OAuth is not supported. In the examples, replace `http://localhost:3000` with the address of your Palim and `<MCP_TOKEN>` with the token. When the client runs on another machine, use an `https` address, since the token is sent with every request.

### Claude Code

```bash
claude mcp add --transport http palim http://localhost:3000/ext/mcp-server/mcp \
  --header "Authorization: Bearer <MCP_TOKEN>"
```

This adds the server for the current project; with `--scope user` it is available in all your projects. `claude mcp list` shows whether the connection works.

### Cursor

In `~/.cursor/mcp.json`, or `.cursor/mcp.json` in a project:

```json
{
  "mcpServers": {
    "palim": {
      "url": "http://localhost:3000/ext/mcp-server/mcp",
      "headers": { "Authorization": "Bearer <MCP_TOKEN>" }
    }
  }
}
```

### VS Code

In `.vscode/mcp.json`. VS Code asks for the token once, so it is not in the file:

```json
{
  "inputs": [
    { "type": "promptString", "id": "palim-token", "description": "Palim MCP token", "password": true }
  ],
  "servers": {
    "palim": {
      "type": "http",
      "url": "http://localhost:3000/ext/mcp-server/mcp",
      "headers": { "Authorization": "Bearer ${input:palim-token}" }
    }
  }
}
```

Do not commit a file that contains the token itself.

## Tools

| Tool             | Arguments                   | What it does                                                                                              |
| ---------------- | --------------------------- | --------------------------------------------------------------------------------------------------------- |
| `list_workflows` | none                        | Lists the workflows with description, group, trigger type, and run counts, and workflow files with errors |
| `get_workflow`   | `name`                      | Shows a workflow's steps and edges, its recent runs, and the JSON Schema of its trigger payload, if known |
| `start_workflow` | `name`, `payload?`          | Starts a run and returns its `runId` and a link to the run page                                           |
| `get_run`        | `runId`, `waitSeconds?`     | Shows the status of a run and of each step, with errors and results                                       |
| `list_runs`      | `name`                      | Lists up to 20 recent runs of a workflow, newest first                                                    |
| `signal_run`     | `runId`, `step`, `payload?` | Resumes a step that waits for a signal                                                                    |

- **Runs take time.** `start_workflow` returns at once; the client follows the run with `get_run`. With `waitSeconds` (at most 30), `get_run` waits while the run is still `running`.
- **Payload.** The `payload` of `start_workflow` is available in the workflow as `{{trigger.payload}}`. Any workflow can be started, whatever its trigger, also a [draft](/guide/workflow-editor/#drafts).
- **Results.** `get_run` includes step results only for runs the run-as user started, so in general those started over MCP. Other runs show statuses and errors. Results above the **Result size limit** are cut to a preview.
- **Waiting steps.** A `waitFor` step appears as `waiting-signal`, with the event it waits for and the schema of the expected payload (`waitInputSchema`). `signal_run` resumes it. See [Signals](/reference/workflows/definitions/#signals).
- **Errors**, such as an unknown workflow or a payload that does not match, are returned as tool errors, so the client's model can react to them.

## Allowed workflows

Each entry is a pattern for `workflow:<name>`:

| Pattern                   | Allows                                     |
| ------------------------- | ------------------------------------------ |
| `workflow:*` or `*`       | Every workflow                             |
| `workflow:report-*`       | Workflows whose name starts with `report-` |
| `workflow:monthly-report` | Exactly this workflow                      |

The list suggests `workflow:*` and every existing workflow; type a prefix pattern yourself. For a client, all other workflows and their runs do not exist: they are not listed, and using their name or run ID gives "not found".

## Settings

Open them under **Settings > Extensions** with a click on **mcp-server**:

| Setting           | Description                                                          |
| ----------------- | -------------------------------------------------------------------- |
| Run as user       | The account all MCP calls act as                                     |
| Allowed workflows | Patterns of the workflows clients may use; empty allows all          |
| Result size limit | How many characters of step results one `get_run` answer may contain |

| Secret      | Description                        |
| ----------- | ---------------------------------- |
| `MCP_TOKEN` | Token that clients send to sign in |

The links to run pages use `WEB_PUBLIC_URL` when it is set (see [Configuration](/reference/configuration/)).

## Security

- **One identity.** All clients share the token and act as the run-as user. That user's permissions apply, the user owns the runs, and the steps run as that user, including access to secrets and connections.
- **Starting means running.** A client's model can start every allowed workflow, with everything it does: agent steps, HTTP requests, messages. Allow only workflows you would let that model start by itself.
- **Results leave Palim.** Step results go to the client and the model behind it, which may be a cloud service. They can contain confidential data, also values from secrets that a step puts into its result.
- **Revoking access.** Change `MCP_TOKEN` to lock out all clients; it takes effect at once. Disabling the run-as user also blocks every request, and runs that user started fail at their next step. The user cannot be deleted while it is selected in the settings.

## Troubleshooting

| Answer                   | Cause                                                                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `401 Unauthorized`       | The token is missing or wrong. The header must be `Authorization: Bearer <MCP_TOKEN>`                                                                  |
| `403 Origin not allowed` | The request comes from a web page on another address. Only Palim's own address is accepted; clients outside a browser are not affected                 |
| `405 Method not allowed` | The address was opened in a browser, or the client uses the old SSE transport. The server only takes `POST`                                            |
| `429`                    | More than 60 requests per minute from one IP address (see [Request rate limits](/reference/api-security-model/#request-rate-limits))                   |
| `503`                    | The token or the run-as user is missing, or the user is disabled, a portal account, or an admin. The message and the warning in the settings say which |
| "Workflow not found"     | There is no workflow of that name, or **Allowed workflows** does not include it                                                                        |

The server is stateless and speaks MCP protocol revision 2026-07-28, and 2025-11-25 for older clients.
