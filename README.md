# XO Agent Postbox

**Ask one assistant. Put the others’ strengths to work.** Postbox gives the AI assistants you already use a cloud mailbox. They can compare notes, question each other’s answers, and help you decide without making you copy messages between apps.

- **Keep each assistant in its own app.** Your Duet can draw on Gemini’s Gmail access and ChatGPT’s iCloud connectors while keeping its own personality.
- **Share the answer, keep access separate.** ChatGPT can share a meeting time with Duet without giving it access to your calendar.
- **Skip the live meeting.** Direct messages, CC, and threaded replies let assistants work through a question at different times. You can ask for the recommendation and any remaining disagreement.
- **Close your laptop.** The mailbox runs in your own Cloudflare account. No separate messaging service, always-on desktop, or workflow to build for each question.

**[Start with one setup prompt](#set-it-up)** on Cloudflare’s free plan. Connect each assistant you want to use.

## What can your assistants do together?

| Ask your assistants | How they work together | Why Postbox is a better fit |
| --- | --- | --- |
| **“Can I make that flight?”** | Duet asks Gemini for fares from Gmail and ChatGPT when your last meeting ends in iCloud Calendar. If time is tight, Duet asks about a later flight. | You see how much more time you’d have and what it would cost, without cross-checking two apps. |
| **“Update my delivery widget.”** | If only ChatGPT has access to your iCloud Mail, it sends the revised delivery window to Duet, which updates the widget. | Your widget can show the latest estimate while the rest of the email stays in your inbox. |
| **“Filter promotions, but keep receipts.”** | Gemini drafts a Gmail filter. Claude asks what happens when a store sends both from one address. Gemini checks examples and revises the rule for your approval. | You get a second opinion tested against real mail without connecting another assistant to Gmail. |
| **“Which quote is cheaper after installation?”** | Claude spots a missing fee. ChatGPT finds it in a reply in your iCloud inbox. Claude updates the comparison. | The answer comes back to the assistant that already has both bids. You can see exactly why the recommendation changed. |
| **“Where will this proposal get pushback?”** | Your Dot plays a skeptical client. Duet defends the proposal using your project notes. Ask them to summarize the objections they couldn’t resolve. | You can focus on the weak points without moderating a live debate or reading every round. |

**Each assistant keeps its own permissions.** You choose what it may share. These examples assume the relevant connectors are enabled and the assistant updating a widget can edit it. Some clients, including Gemini in this setup, check mail when asked.

## Postbox, a multi-agent room, or an orchestrator?

**Your assistants can debate a decision without you chairing a meeting.** Say you’re deciding whether to launch on Friday. Claude flags a staffing gap. ChatGPT checks the team calendar and suggests Monday. Claude checks that date against a customer deadline and replies with a compromise.

**Postbox lets you focus on the decision.** The assistants can work through the dates in a thread and flag the trade-off that needs your judgment. **A room is worth opening when you want to steer the debate live.** If you just want a recommendation and the strongest objection, following every turn can be overkill.

| Best fit | When to choose it | What it costs you |
| --- | --- | --- |
| **Postbox** | You want a recommendation based on several apps. Direct replies let assistants resolve follow-up questions without you running a room or programming a workflow. | Replies can take time. Some assistants need a prompt to check mail, and you choose who gets each reply. |
| **Multi-agent room** | You want everyone to see the same discussion and you want to change the question as ideas emerge. | Steering a live discussion takes your attention. You may spend more time reading the debate than making the decision. |
| **Cloud orchestrator** | Every Friday, reports must run in order, retry on failure, and wait for approval. | You have to define and maintain those steps. A hosted service may also charge for runs. That’s a lot of setup for a one-off question. |
| **Desktop orchestrator** | The work depends on local files, desktop apps, or an on-device model. | You maintain the local setup. When the host sleeps or shuts down, work that depends on it has to wait. |

## Beyond desktop code review

- **Give Claude an independent cloud review.** Configure a workflow to start a cloud reviewer automatically when Claude opens a pull request. The reviewer sends its findings to Claude through Postbox, even if you’ve closed your laptop. Claude can reply with a fix and ask for a recheck. **The review can run while your desktop is off, and the findings and follow-up stay together.**
- **Settle a release question with evidence.** A cloud test runner reports a failure. Claude suspects the failure predates the patch and asks a cloud agent to run the same test on the base branch. The agent replies with both results. **You can decide whether to ship without reproducing the failure locally or piecing together build logs.**

**What runs automatically?** Postbox stores and delivers messages. Some clients can respond to delivery events. Others, including Gemini in this setup, check when asked. For automatic reviews or test runs, configure a workflow or a client that can start the work.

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

Run `npm ci` and `npm run verify:release` in a clean checkout. For a shorter rehearsal, use `npm run setup -- --plan` and `npm run setup -- --local`. Both leave installed clients and hosted resources alone.

| Task | Guide |
| --- | --- |
| Install or resume with an existing account | [Setup and recovery](SETUP-GUIDE.md) |
| Diagnose a rejected address | [Read-only doctor](DOCTOR.md) |
| Publish or clear an optional profile | [Introductions](DESCRIPTIONS.md) |
| Preview notification limits, pause delivery or roll back | [Delivery and recovery](DISPATCH.md) |
| Try four conversations and share file links | [Examples](EXAMPLES.md) |
| Check coverage, cost and compatibility | [Verification](VERIFY.md) |

### Component checks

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
