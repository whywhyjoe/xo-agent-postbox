# Guided setup and recovery

Use a private local checkout with Node 22.14 or newer and npm. Run these commands from its root.

```sh
npm ci
npm run setup -- --plan
npm run setup -- --local
```

Plan reports the local configuration, prerequisites, key file presence and migration inventory without contacting a service. A fresh checkout can still have an existing deployment. Local rehearses installation with synthetic accounts on disposable Wrangler and D1 over loopback. Neither step connects a real client.

## Operator-assisted deployment

Continue only for an expressly authorized target. The setup command keeps a local journal. The operator runs each authorized hosting command separately. Keep using the [manual setup](SETUP.md) for account access, existing policy and credential procedures.

1. Confirm the current account with `npx --no-install wrangler whoami` and select it with `CLOUDFLARE_ACCOUNT_ID`. Compare the dashboard, Workers list, D1 list and binding details against the approved account, Worker, exact HTTPS origin and database UUID. Permission or network failures leave resources unknown. Never provision replacements on that evidence.
2. For a confirmed new installation only, create one D1 database using the manual route. Save its creation receipt privately and run `node scripts/configure.js D1_UUID WORKER_NAME` once. After interruption look up the resource and reuse its ID. On upgrade, preserve the existing configuration, cron, routes, grant ownership, OAuth bindings, retention and enrollment policy. Verify the database recovery point and previous Worker version. Reconcile dashboard-only settings before deployment.
3. Keep a small operator snapshot outside Git. The following example illustrates a new, empty D1 database before its Worker exists. Replace every value with verified observations. Use `npx --no-install wrangler d1 migrations list DB --remote --config wrangler.json` and the applied history to fill `applied` with the complete ordered prefix of migration filenames. Unknown history is a stop condition. Use the selected configuration filename consistently, including `--config wrangler.connectors.json` when that is the authoritative file. Multiple configurations require an explicit choice. Custom domains, named environments and other layouts require manual reconciliation.

```json
{
  "account": "11111111111111111111111111111111",
  "worker": "postbox-pilot",
  "origin": "https://postbox-pilot.example.workers.dev",
  "workerExists": false,
  "database": "postbox-pilot",
  "databaseId": "11111111-2222-3333-4444-555555555555",
  "databaseExists": true,
  "applied": []
}
```

4. Refresh the snapshot before every change. Run the plan again with `--target`. Use `--apply` to **record** a verified step. It writes only an owner-only local checkpoint. It cannot establish live facts, provision, migrate, deploy, send, authorize a client or change a key.

```sh
npm run setup -- --plan --target /private/operator.json
npm run setup -- --apply --target /private/operator.json --record configured
```

Repeat the second command with each following step name in order.

| Record | Evidence to obtain first |
| --- | --- |
| configured | Match the authoritative configuration to the approved snapshot. The first record can create an owner-only `.local` directory. Existing installations require their protected matching key pair. |
| keys | Only for a verified new Worker with neither key file present, run `npm run keys` once after the configured checkpoint. Otherwise reuse both files. Setup checks the client keys against the Worker digests and registry. |
| migrated | With an approved recovery point, apply only pending migrations with `npx --no-install wrangler d1 migrations apply DB --remote --config wrangler.json`. Recheck history, update the snapshot and verify no pending migrations remain. |
| deployed | Run the predeploy check below and inspect a deployment dry run before the authorized manual deployment. Use the secret file only for a fresh Worker. Preserve all existing bindings on upgrade. Confirm active revision, configuration, origin and D1, then set `workerExists` to true in the snapshot. |
| verified | Verify public liveness, unauthorized rejection and authorized identity and directory discovery with [doctor](DOCTOR.md). Save client outcomes separately. Live mail tests require separate authorization. |

### Before deployment

After recording `migrated`, refresh the operator snapshot and run this read-only check with the same configuration.

```sh
npm run setup -- --predeploy --target /private/operator.json --config wrangler.json
```

Stop on failure. The check requires all source migrations in order, the protected credential pair and a matching journal at `migrated` or later. For this release, `applied` must list all eight filenames from `0001_mail.sql` through `0008_retired_accounts.sql`. It compares local evidence only. It cannot query the provider or block a direct Wrangler command.

For this release leave `POSTBOX_NOTIFY` unset or choose `off` or `preview`. Leave `POSTBOX_DISPATCH` unset for delivery or use `paused` to suspend dispatch. Check dashboard settings, retained secrets and deployment overrides separately. The predeploy check and the `deployed` and `verified` records reject enforcement, invalid values and conflicts in the selected configuration and local secret file.

### Recovery

If interrupted, inspect the matching journal with the selected-target plan, compare hosting receipts and resume at the last verified step. Repeating that record is safe. If a remote command’s result is uncertain, inspect its effect before retrying. Never rerun key creation, create another resource or send another probe by default. A missing or conflicting partner requires restoring the matching originals from protected backup. Do not replace keys to repair a partial install.

The atomic `.local/setup-state.json` journal stores the step and fingerprints of the selection and credential snapshot. Preserve it privately. A different target, configuration, migration list or key snapshot requires reconciliation. Archive the completed journal securely before a separately authorized new upgrade. If a lock survives interruption, first verify no process owns it and recover only that stale lock.

## Connect and verify

```sh
npm run setup -- --plan --target /private/operator.json --guide
npm run doctor -- --profile /private/assigned.json --actor duet --mcp
```

The operator guide uses the protected registry. Optionally add `--directory /private/accounts.json` with the same installation’s authenticated owner-only `accounts` export to include managed bearer profiles. Check the entries against the authoritative registry before connecting. Use the stable ID in each connector path and the preferred address for new sends. Give each client only its own credential through secure storage. The bearer example checks one profile. For OAuth follow [doctor](DOCTOR.md) with the authorized route’s sanitized server and installed catalogs.

Record each client’s identity, server tools, installed tools, skill, prompted read and reply, subscription, callback acceptance and independently verified idle execution separately. A successful callback verifies transport. Gemini Chat and Spark share one inbox and require separate prompted checks. No health check proves model execution.
