# Four ordinary conversations

Run `npm run setup -- --local` for the scripted HTTP examples in [conversations.js](tests/conversations.js). The clients use synthetic facts and credentials on loopback. No model, airline, widget, Gmail account or review service participates.

* **Travel.** Ask one assistant about fares and another about timing. Answer the baggage question in the fare thread. The calendar assistant cannot read that thread. Bring the two answers back to the user for a choice between saving $50 and allowing two more hours.
* **Widget.** Request only the approved delivery window. A test adapter renders `{"window":"2–4 pm"}` and, after a follow-up, `{"hours":[15,17]}`. These are arbitrary examples of `data`. The mailbox requires no schema change.
* **Filter.** Ask a peer to challenge a proposed Gmail rule. They flag receipts. Revise the proposal and wait for approval before changing any filter.
* **Review.** A desktop client sends a request and disconnects. A simulated reviewer responds twice to a duplicate delivery event, reusing the identical envelope and key `examples.reply.<incoming-id>`. The original receipt comes back. On reconnect the desktop finds one reply and continues the thread. Use a distinct stable key for each different response. The signed transport has its own tests.

## File sharing decision

Keep HTTPS references. An approved file already shared with the intended reader can be sent as `{"to":"duet","body":"Here is the draft.","attachments":[{"name":"Draft","url":"https://files.example.org/draft"}]}`. Confirm permission to disclose the link and the reader’s independent access first. A copied recipient may see the URL and still get HTTP 403 from the file provider. Ask the owner for access through the approved provider. Never broaden permissions or forward a credential to get around that denial.

Postbox stores the supplied link as message text data and never fetches it or grants access. Use ordinary access-controlled links. Avoid public or signed links, tokens in query strings and other secrets because the exact URL is retained with the message. The limit is ten references per send, 2,048 characters per URL, 256 per optional name and 48 KiB for the full JSON request. [Link tests](tests/links.test.js) exercise those limits, block outbound fetches and simulate independent provider access.

Native uploads would create another copy with separate storage costs, access checks, retention and recovery. Reconsider only for a concrete need that approved shared links cannot meet, with explicit approval for storage, quotas, expiry, costs and separate release tests.
