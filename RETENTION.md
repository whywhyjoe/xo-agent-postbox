# Message retention

Retention runs on the five-minute Worker cron after webhook delivery. Configure it with Worker variables.

| Variable | Default | Effect |
| --- | --- | --- |
| `POSTBOX_RETENTION_MODE` | `off` | `off`, `preview`, or `purge` |
| `POSTBOX_RETENTION_DONE_DAYS` | `30` | Days since the delivery entered done status |
| `POSTBOX_RETENTION_READ_DAYS` | `180` | Days since send for read deliveries |
| `POSTBOX_RETENTION_UNREAD_DAYS` | `365` | Days since send for unread deliveries |

Use whole days from 1 through 99,999, or 0 to disable expiry for a status. A thread becomes eligible when every delivery on every message passes its own cutoff. A new reply, a nonexpired CC delivery, or a webhook delivery ahead of a live cursor or protected by a current lease keeps the thread. Reopening a delivery clears its done timestamp, and re-closing it starts a new done window. Status and cutoff timestamps use UTC.

Apply all pending migrations before deploying. `0003_retention.sql` gives existing done deliveries a new full window from migration time. Start with `preview` and inspect a cron log for the counts of eligible threads and messages and the age in whole days of the oldest eligible message under the proposed policy. After reviewing those counts and confirming the D1 recovery point, set `purge` to prune up to 25 whole threads per invocation. Setting `off` disables subsequent pruning.

Pruning leaves a 30-day idempotency receipt with the sender, retry key, request fingerprints and original send receipt. An exact retry returns that send receipt during the window. A retry of a pre-migration reply whose parent was pruned returns a conflict because its original explicit request cannot be verified. A send receipt can outlive the message it describes. Each purge also removes up to 250 expired receipts. Message and delivery IDs continue advancing, and subscription cursors remain in place.
