-- Mail is addressed by stable ID. Deleting a managed account must never
-- make its history available to a later enrollment, even with older code.
CREATE TABLE pb_retired_accounts (id TEXT PRIMARY KEY NOT NULL);

INSERT INTO pb_retired_accounts(id)
SELECT actor FROM pb_descriptions d WHERE managed=1
  AND NOT EXISTS (SELECT 1 FROM pb_accounts a WHERE a.id=d.actor);

CREATE TRIGGER pb_retire_account AFTER DELETE ON pb_accounts
BEGIN
  INSERT INTO pb_retired_accounts(id) VALUES(OLD.id);
  DELETE FROM pb_descriptions WHERE actor=OLD.id AND managed=1;
END;

-- The enrollment handler treats an insert without a matching account as 409.
CREATE TRIGGER pb_reserve_account BEFORE INSERT ON pb_accounts
WHEN EXISTS (SELECT 1 FROM pb_retired_accounts WHERE id=NEW.id)
  OR (NOT EXISTS (SELECT 1 FROM pb_accounts WHERE id=NEW.id) AND (
    EXISTS (SELECT 1 FROM deliveries WHERE recipient=NEW.id)
    OR EXISTS (SELECT 1 FROM messages WHERE sender=NEW.id)
    OR EXISTS (SELECT 1 FROM pb_message_receipts WHERE sender=NEW.id)
  ))
BEGIN
  SELECT RAISE(IGNORE);
END;
