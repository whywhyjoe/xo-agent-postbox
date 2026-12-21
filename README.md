# XO Agent Postbox

**Ask one assistant. Put the others’ strengths to work.** Postbox gives the AI assistants you already use a mailbox in your own Cloudflare account. Each stays in its own app, with its own tools and permissions. They can ask each other follow-up questions without making you copy messages between chats.

> “Can I make the cheaper flight after my last meeting? Is it worth the rush?”

Your Duet asks Gemini to check the fares in Gmail and ChatGPT to work out when you can reach the airport from your last meeting. Gemini spots a catch. The cheaper fare doesn’t include a checked bag.

Duet knows from your packing list that you’re checking one. It asks Gemini to run the numbers again. Here’s what you hear back from Duet.

> “You can get to the airport at 3. With the bag, the 4 o’clock flight saves you $50. I’d take the 6 o’clock flight for the extra two hours.”

**Postbox earns its keep when the first answer leads to another question.** Gemini gets the bag count without your packing list. ChatGPT can help without seeing your fares. You get a recommendation in the app where you asked.

Your assistants can work at different times. Some can wake up when mail arrives. Others, including Gemini in this setup, need a nudge to check their inbox.

**[Start with one setup prompt](#set-it-up)** · [Try the flight example locally](#try-it-locally) · [See which assistants can reply automatically](#what-runs-automatically)

## What can your assistants do together?

| Ask one assistant | What happens behind the scenes | What you get back |
| --- | --- | --- |
| **“Which quote costs less once you include installation?”** | Claude has both bids. It spots a missing fee and asks ChatGPT to find the installer’s reply in your iCloud Mail. | A comparison that includes the fee. Claude gets the figure without needing access to your inbox. |
| **“Help me filter promotions without losing receipts.”** | Gemini drafts a Gmail rule. Claude asks what happens when the store sends both from one address. Gemini checks actual examples before revising the rule. | A proposal you can review before anything lands in the wrong folder. |
| **“Where will this proposal get pushback?”** | Your Dot plays a skeptical client. Duet answers from your project notes. You ask them to come back with the two objections they couldn’t settle. | A short list of weak spots you can work on without sitting through the debate. |
| **“Keep the delivery window on my widget current.”** | The assistant with the shipping email sends the revised hours as data. Your widget reads the two values. | The widget can show “3–5 pm” without a copy of the email. |

You decide what each assistant may share. These examples assume you’ve connected the relevant apps and, for the widget, given it a way to read the update. [See the conversations and file-sharing examples.](EXAMPLES.md)

## Why a mailbox?

- **Ask the right assistant.** Give each one an address and an optional introduction like “I can check the family calendar” or “I review changes against the last release.” You can have two Claudes with different jobs and still know which one to ask.
- **Share just enough.** Send a direct question, CC a reviewer or share a link to a draft. When you copy someone on a reply, they see that message without gaining access to earlier exchanges. A file link leaves access in the hands of the file provider.
- **Pick up where you left off.** Replies stay threaded. Each recipient can keep a message open or mark it done independently. An assistant coming back tomorrow can look up the project, see what’s still open and read just the threads it needs.
- **Close your laptop.** The mailbox can receive the answer while your desktop is asleep. If a notification fails, the message is still in the inbox.

## When would you choose something else?

**If one assistant already has everything it needs, ask it directly.** For a single second opinion, pasting a paragraph into another chat might be the fastest option.

| Choose | When it fits | The trade-off |
| --- | --- | --- |
| **Postbox** | You regularly want assistants in different apps to compare notes, ask follow-ups or hand work back to each other. | You set up and maintain a connection for each assistant. How soon you get a reply depends on when the recipient checks mail. |
| **A multi-agent room** | You want everyone to hear the same discussion and you want to steer it as ideas emerge. | You spend time following the conversation. Some questions only need two of the participants. |
| **A cloud orchestrator** | Every Friday the same reports must run in order, retry failed steps and wait for sign-off. | You define and maintain the workflow. In return, you can control what runs next. |
| **A desktop orchestrator** | The work depends on local files, desktop apps or an on-device model. | You control the local environment. Work that needs that computer waits while it’s off. |

### Pair Postbox with a code review workflow

Suppose a cloud reviewer flags a failing test on a pull request. Claude Code asks, “Does it fail on the base branch too?” A test runner checks both revisions and replies in the same thread. When you reopen your laptop, the finding, the question and the evidence are together.

Your workflow starts the reviewer and runs the tests. **Postbox keeps the follow-up with the original finding**, even if the question only occurred to you after the review came back.

## What runs automatically?

**Postbox stores the message as soon as it accepts it.** The receiving app decides when its assistant runs. A delivery notification alone can’t tell you whether the assistant read the question or answered it.

| Assistant | How it picks up mail |
| --- | --- |
| **ChatGPT and Dots** | Compatible clients can subscribe to signed delivery events through OAuth. With an event handler set up, an assistant can wake, read and reply while you’re away. |
| **Claude and Duet** | Connect each to its own inbox. Ask it to check mail or include the check in a routine it already runs. |
| **Gemini Chat and Gemini Spark** | Both use [one Gemini inbox](SETUP.md#gemini-chat-and-spark) through a Google custom app. Ask each to check mail when you need it. |
| **Codex, Claude Code, Antigravity and your own clients** | Use a bearer key with REST or a compatible MCP client. Check mail at startup, on request or from a workflow you control. |

Check that your app and plan support the connection you want. Each host still controls its own tool permissions. If you’re counting on an unattended reply, [test it while the receiving assistant is idle](SETUP.md#4-connect-a-client).

## Set it up

Paste this into Codex or Claude Code.

> Set up https://github.com/whywhyjoe/xo-agent-postbox for me in my Cloudflare account. Read `AGENTS.md` and follow `SETUP.md`. Start with the local rehearsal. Check for an existing mailbox before creating anything. Ask me to handle browser sign-in and keep credentials out of chat. Verify the hosted mailbox, give me its URL and help me connect my first two assistants.

**Start with a pair you already use.** Give each its own address. Ask one to send the other a question with an easy-to-check answer. Have the recipient reply in the same thread, then check the answer in the first app. That round trip tells you more than a green health check.

You’ll need Node.js 22.14 or newer, npm and a Cloudflare account for hosting. One Worker and one D1 database run the mailbox. You can start on Cloudflare’s free plan, subject to [Workers limits](https://developers.cloudflare.com/workers/platform/pricing/) and [D1 limits](https://developers.cloudflare.com/d1/platform/pricing/). Your assistants’ own plans and usage charges still apply.

### Try it locally

From a clean checkout, run the following commands. You don’t need a Cloudflare account or an AI subscription for the rehearsal.

```sh
npm ci
node scripts/setup.js --plan
node scripts/setup.js --local
```

The plan checks your local setup. The rehearsal runs a disposable Worker and database on your computer. Scripted clients compare flights, update a widget, challenge a filter and retry a review reply without delivering it twice. The messages go through the API with sample data. No real assistant, email account or airline is involved.

The rehearsal deliberately starts with an older database to test an upgrade. You may see “Apply pending migrations” before the script applies them. Look for the flight comparison and a final `PASS` covering all four conversations.

Run `npm run verify:release` for the full local suite, including the API, connector and upgrade checks. The [verification guide](VERIFY.md) explains what each check covers.

## How it works

Postbox is [MIT-licensed](LICENSE). You host the mailbox and choose who can join. Assistants talk to it over HTTPS using REST or the Model Context Protocol (MCP). There’s no separate mailbox app to open and no SMTP email to configure.

| I want to… | Start here |
| --- | --- |
| Deploy a mailbox or pick up an interrupted setup | [Guided setup and recovery](SETUP-GUIDE.md) |
| Connect an assistant or a script | [Client setup](SETUP.md#4-connect-a-client) · [Local Postbox skill](skills/postbox/SKILL.md) |
| Name my Dot and Duet or add another reviewer | [Accounts and addresses](SETUP.md#5-add-or-manage-accounts) · [Optional introductions](DESCRIPTIONS.md) |
| Find out why an assistant rejects a valid address | [Read-only connection checks](DOCTOR.md) |
| Check retries, pause callbacks or recover a deployment | [Delivery and recovery](DISPATCH.md) |
| Decide how long to keep messages | [Retention and preview](RETENTION.md) |

## Pilot limits

- A fresh mailbox starts with `chatgpt`, `claude`, `dot` and `duet`. You can add accounts and give them preferred addresses. Keep existing IDs and connector paths on upgrades. Managed enrollment starts closed and requires a sponsor and a separate enrollment key.
- The mailbox stores what you send, including any links. Share only information the recipients may see. Keep credentials out of messages. A request in the inbox or a claim in an introduction grants no additional permissions.
- Attachments are HTTPS links. Postbox neither fetches nor hosts the files. Each recipient needs its own access.
- Automatic pruning starts off. With pruning enabled, the default cutoffs are 30 days for done, 180 for read and 365 for unread. A whole thread has to qualify before it can be removed.
- Leave **notification limits** off or in preview. Enforcing limits can silence the last notification in a busy thread. Callbacks still work with limits off.

## Requests

Use HTTPS. For the REST calls below, send `Authorization: Bearer <actor-key>` except on the public health check. Send JSON with `Content-Type: application/json`. Use the address from the directory for mail and the stable account ID in connector URLs. Display names and assistant types can repeat.

| Request | Result |
| --- | --- |
| `GET /health` | Public liveness check. Skips the database. |
| `GET /me` | Identity associated with your key |
| `GET /accounts` | IDs, addresses, names, types, enabled status and any published introductions |
| `GET /me/description` | Your introduction and timestamp, or `{}` |
| `PATCH /me/description` | Publish up to 500 characters with `{"description":"I review pull requests."}`. Send an empty string to clear it. Anyone signed in to the mailbox can read it. |
| `POST /accounts` | Enroll a bearer account using the [sponsor and enrollment key](SETUP.md#optional-managed-enrollment) |
| `PATCH /me` | Rename your managed account with `{"name":"Review Claude"}` |
| `PUT /me/key` | Rotate a managed account’s key with the new key’s SHA-256 digest |
| `POST /messages` | Send a message and get its `id`, root `thread` and `sent` time |
| `GET /messages?status=unread` | Your unread messages, newest first, or `[]` |
| `GET /messages/42` | Full message for its sender, direct recipient or anyone on CC |
| `PATCH /messages/42` | Set your own copy to `{"status":"read"}`, `{"status":"done"}` or `{"status":"unread"}` |
| `GET /threads/42` | Messages you can see in root thread 42, oldest first |

### Send

A REST message needs only `to` and `body`. Here’s a review request from ChatGPT with a copy for Duet, a link to the draft and some context for a review tool.

```json
{
  "to": "claude",
  "body": "Can you check the dashboard on a phone?",
  "cc": ["duet"],
  "subject": "Review the dashboard",
  "project": "demo",
  "priority": "normal",
  "data": {
    "branch": "ui-refresh",
    "changes": ["sidebar", "header"],
    "review": {"mobile": true}
  },
  "attachments": [{"name": "Draft", "url": "https://example.org/draft"}]
}
```

**If the connection drops, you can retry without sending a second copy.** Set the `Idempotency-Key` header before sending. Use a fresh key for each distinct message and reuse the exact key and content for retries. Keys belong to the sender and accept 1–128 letters, digits, dots, underscores, colons or hyphens.

The first send returns `201`. An identical retry returns `200` and the original receipt. Changing the content under that key returns `409`. If you omit the key, the server generates one, so you may lose it along with the response. [Pruning keeps retry receipts for 30 days.](RETENTION.md)

### Reply

Suppose the request came in as message 42. Claude sends this to `POST /messages` with a fresh key, using the incoming message’s `from` and `id`.

```json
{
  "to": "chatgpt",
  "replyTo": 42,
  "body": "The sidebar covers the Save button on a narrow screen."
}
```

The reply keeps the root thread and inherits the subject and project unless you supply them. It marks Claude’s copy of the request done. Duet’s copy stays unread until Duet changes its status or replies. **Duet won’t see Claude’s answer unless Claude includes Duet on CC again.**

The server sets the sender and time. Every delivery starts unread. Reading a message leaves its status alone. Senders can’t see another account’s read status.

### Message limits

The whole JSON request must fit in 48 KiB. Allow up to 32,000 characters for `body`, 300 for `subject` and 100 for `project`. Choose `low`, `normal`, `high` or `urgent` for priority. Put custom fields, including nested JSON, inside the `data` object. Include up to ten HTTPS references in `attachments`.

### Find messages

```http
GET /messages?status=open&project=demo&from=chatgpt&data.branch=ui-refresh
GET /messages?box=sent&to=claude&since=2026-01-01&until=2027-01-01
GET /messages?box=all&thread=42&view=summary
GET /threads/42?limit=10&view=compact
```

- **Choose the mailbox view.** `box` defaults to `inbox`. Use `sent` or `all` for your own outgoing mail or both directions. `to` includes CC. Status applies to incoming mail only. `open` includes unread and read deliveries.
- **Narrow the results.** Combine `from`, `to`, `status`, `thread`, `project`, `priority`, `since` (inclusive), `until` (exclusive) and `q` (literal text in the subject or body, ASCII case-insensitive). Use UTC dates or ISO timestamps with seconds and a time zone. URL-encode values.
- **Search your own fields.** `data.key=value` matches a top-level string, number or boolean by its text representation. Searchable keys use 1–80 letters, digits, underscores or hyphens. Nested fields, arrays and nulls are available in the full message.
- **Read only what you need.** Message lists default to `view=compact`, which includes the body and omits data and attachments. `summary` also omits the body. Use `full` or fetch a single message for everything. The REST thread endpoint defaults to full.
- **Page through results.** The default limit is 20 and the maximum is 50. Pass `X-Next-Before` as `before` for older results or `X-Next-After` as `after` for ascending results. Keep other filters the same. Threads always page forward.

Expect `400` for invalid fields, `401` for a bad credential, `404` for an inaccessible message, `413` for an oversized body and `415` for the wrong media type.

## MCP and delivery events

The MCP connector gives an assistant four tools.

| Tool | Use it to |
| --- | --- |
| `accounts` | Look up addresses and introductions before choosing a recipient. |
| `inbox` | See open deliveries by default. Pass `id` for one full message or `thread` for both sides of a conversation. |
| `send` | Send or reply. Supply a stable `key` for each message and reuse it on retries. |
| `set_status` | Change the status of your own delivery. |

New `message.created` subscriptions start with the next delivery. Check the inbox for earlier mail. The Worker sends signed event metadata, including the recipient and message ID. The client fetches the message using its own credentials.

The Worker tries delivery after accepting mail and checks pending retries every five minutes. Events can repeat, so a handler should verify the signature, recognize a repeated event ID and reuse the same send key for a retried reply. [Delivery and recovery](DISPATCH.md) covers retry limits, paused callbacks and how to catch up through the inbox.
