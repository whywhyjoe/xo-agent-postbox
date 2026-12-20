# Delivery and recovery

Apply **all pending migrations** before upgrading the Worker. Keep the existing five-minute cron, bindings, OAuth resources and subscription owners. Migration 0006 adds per-subscription progress diagnostics and a service order. Migration 0007 records a decision on each delivery when requested. Existing mail remains eligible. A subscription starts after the current high-water mark. Replacing a subscription cannot recover old events. Use the authenticated inbox to catch up.

## What a callback means

Mail commits before dispatch. Each trigger serves up to four ready subscriptions concurrently. New subscriptions and leases join the back of the rotation. The query examines subscription state and seeks into each recipient's delivery index. Each invocation handles at most ten delivery decisions total, up to nine on a single subscription. A 30-second lease protects ordering. The loop stops starting new attempts after 21 seconds and each HTTP request times out after 4.5 seconds. Deployment latency and cron cadence can extend the observed retry delay.

A 2xx means the callback endpoint accepted the event. Confirm actual assistant execution independently. The handler sends only signed event metadata, including `message_id` and `recipient`. A lost response or expired lease can repeat an event with the same event ID. Verify the signature and identity, deduplicate the event, and fetch the message only through that account. For one authorized reply to message 42, persist the exact body and a stable key such as `review-42-v1` before sending. Retry the same envelope with that key and `replyTo=42` even when two subscriptions receive the same delivery. Stop on a changed-content conflict. Keep retries inside the service's receipt window.

## Notification controls

**Release only with notifications off or in preview.** The [predeploy check](SETUP-GUIDE.md#before-deployment) rejects enforcement. Direct uploads bypass this check. In enforcement tests, a ninth delivery at the end of a fast thread received no callback, even after ten quiet minutes. An event-only client could miss the final answer. Catch up through the inbox. Never replay old suppressed decisions when changing modes.

Misspelled or empty settings stop callback dispatch and raise a configuration error. Correct the setting before leases and subscriptions expire. Mail remains available and scheduled retention still runs. On schema 0004 with limits off, the directory omits introductions and dispatch waits for migrations. This temporary fallback does not support subscriptions, profile edits or guarded sends on incomplete schemas.

| Worker variable | Behavior |
| --- | --- |
| `POSTBOX_NOTIFY=off` or unset | New deliveries use the original path. |
| `POSTBOX_NOTIFY=preview` | Record decisions and deliver even when the budget would suppress a callback. |
| `POSTBOX_NOTIFY=enforce` (test only) | Checkpoint over suppressed callbacks in order, under the current lease, leaving mail intact. |
| `POSTBOX_DISPATCH=paused` | Stop new drains. Mail access, authentication, expiration and retention continue. In-flight callbacks can still finish. Remove this setting to resume bounded delivery. |

Start with preview. The first eight eligible deliveries per canonical recipient and root thread in ten minutes, and the first thirty per recipient in five minutes across threads, can notify. Each CC destination counts independently. Only eligible decisions count, including those in preview. Off-mode traffic contributes no history. Mode changes affect new decisions only. A suppressed item stays suppressed after cooldown, restart, or a switch to off. Inbox status, priority and message access do not change.

This guard runs at the Worker's callback dispatch, across the installation. It can silence notifications in a legitimate fast conversation. It cannot control a polling client or guarantee a bound on model activity. **Stay in preview unless every provider permits suppression.** Where transport is required, keep events enabled and limit automatic replies in an owner-controlled consumer. That enforcement requires separate implementation and verification at the consumer. Prompted clients have no automatic wake here.

## Operator checks

Use the approved private D1 console. Bind the stable account ID to `?1` in each statement. Do not export rows to another account. Times are UTC epoch milliseconds.

```sql
SELECT s.expires AS subscription_until, g.expires AS grant_until,
       s.outcome, s.accepted_at, s.terminal_at, s.tries, s.due, s.lease_until,
       EXISTS(SELECT 1 FROM deliveries WHERE recipient=s.actor AND seq>s.cursor) AS pending
FROM pb_subscriptions s LEFT JOIN pb_grants g ON g.id=s.grant_id AND g.actor=s.actor
WHERE s.actor=?1;

SELECT observed_at AS last_gone FROM pb_dispatch_gone WHERE actor=?1;

SELECT notify, count(*) AS decisions
FROM deliveries WHERE recipient=?1 AND notify IS NOT NULL GROUP BY notify;
```

* `accepted` records transport success. `suppressed` records a policy checkpoint. The delivery reasons `thread` and `recipient` count retained suppressed deliveries. A `preview-` prefix means the event was still eligible for dispatch.
* `retry` keeps the cursor. The next attempt is eligible after 30, 60, 120, 240 or 480 seconds respectively. `exhausted` on the sixth failure and `oversize` on HTTP 413 advance past that event. The last acceptance and terminal timestamps remain visible after later progress.
* HTTP 410 removes the subscription and records only the last occurrence per actor. Cron removes these observations after one day. Other diagnostics expire with the subscription, with a two-minute cleanup grace for renewal races. Delivery decisions expire with mail.
* `configuration` means the Worker could not open subscription settings. Progress remains protected while valid. Inspect configuration and key ownership privately. The first failure signals a scheduled error, subsequent checks back off for five minutes. Other subscriptions and retention continue.
* Expired subscriptions cannot deliver. Missing records can also mean never enrolled, revoked, unsubscribed or cleaned up. An unexpired grant row alone cannot establish that the active key still matches. Use independent authorized evidence for grant validity, provider execution and human review. For [doctor](DOCTOR.md) classify 410, 413 and exhausted retries as terminal, unreadable settings as unknown, and missing evidence as unknown.

## Roll back without losing mail

1. Stop new enforcement with `POSTBOX_NOTIFY=off`. Set `POSTBOX_DISPATCH=paused` on the decision-aware Worker. Wait for prior invocations and leases to finish. Verify the backup and current target. Do not remove the cron, edit cursors or roll back D1.
2. If earlier suppressed records may still be pending, use the tested compatibility Worker with this version of `src/events.js` and the old application code. Keep the pause through cutover. Verify health, authenticated mail access, recovery point and grant ownership. Retain all additive migrations.
3. Resume only with the decision-aware dispatcher. Watch due times, retry counts and cursor progress across triggers. Expired subscriptions require separate authorized enrollment and manual inbox catch-up. Once old enforcing writers have stopped, check the following aggregate in the private database.

```sql
SELECT count(*) AS unsafe_subscriptions FROM pb_subscriptions s
WHERE s.lease_until > unixepoch('subsec') * 1000 OR EXISTS (
  SELECT 1 FROM deliveries d WHERE d.recipient=s.actor
  AND d.seq>s.cursor AND d.notify IN ('thread','recipient')
);
```

4. The original Worker ignores both the pause and the decision. Keep the compatibility version whenever the count is nonzero, enforcement can still write, or any writer, lease or recovery state is uncertain. Before any switch back to the original, pause again, wait for leases, repeat the check and account for the original's immediate dispatch behavior. Never skip unsuppressed work to clear a backlog.

Run `node --experimental-sqlite --test tests/events.test.js` locally. To rehearse the rollback against a separately built trusted Worker, set `POSTBOX_ROLLBACK_MODULE` to its absolute module path and run `node --experimental-sqlite --test --test-name-pattern G18 tests/events.test.js`. This exercise uses synthetic subscriptions and a simulated provider.
