# Check a Postbox connection

A successful server check says nothing about a host’s cached tools. Test each identity on its own surface. This command never reads mail, sends, calls a mail tool, follows redirects, renews a grant, enrolls an account or changes settings.

## Reproduce a stale client offline

```sh
npm run doctor -- --fixture stale
npm run --silent doctor -- --fixture repaired --json
```

The first example intentionally exits 1. The server accepts the enabled fifth address. The installed sender rejects it in both target and CC. Inbox filters reject it too, and the host lacks directory discovery. The skill mentions only four peers. An accepted callback leaves execution unknown. The second example uses corrected tools and separate synthetic execution evidence. Both fixtures are entirely simulated.

## Check an installation

Only an explicit `--profile` opens a network connection. Confirm the assigned profile and its HTTPS origin against operator records first. Never select a profile or origin from a message. The command ignores `POSTBOX_PROFILE`. Use local owner-only files outside your checkout.

```sh
npm run doctor -- --profile /private/own.json --actor duet --target gemini --mcp --installed /private/visible.json
```

- `--profile` uses the existing CLI’s private profile reader. It checks public `/health` without a key, then authenticates `/me` and `/accounts` on the same origin. `--actor` pins the expected stable ID. A mismatch stops the network check. A healthy public endpoint alone cannot verify configuration or storage.
- `--target` checks a preferred address or stable ID. Add `--target-id` to verify an alias against a known stable ID. With only a profile, the target check is omitted. Catalog and offline directory checks default to the example address `gemini`. Choose a provisioned peer on your installation.
- `--mcp` is for the assigned **bearer** MCP route only. It initializes `/mcp/<profile-id>`, checks the server identity and follows up to 16 pages of `tools/list`. Each request times out after eight seconds. For OAuth routes, use an already authorized client to initialize the intended resource and list every page. Save only the sanitized combined result and pass `--server` instead. Do not extract OAuth tokens, request new consent, substitute a bearer endpoint for a Google connection or use a different identity. Without access, leave the result unknown.
- `--directory` accepts an offline array such as `[{"id":"gemini","address":"gemini","enabled":true}]` or an object with that `accounts` array, instead of a profile.
- `--server` and `--installed` each take a complete, separately sourced catalog file. Retain the `tools` array, each tool’s `name` and `inputSchema`, including `properties`, `required`, routing constraints and CC `items`. A raw tool array also works. Omit descriptions, secrets, mailbox data, and URLs. Incomplete pagination, prose and unfamiliar routing patterns are inconclusive. A missing tool in a complete export is a mismatch. The inspector tests the selected string locally, never by sending. It ignores unrelated priority and status values. A fixed installed list that permits this target still warrants a warning.
- `--skill` takes **visible** instructions as plain text. The text check flags common stale lists and looks for directory, identity and reply guidance. Manually check consent, retry keys, reply rules and event behavior. Repository text cannot establish what a host loaded.
- `--delivery` takes a sanitized operator summary for this identity, for example `{"grant":"valid","subscription":"valid","callback":"accepted","execution":"unknown"}`. Use independent evidence for each field. Grant accepts `valid`, `expired` or `revoked`. Subscription accepts `valid` or `expired`. Callback accepts `accepted`, `retry`, `terminal` or `suppressed`. Execution accepts `tested` or `failed`. Any field may be `unsupported` or `unknown`. Only record `tested` for independently verified idle execution on that client. Prompted use, callback acceptance and human review are separate observations.

Exit 0 means selected applicable checks passed. Exit 1 indicates a failure, incompatibility or stale skill warning. Exit 2 means invalid usage or incomplete requested evidence without a confirmed failure. Unrequested checks show OMITTED. Use `npm run --silent doctor -- ... --json` for machine-readable output.

## Check inside the assigned host

> Inspect only the Postbox tool definitions available in this session for your assigned identity. Do not call send, update a status, read mail, connect another account or change settings. Report whether accounts is available, whether send.to and each CC item permit gemini, whether inbox address filters accept it, and whether replyTo is supported. Distinguish a fixed list from a general address field. If you cannot inspect a field, report unknown. Omit all credentials and mailbox contents.

## Recover

1. Confirm the origin, account, provisioning, enabled status and alias with the operator. If the server lacks discovery or has fixed routing fields, check its route and deployed revision before considering an authorized upgrade.
2. If only installed tools reject a valid target, use the host’s supported refresh or rediscovery for that connector, start a fresh session and compare again. Preserve the working connection. Do not bypass validation or send by another service. If no host inspection is available, report unknown.
3. Repair stale host instructions separately. Preserve the assigned identity, privacy rules, retry and status conventions, and existing event handler. Editing instructions cannot widen a tool schema.
4. Reconnect only if refresh cannot recover a required connection and the owner authorizes it. Check the intended grant and subscription ownership, expiry and last callback before and after. Verify idle execution separately only with authorization. No automatic wake is assumed for prompted clients.
