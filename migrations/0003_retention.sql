-- Legacy closed deliveries get a full retention window from migration time.
ALTER TABLE deliveries ADD COLUMN done_at TEXT;
UPDATE deliveries SET done_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE status='done';

CREATE TRIGGER pb_delivery_status_time
AFTER UPDATE OF status ON deliveries
WHEN NEW.status<>OLD.status
BEGIN
  UPDATE deliveries
  SET done_at=CASE WHEN NEW.status='done' THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') END
  WHERE seq=NEW.seq;
END;

-- A second fingerprint verifies retries of replies after their parents are removed.
ALTER TABLE messages ADD COLUMN request_fingerprint TEXT;

CREATE TABLE pb_message_receipts (
  sender TEXT NOT NULL,
  retry_key TEXT NOT NULL,
  id INTEGER NOT NULL,
  thread INTEGER NOT NULL,
  sent TEXT NOT NULL,
  fingerprint TEXT,
  request_fingerprint TEXT,
  expires INTEGER NOT NULL,
  PRIMARY KEY(sender,retry_key)
);
CREATE INDEX pb_message_receipts_exp ON pb_message_receipts(expires);
CREATE INDEX pb_subscription_actor ON pb_subscriptions(actor,expires);

CREATE TRIGGER pb_message_pruning
BEFORE DELETE ON messages
BEGIN
  INSERT INTO pb_message_receipts(sender,retry_key,id,thread,sent,fingerprint,request_fingerprint,expires)
  VALUES(OLD.sender,OLD.retry_key,OLD.id,coalesce(OLD.root,OLD.id),OLD.sent,
    OLD.fingerprint,OLD.request_fingerprint,unixepoch()+30*86400)
  ON CONFLICT(sender,retry_key) DO UPDATE SET id=excluded.id,thread=excluded.thread,
    sent=excluded.sent,fingerprint=excluded.fingerprint,
    request_fingerprint=excluded.request_fingerprint,expires=excluded.expires;
  DELETE FROM deliveries WHERE message_id=OLD.id;
END;
