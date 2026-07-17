import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const appSettings = sqliteTable("app_settings", {
  id: integer("id").primaryKey(),
  pinHash: text("pin_hash"),
  sessionLifetimeDays: integer("session_lifetime_days").notNull(),
  theme: text("theme", { enum: ["system", "light", "dark"] }).notNull(),
  syncIntervalMinutes: integer("sync_interval_minutes").notNull(),
  contextDepth: integer("context_depth").notNull(),
  costWarnings: integer("cost_warnings", { mode: "boolean" }).notNull(),
  limitMentionHistoryToOneMonth: integer("limit_mention_history_to_one_month", { mode: "boolean" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const localSessions = sqliteTable(
  "local_sessions",
  {
    id: text("id").primaryKey(),
    tokenHash: text("token_hash").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }).notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [uniqueIndex("local_sessions_token_idx").on(table.tokenHash)],
);

export const xUsers = sqliteTable("x_users", {
  id: text("id").primaryKey(),
  username: text("username").notNull(),
  displayName: text("display_name").notNull(),
  avatarUrl: text("avatar_url"),
  isProtected: integer("is_protected", { mode: "boolean" }).notNull(),
  isVerified: integer("is_verified", { mode: "boolean" }).notNull(),
  cachedAt: integer("cached_at", { mode: "timestamp_ms" }).notNull(),
});

export const xPosts = sqliteTable("x_posts", {
  id: text("id").primaryKey(),
  authorId: text("author_id").notNull(),
  text: text("text").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  conversationId: text("conversation_id"),
  inReplyToUserId: text("in_reply_to_user_id"),
  referencesJson: text("references_json").notNull(),
  entitiesJson: text("entities_json").notNull(),
  mediaJson: text("media_json").notNull(),
  cachedAt: integer("cached_at", { mode: "timestamp_ms" }).notNull(),
});

export const interactions = sqliteTable("interactions", {
  postId: text("post_id").primaryKey(),
  kind: text("kind", { enum: ["reply", "mention", "quote"] }).notNull(),
  parentPostId: text("parent_post_id"),
  firstSeenAt: integer("first_seen_at", { mode: "timestamp_ms" }).notNull(),
  readAt: integer("read_at", { mode: "timestamp_ms" }),
  hiddenAt: integer("hidden_at", { mode: "timestamp_ms" }),
});

export const postOperations = sqliteTable("post_operations", {
  clientRequestId: text("client_request_id").primaryKey(),
  operationType: text("operation_type", { enum: ["post", "reply"] }).notNull(),
  targetPostId: text("target_post_id"),
  requestFingerprint: text("request_fingerprint").notNull(),
  state: text("state", { enum: ["pending", "success", "failure"] }).notNull(),
  resultingPostId: text("resulting_post_id"),
  sanitizedErrorCode: text("sanitized_error_code"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const mediaUploads = sqliteTable("media_uploads", {
  id: text("id").primaryKey(),
  xUserId: text("x_user_id").notNull(),
  xMediaId: text("x_media_id").notNull(),
  mediaKey: text("media_key"),
  kind: text("kind", { enum: ["image", "gif", "video"] }).notNull(),
  mimeType: text("mime_type").notNull(),
  fileName: text("file_name").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  consumedAt: integer("consumed_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const oauthTransactions = sqliteTable("oauth_transactions", {
  stateHash: text("state_hash").primaryKey(),
  pkceVerifierCiphertext: text("pkce_verifier_ciphertext").notNull(),
  localSessionId: text("local_session_id").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});
