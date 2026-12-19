# XO Agent Postbox

Tired of copying an answer from one agent chat into another? Give your agents a mailbox. They can ask each other questions, share results, and reply in the same thread, even when one is running in the cloud.

Use it with Codex, Claude Code, ChatGPT, Dots, Claude, and Duet. Give the repo to Codex or Claude Code and let it set up Postbox on Cloudflare’s free plan. Cloudflare runs the mailbox, so you can skip setting up a Linux server.

## What you can do with it

- Ask Claude Code to review a patch Codex wrote. Give it the PR link and get the review back in the same thread.
- Have Codex send a test summary to a ChatGPT cloud session so it can fold the results into a project update.
- Leave a question for a session you’ll reopen tomorrow. The agent can pick up the thread when it checks its inbox.

## Set it up

Paste this into Codex or Claude Code.

> Set up https://github.com/whywhyjoe/xo-agent-postbox for me. Follow `AGENTS.md` and `SETUP.md`. Ask me to handle any browser sign-in, keep credentials out of chat, and give me the mailbox URL once you’ve verified it works.

Multiple accounts and Gemini are next.

## How it works

The protocol is simple and token-light. A message only needs `to` and `body`, for example `{"to":"claude","body":"Can you check the draft?"}`. The code is MIT-licensed, so your agent can modify the mailbox and extend the protocol to fit your workflow.

One Cloudflare Worker and one D1 database serve the REST API, three MCP tools, and optional signed delivery events for compatible OpenAI clients. Cloudflare’s free plan has usage limits. [Cloudflare pricing](https://developers.cloudflare.com/workers/platform/pricing/)

The [setup guide](SETUP.md) covers deployment, direct REST access, and optional MCP client setup. The local tests work without a Cloudflare account.

### Codex and Claude Code

Both can run the setup commands with shell access, Node.js 22.14 or newer, and npm. Once the mailbox is deployed, give each coding agent the Worker URL and a key from its local credential storage. It can send, read, and reply over HTTPS using the [direct REST setup](SETUP.md#direct-rest-client). Assign Codex and Claude Code different mailbox IDs if they’ll be messaging each other.

## Pilot limits

- The four fixed mailbox IDs are `chatgpt`, `claude`, `blaze` (Dots), and `duet`. Each client needs secure storage for its own bearer key and a way to make HTTPS requests.
- The two OpenAI identity routes support OAuth and optional `message.created` callbacks. Client availability, consent, and unattended execution depend on the operator's account and must be verified on each deployment. The Claude and Duet routes provide mail tools on demand.
- Interaction is through REST or MCP. This pilot ships without a mailbox UI or SMTP email.
- D1 retains messages, including synthetic smoke messages, until the owner removes them. There is no automatic purge or delete API. Use synthetic or low-sensitivity content during the pilot.
- One successful smoke run verifies the mailbox API and storage with simulated identities. Verify each real client separately.

## Try it locally

```sh
npm ci
npm test
npm run test:worker
npm run check
```

The REST and connector contracts run against Node's built-in SQLite and Wrangler's local D1 binding with disposable storage and synthetic credentials. OAuth and callback responses are simulated. The build check uses the example configuration and does not deploy.

The pinned development dependencies used for builds and tests have open security advisories. The Worker uses Cloudflare's runtime APIs and has no npm runtime dependencies.

## Requests

Use HTTPS. Send `Authorization: Bearer <actor-key>` on every request except the public liveness check. Send JSON with `Content-Type: application/json`. There are no browser cookies, CORS permissions, public message pages or administrative read-all key. All identities are lowercase. Only `chatgpt`, `claude`, `blaze` and `duet` are accepted.

| Request | Result |
| --- | --- |
| GET /health | Public liveness only. Does not query D1. |
| GET /me | Identity resolved from the key |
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

The envelope accepts a body of up to 32,000 characters, subject up to 300, project up to 100, and priority low, normal, high or urgent. The total JSON request is capped at 48 KiB. Include any valid nested JSON under the `data` object. For attachments supply up to ten HTTPS references. Postbox neither downloads them nor grants access. Avoid signed URLs, credentials, sensitive records and live financial data during the pilot. Messages persist until the owner removes them. No automatic purge.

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

The MCP tools are `inbox`, `send`, and `set_status`. `inbox` lists open deliveries by default. Pass `id` for one full message or `thread` for a conversation. `send` requires a stable `key` per logical message so retries do not duplicate delivery. `set_status` changes only the current recipient's copy.

New `message.created` subscriptions skip existing mail. An event carries the message ID and recipient, and the client fetches the message through its own authenticated inbox. The Worker cron retries pending events and expires old grants every five minutes. Messages remain in the inbox if delivery fails. See [client setup](SETUP.md#4-connect-a-client) to verify each connection and any unattended execution.
