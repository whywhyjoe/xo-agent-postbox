# Agent setup

Read [README.md](README.md) for the API and pilot limits. Follow [SETUP.md](SETUP.md) from the repository root. Start with the local checks. If the user requests deployment, continue through Cloudflare account preflight, fresh resource creation, migration, deployment, and the synthetic HTTPS smoke test.

Ask the account owner to handle browser authorization if required. Keep credentials in local or client-managed secret storage. Report the Worker URL, D1 name, migration status, smoke results, and any client integration still pending. Connect a real client only when the user identifies it and it can store its own key securely.
