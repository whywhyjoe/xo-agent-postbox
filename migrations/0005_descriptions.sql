-- Configured identities need not have a pb_accounts row. A disabled managed
-- account masked by configuration must never lend its description to it.
CREATE TABLE pb_descriptions (
  actor TEXT PRIMARY KEY NOT NULL,
  managed INTEGER NOT NULL CHECK (managed IN (0,1)),
  description TEXT NOT NULL CHECK (length(description) BETWEEN 1 AND 500),
  updated_at TEXT NOT NULL
);
