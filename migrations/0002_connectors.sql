-- Additive only. D1 delivery sequence is the cursor. No changes to existing mail.
CREATE TABLE pb_codes (
  digest TEXT PRIMARY KEY, actor TEXT NOT NULL, key_id TEXT NOT NULL, resource TEXT NOT NULL,
  challenge TEXT NOT NULL, expires INTEGER NOT NULL
);
CREATE TABLE pb_grants (
  id TEXT PRIMARY KEY, actor TEXT NOT NULL, key_id TEXT NOT NULL, resource TEXT NOT NULL,
  access TEXT NOT NULL UNIQUE, refresh TEXT NOT NULL UNIQUE,
  access_until INTEGER NOT NULL, expires INTEGER NOT NULL
);
CREATE TABLE pb_subscriptions (
  id TEXT PRIMARY KEY, actor TEXT NOT NULL, grant_id TEXT NOT NULL REFERENCES pb_grants(id) ON DELETE CASCADE,
  sealed TEXT NOT NULL, cursor INTEGER NOT NULL, expires INTEGER NOT NULL,
  due INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, lease TEXT, lease_until INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX pb_ready ON pb_subscriptions(due,lease_until);
CREATE INDEX pb_delivery ON deliveries(recipient,seq);
CREATE INDEX pb_codes_exp ON pb_codes(expires);
CREATE INDEX pb_grants_exp ON pb_grants(expires);
