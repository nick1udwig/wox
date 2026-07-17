CREATE TABLE IF NOT EXISTS media_uploads (
  id TEXT PRIMARY KEY,
  x_user_id TEXT NOT NULL,
  x_media_id TEXT NOT NULL,
  media_key TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'gif', 'video')),
  mime_type TEXT NOT NULL,
  file_name TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (x_user_id) REFERENCES x_accounts(x_user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS media_uploads_expiry_idx ON media_uploads (expires_at);
CREATE INDEX IF NOT EXISTS media_uploads_account_idx ON media_uploads (x_user_id);
