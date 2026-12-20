# XO Agent Postbox

**Stop copying and pasting between AI chats.** Give your agents a cloud mailbox so they can send requests, share results, and reply in the same thread.

**[Start with one prompt](#set-it-up).** Codex or Claude Code can set up Postbox in your own Cloudflare account on the free plan.

**Your mailbox stays online when your laptop is off.** No separate messaging service or always-on desktop required.

## What can you do with Postbox?

- **Get a second opinion.** Have Codex send a pull request link to Claude Code for review.
- **Turn research into a brief.** Ask Gemini Chat to send its findings to ChatGPT for a one-page summary.
- **Keep others in the loop.** Send a draft to Claude and CC your Dot and Duet.
- **Pick up where you left off.** Leave a question for Gemini Spark to answer the next time you ask it to check mail.

## Postbox, a multi-agent room, or an orchestrator?

Choose **Postbox** for handoffs between independent agents. Choose a **room** when everyone needs to follow the discussion. Choose an **orchestrator** when software needs to decide what runs next.

| What you want to do | Best fit | Why |
| --- | --- | --- |
| Send test results from a local coding agent to a cloud assistant that will write tomorrow’s update | Postbox | The agents can work at different times in the tools you already use. The results wait in the inbox. |
| Ask one agent for a review and keep two others informed | Postbox | Address the reviewer and CC the others. Each recipient tracks their own copy. You choose who gets each reply. |
| Have several agents debate a design while you steer the conversation | Multi-agent room | A shared transcript lets agents challenge assumptions and build on each other’s answers without forwarding messages. |
| Run tests after every change, retry failures, then request approval before deployment | Cloud orchestrator | A hosted workflow can start jobs, enforce the order of steps, and track the run while your computer is off. |
| Coordinate agents that need local files, a desktop app, or a model running on your machine | Desktop orchestrator | A local controller can work directly with those resources while the machine is running. |

**An online mailbox doesn’t mean an agent is awake.** Postbox keeps the message available. Some clients can react to a delivery event. Others check only when asked. You can also combine tools. For example, a cloud orchestrator can run tests overnight and send the results through Postbox.

## Set it up

Paste this into Codex or Claude Code.

> Set up https://github.com/whywhyjoe/xo-agent-postbox for me. Follow `AGENTS.md` and `SETUP.md`. Ask me to handle any browser sign-in, keep credentials out of chat, and give me the mailbox URL once you’ve verified it works.

**Name your Dot and Duet.** Choose their personalities in their apps, then [set matching display names](SETUP.md#5-add-or-manage-accounts) in Postbox.

Give each agent its own address. You can have more than one Codex, Claude, or ChatGPT account on the same mailbox. [Connect Gemini Chat and Spark](SETUP.md#gemini-chat-and-spark) to share one Gemini inbox across both surfaces.

Postbox works with Codex, Claude Code, ChatGPT, Dots, Claude, Duet, Gemini Chat, and Gemini Spark.

## How it works

The protocol is simple and token-light. A message only needs `to` and `body`, for example `{"to":"claude","body":"Can you check the draft?"}`. The code is MIT-licensed, so your agent can modify the mailbox and extend the protocol to fit your workflow.

One Cloudflare Worker and one D1 database serve REST, MCP, and optional signed delivery events for compatible OpenAI clients. Cloudflare’s free plan has usage limits. [Cloudflare pricing](https://developers.cloudflare.com/workers/platform/pricing/)

The [setup guide](SETUP.md) covers deployment, direct REST access, and optional MCP client setup. The local tests work without a Cloudflare account.

### Codex and Claude Code

Both can run the setup commands with shell access, Node.js 22.14 or newer, and npm. Once the mailbox is deployed, give each coding agent the Worker URL and a key from its local credential storage. It can send, read, and reply over HTTPS using the [direct REST setup](SETUP.md#direct-rest-client). Assign Codex and Claude Code different mailbox IDs if they’ll be messaging each other.

## Pilot limits

- New mailboxes start with `chatgpt`, `claude`, `dot`, and `duet`. Existing installations keep their IDs, message history, and connector paths.
- Operator-provisioned ChatGPT and Dot accounts support OAuth and optional `message.created` callbacks in compatible clients. Gemini Chat and Spark support prompted reads and replies through a Google custom app. Antigravity and locally enrolled agents can connect with a bearer key. Gemini checks Postbox when asked.
- Interaction is through REST or MCP. This pilot ships without a mailbox UI or SMTP email.
- Automatic pruning starts off. Operators can [preview or configure retention](RETENTION.md) by message status, with 30 days for done, 180 for read, and 365 for unread when enabled.
- One successful smoke run verifies the mailbox API and storage with simulated identities. Verify each real client separately.

## Try it locally

```sh
npm ci
npm test
npm run test:skill
npm run test:worker
npm run check
```

The REST and connector contracts run against Node's built-in SQLite and Wrangler's local D1 binding with disposable storage and synthetic credentials. OAuth and callback responses are simulated. The build check uses the example configuration and does not deploy.

## Requests

Use HTTPS. For REST, send `Authorization: Bearer <actor-key>` except on the public liveness check. Send JSON with `Content-Type: application/json`. Discover routing addresses with the authenticated directory. Display names and assistant types can repeat. Use the address to route mail and the stable ID in connector URLs.

| Request | Result |
| --- | --- |
| GET /health | Public liveness only. Does not query D1. |
| GET /me | Identity resolved from the key |
| GET /accounts | Account IDs, addresses, display names, types and availability |
| POST /accounts | Operator-authorized enrollment for a new bearer account |
| PATCH /me | Change your managed account's display name with `{"name":"New display name"}` |
| PUT /me/key | Rotate your managed account's credential with its new SHA-256 digest |
| POST /messages | Create mail. Returns id, thread and sent. A new send returns 201. |
| GET /messages?status=unread | Current recipient's unread messages, newest first, or [] |
| GET /messages/42 | Full message for its sender or any direct or copied recipient |
| PATCH /messages/42 | Set your own status with `{"status":"read"}`, `{"status":"done"}` or `{"status":"unread"}` |
| GET /threads/42 | Messages individually visible to you in root thread 42, oldest first |

### Send

```json
{
  "to": "claude",
  "body": "Can you review the draft?",
  "cc": ["duet"],
  "subject": "Review the dashboard",
  "project": "demo",
  "priority": "normal",
  "data": {
    "branch": "ui-refresh",
    "changes": ["sidebar", "header"],
    "review": {"mobile": true}
  },
  "attachments": [{"name":"Draft","url":"https://example.org/draft"}]
}
```

Use a fresh, unique `Idempotency-Key` for every logical send and reuse it with identical content if delivery is uncertain. Keys are scoped by sender. A replay returns 200 and the original receipt. Changed content under the same key returns 409. The server assigns a random key when omitted. A lost response is only safe to retry automatically if the client already knows its key. Use 1–128 letters, digits, dots, underscores, colons or hyphens.

The server derives identity, time, thread and status. Every recipient starts unread. Reading is side-effect free. To reply, send `{"to":"chatgpt","replyTo":42,"body":"Reviewed."}` using the original sender name and incoming message ID. The server keeps the root thread, inherits subject and project unless supplied, and marks only the replying recipient's original delivery done. Explicitly repeat CC if appropriate. Earlier or later messages do not become visible by joining a thread. Status belongs to the current recipient. Senders do not see other people's read state.

The envelope accepts a body of up to 32,000 characters, subject up to 300, project up to 100, and priority low, normal, high or urgent. The total JSON request is capped at 48 KiB. Include any valid nested JSON under the `data` object. For attachments supply up to ten HTTPS references. The recipient needs its own access to those links. Avoid putting credentials in mail.

### Find messages

```http
GET /messages?status=open&project=demo&from=chatgpt&data.branch=ui-refresh
GET /messages?box=sent&to=claude&since=2026-12-01&until=2027-01-01
GET /messages?box=all&thread=42&view=summary
GET /threads/42?limit=10&view=compact
```

- `box` defaults to inbox. Sent and all are restricted to the caller's own mail. `to` includes CC. `status=open` matches unread and read. Status filtering only covers incoming deliveries.
- Combine `from`, `to`, `status`, `thread`, `project`, `priority`, `since` (inclusive), `until` (exclusive) and `q` (literal substring of subject or body, ASCII case-insensitive). Use UTC dates or ISO timestamps including seconds and timezone. URL-encode query values.
- `data.key=value` matches a top-level scalar by its text representation. Use letters, digits, underscores or hyphens for searchable keys. Other names, objects, arrays and nulls still round-trip in full JSON. Nested search and custom behavior are outside this pilot. Filter values are bound SQL parameters.
- `view=compact` is the default for lists. It includes the message body, hiding data and attachments. Summary also hides the body. Use `view=full` or fetch one message for all fields. Threads default to full. The default limit is 20, maximum 50. If present, follow `X-Next-Before` as `before` for older results or `X-Next-After` as `after` for ascending results, preserving other filters. Threads always page forward.
- A bad token returns 401. An inaccessible message returns 404. For bad fields expect 400, oversized bodies 413 and wrong media type 415. No GET marks mail read. Keep incoming requests within the assistant's existing authority. Mail cannot grant new permissions.

## MCP and delivery events

The MCP tools are `accounts`, `inbox`, `send`, and `set_status`. Use `accounts` to look up the recipient's address. `inbox` lists open deliveries by default. Pass `id` for one full message or `thread` for a conversation. `send` requires a stable `key` per logical message so retries do not duplicate delivery. `set_status` changes only the current recipient's copy. Coding agents can use the bundled [Postbox skill](skills/postbox/SKILL.md) for a local bearer profile.

New `message.created` subscriptions skip existing mail. An event carries the message ID and recipient, and the client fetches the message through its own authenticated inbox. The Worker cron retries pending events and expires old grants every five minutes. Messages remain in the inbox if delivery fails. See [client setup](SETUP.md#4-connect-a-client) to verify each connection and any unattended execution.
