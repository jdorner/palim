---
title: Quickstart
description: Ask the chat for a Hacker News summary, turn the conversation into a daily workflow, and run it.
---

In this tutorial you ask the chat to do something once, then have it turn
that conversation into a workflow that does the same thing every morning. You
end up with a scheduled workflow that writes the top five Hacker News stories
to a Markdown file each day.

It takes about ten minutes, most of it waiting for the model. The model's
answers differ from run to run, so your chat, workflow, and summary will not
match the screenshots word for word.

## Before you begin

- Complete [Installation](/start/installation/) and sign in as the
  administrator.
- Palim needs internet access to reach `news.ycombinator.com` and the linked
  articles.
- Use a model that handles tool calls well. Palim's agent works in a sandbox
  and gets everything done through commands, so a model that cannot call tools
  reliably will not get far.

## 1. Enable Web Fetch

Out of the box the agent has no internet access. The **web-fetch** extension
gives it the `web fetch` command, which reads a web page as plain text, plus
`curl` and `wget`.

Open **Settings**, choose the **Extensions** tab, and switch **web-fetch** on.

![The Extensions tab in Settings, with web-fetch switched on](../../../assets/screenshots/quickstart-web-fetch.png)

## 2. Ask the chat

Open **Chat** and send:

```text
Summarize the top 5 stories on Hacker News right now, one line each, with the link.
```

The agent fetches the front page, picks the first five stories, and answers
with one line per story. Under the answer you see the commands it ran, such as
`web fetch "https://news.ycombinator.com/"`. Those commands are what the next
step turns into a workflow.

## 3. Turn it into a workflow

In the same chat, send:

```text
Make that a workflow that runs every morning at 7 UTC and saves the summary as a Markdown file in the folder hn-digest, named after the date.
```

The agent goes back over the commands it ran, drops the ones that were only
exploration, and shows you a plan: the steps of the workflow, what each one
does, and the schedule. It writes nothing until you agree. If the plan looks
right, answer:

```text
Yes, go ahead.
```

The agent creates the schedule and the workflow, checks the workflow for
errors, and shows it as a card in the chat. It may also offer a test run.

![The chat after the workflow was created: the workflow card with its schedule trigger and steps, and the agent's summary](../../../assets/screenshots/quickstart-chat.png)

If the agent asks something else first, such as which time zone you mean,
answer it and continue.

## 4. Look at the workflow

Open **Workflows** and select **hn-digest**. The page shows the workflow as a graph: the schedule
trigger, followed by the steps the agent wrote.

![The hn-digest workflow: a schedule trigger, an agent step that summarizes the top five stories, and an agent step that saves the file, with the banner Not approved and its buttons Approve and Approve and activate](../../../assets/screenshots/quickstart-workflow.png)

The shape depends on what the agent did in the chat. In this run one agent
step reads the front page and summarizes the first five stories, and a second
one saves the summary as a file. Another run may take the Hacker News API: an
HTTP request for the IDs of the top stories, a loop that fetches them one by
one, and an agent step that writes the file. Either works. Select a
step to see its prompt and settings.

Palim runs only workflows you have approved. Click **Approve** in the banner:
now you can run the workflow by hand, but its schedule does not start it yet.
That gives you a chance to test it first.

## 5. Run it by hand

Choose **Run Workflow**. The run page opens and shows each step as it runs;
the run ends as **completed** once the file is written.

![The run page of hn-digest: the trigger and all steps succeeded, and the run is completed](../../../assets/screenshots/quickstart-run.png)

The file is in your work directory (`AGENT_WORK_DIR`, `.work/` by default) at
`hn-digest/<today's date>.md`, for example:

```md
# Hacker News Top 5

1. **Ask HN: Is requiring Full Disk Access for a coding test normal now?** — A discussion about whether employers increasingly require candidates to grant Full Disk Access as part of coding assessments, with commenters debating privacy and hiring practices. https://news.ycombinator.com/item?id=51090202
2. **Show HN: Websites that closed for the holidays for security reasons** — A blog post collecting websites that shut down over the holiday season, some citing security concerns, presented as a quirky catalog of self-imposed cyber-safety vacations. https://www.adriankrebs.ch/blog/holiday-shutdowns/
3. **A 26-year-old glibc bug that gives you root without a password** — Security research describing a long-standing vulnerability in glibc that could allow local privilege escalation to root without needing a password. https://wakefield.co/research/glibc-local-privilege-escalation
4. **A fast, formally verified, and trustworthy Wasm compiler** — An arXiv paper presenting a WebAssembly compiler that is both high-performance and formally verified, aiming to guarantee the compiled code's correctness. https://arxiv.org/abs/2612.42643
5. **Ask HN: Best short but information dense books?** — A thread seeking recommendations for books that are brief yet packed with valuable information, spanning topics from science to computing. https://news.ycombinator.com/item?id=51109767
```

Read the file, not only the run status. A step can complete while its result
is an error message, for example when the agent could not reach a page.

## 6. Activate it

Back on the workflow page, turn on **Automatic starts**. From now on the workflow runs every morning at 7:00 UTC, as long as Palim is running.
Its schedule is listed under **Schedules**; every run appears in the
workflow's **Runs** tab.

## Next steps

- Get the digest on your phone: enable the [ntfy](/extensions/ntfy/) extension
  and ask the chat to add a notification step that sends the summary.
- Read [Building Workflows in the Chat](/guide/workflows-in-chat/) for the
  other ways to make a workflow with the agent, and for approvals and triggers.
- See the [Workflows reference](/reference/workflows/definitions/) for the
  full definition format.

## Troubleshooting

### The chat says it cannot fetch the page

Check that **web-fetch** is switched on (step 1) and that the machine running
Palim can reach `news.ycombinator.com`. Then send the message again.

### The run completed, but the file contains an error

Open the run page and select the agent step to read its output. A common cause
is a step that uses a command without the skill it comes from: a step only has
the commands of the skills listed in its `skills`, while the chat has all of
them. The editor flags this as a
[design warning](/reference/workflows/definitions/#design-warnings). Ask the
chat to fix the workflow, or add the skill in the step's settings.

### The run fails with a context or length error

The step passed more text to the model than fits its context, for example the
raw HTML of several articles. Ask the chat to fetch pages with `web fetch`,
which returns readable text cut to size, or to handle one story per loop pass.

### The workflow does not run at 7:00

Check that **Automatic starts** is on (step 6), that Palim was running at
7:00 UTC, and that the schedule is listed under **Schedules**.
