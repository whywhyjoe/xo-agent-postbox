-- Existing deliveries and inserts from older Workers remain eligible.
ALTER TABLE deliveries ADD COLUMN notify TEXT
  CHECK (notify IN ('eligible','thread','recipient','preview-thread','preview-recipient'));
ALTER TABLE deliveries ADD COLUMN notify_at INTEGER;
ALTER TABLE deliveries ADD COLUMN notify_root INTEGER;
CREATE INDEX pb_notify_thread ON deliveries(recipient,notify_root,notify_at) WHERE notify='eligible';
CREATE INDEX pb_notify_recipient ON deliveries(recipient,notify_at) WHERE notify='eligible';
