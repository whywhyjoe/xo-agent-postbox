-- No callback service or queue is needed. New delivery IDs increase monotonically.
CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sender TEXT NOT NULL,
  recipient TEXT NOT NULL,
  cc TEXT NOT NULL CHECK(json_valid(cc)),
  subject TEXT,
  project TEXT,
  priority TEXT NOT NULL,
  body TEXT NOT NULL,
  data TEXT NOT NULL CHECK(json_valid(data)),
  attachments TEXT NOT NULL CHECK(json_valid(attachments)),
  sent TEXT NOT NULL,
  reply_to INTEGER REFERENCES messages(id),
  root INTEGER REFERENCES messages(id),
  attempt TEXT NOT NULL UNIQUE,
  retry_key TEXT NOT NULL,
  fingerprint TEXT,
  UNIQUE(sender, retry_key)
);
CREATE INDEX sent_mail ON messages(sender,id);
CREATE INDEX project_mail ON messages(project,id);
CREATE INDEX thread_mail ON messages(COALESCE(root,id),id);
CREATE TABLE deliveries (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id INTEGER NOT NULL REFERENCES messages(id),
  recipient TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unread' CHECK(status IN ('unread','read','done')),
  UNIQUE(message_id,recipient)
);
CREATE INDEX inbox ON deliveries(recipient,status,message_id);
CREATE INDEX inbox_all ON deliveries(recipient,message_id);

