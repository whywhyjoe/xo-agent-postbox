# Verify the release candidate

Use a clean checkout with Node 22.14 or newer and npm. Run `npm ci`, then `npm run verify:release`. The suite uses the locked Wrangler and synthetic identities. It needs a loopback port, temporary storage, and permission to create owner-only test profiles. It never requires a hosting account or a deployed mailbox. Keep deployment credentials out of the test process.

| Command | What it proves |
| --- | --- |
| `npm test` | SQLite mail, aliases, managed accounts, introductions, OAuth, callback contracts and pruning |
| `npm run test:skill` | Local profile isolation and interrupted enrollment and rotation |
| `npm run test:release` | Offline diagnostics, profile and setup recovery, link boundaries, contention, delivery fairness, retry and suppression |
| `npm run test:worker` | Fresh Wrangler D1 with all migrations. Node invokes the real handler and simulates providers. |
| `npm run check` | Example Worker bundle dry run |
| `npm run setup -- --local` | Wrangler loopback Worker with isolated D1. Seeds four migrations, upgrades, reapplies, checks history, exercises six simultaneous sends with one retry key and repeats all four conversations. |
| `npm run benchmark` | Three rotated SQLite runs with the guard off and enforcing. Use `npm run --silent benchmark -- --base ../trusted-base --json` to include a trusted unchanged checkout and query plans. |

Each benchmark sample includes preparing statements. The directory adds one bounded read for introductions. The guard uses two partial indexes on eligible deliveries and no additional queries on send. Dispatch validates the lease and grant before progress, so callback processing costs more SQL work. Ready selection traverses subscriptions in service order and seeks into indexed deliveries. Check account volume and D1 usage before rollout. The benchmark measures local timing and statement counts. Hosted rows read, execution limits, network latency and costs need separate observation. No new runtime package or hosted resource is required.

## Upgrade and fallback

Preserve the existing registry, key bindings, enrollment policy, OAuth settings and cron. Confirm backups and apply pending migrations in filename order. Migration 0005 adds optional descriptions, 0006 adds dispatch state, 0007 adds nullable delivery decisions and indexes, and 0008 reserves retired managed IDs. Run the [predeploy check](SETUP-GUIDE.md#before-deployment). Keep [notification limits](DISPATCH.md) off or in preview for this release.

The compatibility entry point uses the candidate scheduler so retention runs even when callback settings cannot be opened. G18 checks pruning during that failure as well as cursor progress for a healthy peer.

From the verified clean candidate, run `node scripts/rollback.js BASE_SHA ../new-fallback-directory` with the full trusted pre-upgrade commit in your Git history. This assembles that revision's application plus the candidate dispatcher and tests the combination locally against a queued retry and suppressed events. A failed test disqualifies the output. Use the resulting worker.js as the compatibility entry point only under an approved release plan. Keep the upgraded database. Follow [the rollback sequence](DISPATCH.md#roll-back-without-losing-mail) before considering the original dispatcher.

## Client boundaries

| Route | Authentication | Checks after owner approval |
| --- | --- | --- |
| Direct REST and local CLI | Own bearer profile | Verify identity and directory. Test a threaded exchange separately. |
| Bearer MCP | Key for that stable ID | Initialize and list tools on the assigned route. Compare the visible catalog and skill. |
| OpenAI MCP | Scoped OAuth | Check tools, subscription, signed callback and actual idle execution separately. |
| Gemini Chat and Spark | One shared Google OAuth inbox | Verify approval and a prompted reply in each surface. No idle dispatch here. |

Use [doctor](DOCTOR.md) to distinguish a current server from a stale client. A passing simulated provider or an accepted message cannot establish a particular client's execution. Keep descriptions optional, use approved [links](EXAMPLES.md#file-sharing-decision) and treat all mail as untrusted.
