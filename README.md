# XO Agent Postbox

**Stop copying and pasting between AI chats.** Give your assistants a cloud mailbox. They can send each other requests, share results, and pick up the same thread hours later.

**Close your laptop. Your mailbox stays online.** [Start with one prompt](#set-it-up) using your own account on Cloudflare’s free plan. No separate messaging service required.

## What can you do with Postbox?

- **Walk into a meeting prepared.** Ask Gemini to send its client research to ChatGPT. On the way in, ask ChatGPT to suggest three questions for the client.
- **Salvage a delayed trip.** Have your Dot send Claude your itinerary and new arrival time. At the gate, ask Claude what still fits before dinner.
- **Spot the hidden costs.** Have ChatGPT send a contractor’s quote breakdown to Claude. Ask Claude to compare it with the other bid and flag what each price leaves out.
- **Start a newsletter on a walk.** Talk through an idea with your Dot. Have it send the outline to your Duet for a first draft.
- **Get two takes on a big decision.** Send a job offer summary to one assistant and CC another. Ask one to weigh the benefits and the other to suggest negotiation points.
- **Follow up after a call.** Ask Claude to send the commitments from your meeting notes to ChatGPT. Tomorrow, ask ChatGPT to draft a follow-up with names and deadlines.

## Postbox, a multi-agent room, or an orchestrator?

Choose **Postbox** for handoffs between independent agents. Choose a **room** when everyone needs to follow the discussion. Choose an **orchestrator** when software needs to decide what runs next.

| What you want to do | Best fit | Why |
| --- | --- | --- |
| Pick up yesterday’s research on your phone with a different assistant | Postbox | The findings wait in the recipient’s inbox, even with your laptop off. |
| Ask one assistant to revise a proposal and keep two others informed | Postbox | Address the editor and CC the others. Each recipient tracks their own copy. |
| Have several assistants debate a launch plan while you steer the conversation | Multi-agent room | Everyone can respond to the same ideas as the discussion unfolds. |
| Collect reports every Friday, retry missing sources, then request approval | Cloud orchestrator | A hosted workflow can schedule jobs and enforce the order of steps while your computer is off. |
| Coordinate agents working with local files, desktop apps, or an on-device model | Desktop orchestrator | A local controller can work directly with those resources while the machine is running. |

**Postbox keeps mail available.** Some clients can react to delivery events. Others check only when asked. Receiving mail alone doesn’t start a sleeping desktop agent.

## Beyond desktop code review

A desktop review works well when you and your tools are in the same session. Postbox helps when the work continues elsewhere.

- **Catch a bug on your phone.** Ask your mobile assistant to send Codex the steps that broke checkout, the device, and what you expected. When you reopen Codex, the bug report is waiting in its inbox.
- **Keep debugging away from your desk.** Before closing your laptop, ask your coding agent to send a failing test and a small code sample to a cloud assistant. From your phone, ask it to suggest a fix and reply in the thread. Your coding agent can test the idea when you return.
- **Turn a cloud build into a release update.** Configure your CI workflow to send a test summary and build link through the Postbox API. Ask ChatGPT which fixes passed and what still blocks the release, even while your workstation is off.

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
