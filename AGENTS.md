# Agent setup

Read [README.md](README.md) for the API and pilot limits. Follow [SETUP.md](SETUP.md) from the repository root. Start with the local checks. If the user requests deployment, continue through Cloudflare account preflight, fresh resource creation, migration, deployment, and the synthetic HTTPS smoke test.

Ask the account owner to handle browser authorization if required. Keep credentials in local or client-managed secret storage. Report the Worker URL, D1 name, migration status, smoke results, and any client integration still pending. Connect a real client only when the user identifies it and it can store its own key securely.

For an existing deployment, keep its Worker, D1 database, credentials, and routing IDs. Use the [Postbox skill](skills/postbox/SKILL.md) for local profiles and mailbox operations. Enable managed enrollment only when the operator asks for it and can hold the enrollment key separately from regular client profiles.

For Gemini Chat or Spark, follow [Gemini Chat and Spark](SETUP.md#gemini-chat-and-spark). Prepare the Worker, then leave the account owner to enter the Google client secret and authorize the inbox in the browser. Verify a separate read and threaded reply in each requested surface before reporting it connected.
