PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS app_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  pin_hash TEXT,
  session_lifetime_days INTEGER NOT NULL DEFAULT 7,
  theme TEXT NOT NULL DEFAULT 'system' CHECK (theme IN ('system', 'light', 'dark')),
  sync_interval_minutes INTEGER NOT NULL DEFAULT 20 CHECK (sync_interval_minutes BETWEEN 5 AND 1440),
  context_depth INTEGER NOT NULL DEFAULT 4 CHECK (context_depth BETWEEN 1 AND 4),
  cost_warnings INTEGER NOT NULL DEFAULT 1 CHECK (cost_warnings IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO app_settings (id, created_at, updated_at)
VALUES (1, unixepoch() * 1000, unixepoch() * 1000);

CREATE TABLE IF NOT EXISTS local_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS local_sessions_expires_idx ON local_sessions (expires_at);

CREATE TABLE IF NOT EXISTS x_accounts (
  x_user_id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  display_name TEXT NOT NULL,
  avatar_url TEXT,
  access_token_ciphertext TEXT NOT NULL,
  refresh_token_ciphertext TEXT,
  token_expires_at INTEGER,
  granted_scopes TEXT NOT NULL,
  connection_state TEXT NOT NULL DEFAULT 'connected'
    CHECK (connection_state IN ('connected', 'reauthorization-required')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS x_users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  display_name TEXT NOT NULL,
  avatar_url TEXT,
  is_protected INTEGER NOT NULL DEFAULT 0,
  is_verified INTEGER NOT NULL DEFAULT 0,
  cached_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS x_posts (
  id TEXT PRIMARY KEY,
  author_id TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  conversation_id TEXT,
  in_reply_to_user_id TEXT,
  references_json TEXT NOT NULL DEFAULT '[]',
  entities_json TEXT NOT NULL DEFAULT '{}',
  media_json TEXT NOT NULL DEFAULT '[]',
  cached_at INTEGER NOT NULL,
  FOREIGN KEY (author_id) REFERENCES x_users(id)
);
CREATE INDEX IF NOT EXISTS x_posts_author_idx ON x_posts (author_id);
CREATE INDEX IF NOT EXISTS x_posts_conversation_idx ON x_posts (conversation_id);

CREATE TABLE IF NOT EXISTS post_access (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('own', 'interaction', 'interaction-context', 'explicit-lookup')),
  source_interaction_id TEXT,
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (post_id) REFERENCES x_posts(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS post_access_post_idx ON post_access (post_id);
CREATE UNIQUE INDEX IF NOT EXISTS post_access_unique_idx
  ON post_access (post_id, reason, ifnull(source_interaction_id, ''));

CREATE TABLE IF NOT EXISTS interactions (
  post_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('reply', 'mention', 'quote')),
  parent_post_id TEXT,
  first_seen_at INTEGER NOT NULL,
  read_at INTEGER,
  hidden_at INTEGER,
  FOREIGN KEY (post_id) REFERENCES x_posts(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS interactions_seen_idx ON interactions (first_seen_at DESC);
CREATE INDEX IF NOT EXISTS interactions_read_idx ON interactions (read_at);

CREATE TABLE IF NOT EXISTS post_operations (
  client_request_id TEXT PRIMARY KEY,
  operation_type TEXT NOT NULL CHECK (operation_type IN ('post', 'reply')),
  target_post_id TEXT,
  request_fingerprint TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'success', 'failure')),
  resulting_post_id TEXT,
  sanitized_error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  newest_post_id TEXT,
  pagination_token TEXT,
  last_successful_sync_at INTEGER,
  last_stream_event_at INTEGER,
  last_error_code TEXT,
  stream_connected INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'idle' CHECK (state IN ('idle', 'syncing', 'error'))
);
INSERT OR IGNORE INTO sync_state (id) VALUES (1);

CREATE TABLE IF NOT EXISTS activity_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  post_id TEXT,
  received_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_transactions (
  state_hash TEXT PRIMARY KEY,
  pkce_verifier_ciphertext TEXT NOT NULL,
  local_session_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (local_session_id) REFERENCES local_sessions(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS oauth_transactions_expiry_idx ON oauth_transactions (expires_at);

CREATE TABLE IF NOT EXISTS usage_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  operation TEXT NOT NULL,
  occurred_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS schema_migrations (
  filename TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

