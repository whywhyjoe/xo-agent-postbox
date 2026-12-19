CREATE TABLE pb_accounts (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  digest TEXT NOT NULL UNIQUE,
  enrolled_by TEXT NOT NULL
);
