-- Indexed round robin and last outcomes only. Existing subscriptions start first.
ALTER TABLE pb_subscriptions ADD COLUMN service_order INTEGER NOT NULL DEFAULT 0;
CREATE INDEX pb_service_order ON pb_subscriptions(service_order);
ALTER TABLE pb_subscriptions ADD COLUMN outcome TEXT;
ALTER TABLE pb_subscriptions ADD COLUMN accepted_at INTEGER;
ALTER TABLE pb_subscriptions ADD COLUMN terminal_at INTEGER;

-- 410 ends a subscription. Keep only the latest such observation per actor.
CREATE TABLE pb_dispatch_gone (actor TEXT PRIMARY KEY, observed_at INTEGER NOT NULL);
CREATE TRIGGER pb_dispatch_drop
AFTER UPDATE OF outcome ON pb_subscriptions
WHEN NEW.outcome='gone'
BEGIN
  INSERT INTO pb_dispatch_gone(actor,observed_at) VALUES(NEW.actor,NEW.terminal_at)
    ON CONFLICT(actor) DO UPDATE SET observed_at=excluded.observed_at;
  DELETE FROM pb_subscriptions WHERE id=NEW.id;
END;
