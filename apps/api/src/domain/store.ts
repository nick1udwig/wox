import type Database from "better-sqlite3";
import type {
  Interaction,
  InteractionFilter,
  InteractionKind,
  InteractionThread,
  InteractionsPage,
  MediaKind,
  MediaUpload,
  PostAccessReason,
  Settings,
  SyncStatus,
  Usage,
  XPost,
  XUser,
} from "@wox/contracts";
import type { AppConfig } from "../config";
import { AppError } from "../errors";

interface PostRow {
  id: string;
  author_id: string;
  text: string;
  created_at: number;
  conversation_id: string | null;
  in_reply_to_user_id: string | null;
  references_json: string;
  entities_json: string;
  media_json: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  is_protected: number;
  is_verified: number;
  access_reasons: string | null;
}

interface InteractionRow extends PostRow {
  kind: InteractionKind;
  parent_post_id: string | null;
  first_seen_at: number;
  read_at: number | null;
}

interface MediaUploadRow {
  id: string;
  x_media_id: string;
  media_key: string | null;
  kind: MediaKind;
  mime_type: string;
  file_name: string;
  size_bytes: number;
  expires_at: number;
}

export interface StoredMediaUpload extends MediaUpload {
  xMediaId: string;
  mediaKey: string | null;
}

const postSelect = `
  SELECT p.*, u.username, u.display_name, u.avatar_url, u.is_protected, u.is_verified,
    group_concat(DISTINCT pa.reason) AS access_reasons
  FROM x_posts p
  JOIN x_users u ON u.id = p.author_id
  LEFT JOIN post_access pa ON pa.post_id = p.id AND (pa.expires_at IS NULL OR pa.expires_at > @now)
`;

const interactionPostSelect = postSelect.replace(
  "SELECT p.*",
  "SELECT p.*, i.kind, i.parent_post_id, i.first_seen_at, i.read_at",
);

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function iso(timestamp: number | null): string | null {
  return timestamp === null ? null : new Date(timestamp).toISOString();
}

export class DomainStore {
  constructor(
    private readonly db: Database.Database,
    private readonly config: AppConfig,
  ) {}

  savePost(
    post: XPost,
    accessReason: PostAccessReason,
    sourceInteractionId: string | null = null,
    expiresAt: number | null = null,
  ): void {
    const now = Date.now();
    this.db.transaction(() => {
      this.saveUser(post.author, now);
      this.db
        .prepare(
          `INSERT INTO x_posts (
             id, author_id, text, created_at, conversation_id, in_reply_to_user_id,
             references_json, entities_json, media_json, cached_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             author_id = excluded.author_id,
             text = excluded.text,
             created_at = excluded.created_at,
             conversation_id = excluded.conversation_id,
             in_reply_to_user_id = excluded.in_reply_to_user_id,
             references_json = excluded.references_json,
             entities_json = excluded.entities_json,
             media_json = excluded.media_json,
             cached_at = excluded.cached_at`,
        )
        .run(
          post.id,
          post.author.id,
          post.text,
          new Date(post.createdAt).getTime(),
          post.conversationId,
          post.inReplyToUserId,
          JSON.stringify(post.references),
          JSON.stringify(post.entities),
          JSON.stringify(post.media),
          now,
        );
      const accessId = `${post.id}:${accessReason}:${sourceInteractionId ?? ""}`;
      this.db
        .prepare(
          `INSERT INTO post_access (id, post_id, reason, source_interaction_id, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET expires_at = excluded.expires_at`,
        )
        .run(accessId, post.id, accessReason, sourceInteractionId, expiresAt, now);
    })();
  }

  saveContext(posts: XPost[], sourceInteractionId: string, expiresAt: number | null = null): void {
    for (const post of posts) this.savePost(post, "interaction-context", sourceInteractionId, expiresAt);
  }

  getPost(postId: string): XPost | null {
    const row = this.db
      .prepare(`${postSelect} WHERE p.id = @postId GROUP BY p.id HAVING count(pa.id) > 0`)
      .get({ now: Date.now(), postId }) as PostRow | undefined;
    return row ? this.mapPost(row) : null;
  }

  getPostUnchecked(postId: string): XPost | null {
    const row = this.db
      .prepare(`${postSelect} WHERE p.id = @postId GROUP BY p.id`)
      .get({ now: Date.now(), postId }) as PostRow | undefined;
    return row ? this.mapPost(row) : null;
  }

  hasAccess(postId: string, reasons?: PostAccessReason[]): boolean {
    const parameters: Array<string | number> = [postId, Date.now()];
    let sql = "SELECT 1 FROM post_access WHERE post_id = ? AND (expires_at IS NULL OR expires_at > ?)";
    if (reasons?.length) {
      sql += ` AND reason IN (${reasons.map(() => "?").join(",")})`;
      parameters.push(...reasons);
    }
    return Boolean(this.db.prepare(sql).get(...parameters));
  }

  getOwnedPostIds(): Set<string> {
    const account = this.connectedUser();
    if (!account) return new Set();
    const rows = this.db
      .prepare("SELECT id FROM x_posts WHERE author_id = ? UNION SELECT post_id AS id FROM post_access WHERE reason = 'own'")
      .all(account.id) as Array<{ id: string }>;
    return new Set(rows.map((row) => row.id));
  }

  connectedUser(): XUser | null {
    const row = this.db
      .prepare(
        `SELECT a.x_user_id AS id, a.username, a.display_name, a.avatar_url,
          COALESCE(u.is_protected, 0) AS is_protected, COALESCE(u.is_verified, 0) AS is_verified
         FROM x_accounts a LEFT JOIN x_users u ON u.id = a.x_user_id LIMIT 1`,
      )
      .get() as
      | {
          id: string;
          username: string;
          display_name: string;
          avatar_url: string | null;
          is_protected: number;
          is_verified: number;
        }
      | undefined;
    return row
      ? {
          id: row.id,
          username: row.username,
          name: row.display_name,
          profileImageUrl: row.avatar_url,
          protected: Boolean(row.is_protected),
          verified: Boolean(row.is_verified),
        }
      : null;
  }

  saveInteraction(post: XPost, kind: InteractionKind, parentPostId: string | null): boolean {
    const existed = Boolean(this.db.prepare("SELECT 1 FROM interactions WHERE post_id = ?").get(post.id));
    this.savePost(post, "interaction", post.id);
    this.db
      .prepare(
        `INSERT INTO interactions (post_id, kind, parent_post_id, first_seen_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(post_id) DO UPDATE SET kind = excluded.kind, parent_post_id = excluded.parent_post_id`,
      )
      .run(post.id, kind, parentPostId, Date.now());
    return !existed;
  }

  getOldestInteractionPostId(createdAtCutoff?: number): string | null {
    const where = createdAtCutoff === undefined ? "" : "WHERE p.created_at >= @createdAtCutoff";
    const row = this.db
      .prepare(
        `SELECT p.id
         FROM interactions i
         JOIN x_posts p ON p.id = i.post_id
         ${where}
         ORDER BY p.created_at ASC, p.id ASC
         LIMIT 1`,
      )
      .get(createdAtCutoff === undefined ? {} : { createdAtCutoff }) as { id: string } | undefined;
    return row?.id ?? null;
  }

  listInteractions(filter: InteractionFilter, cursor: string | undefined, limit: number): InteractionsPage {
    const cursorValue = this.decodeCursor(cursor);
    const where: string[] = ["i.hidden_at IS NULL"];
    const parameters: Record<string, string | number> = { now: Date.now(), limit: limit + 1 };
    if (filter === "replies") where.push("i.kind = 'reply'");
    if (filter === "mentions") where.push("i.kind = 'mention'");
    if (filter === "quotes") where.push("i.kind = 'quote'");
    if (filter === "unread") where.push("i.read_at IS NULL");
    if (cursorValue) {
      where.push("(p.created_at < @cursorTime OR (p.created_at = @cursorTime AND i.post_id < @cursorId))");
      parameters.cursorTime = cursorValue.time;
      parameters.cursorId = cursorValue.id;
    }
    const rows = this.db
      .prepare(
        `${interactionPostSelect}
         JOIN interactions i ON i.post_id = p.id
         WHERE ${where.join(" AND ")}
         GROUP BY p.id
         HAVING count(pa.id) > 0
         ORDER BY p.created_at DESC, i.post_id DESC
         LIMIT @limit`,
      )
      .all(parameters) as InteractionRow[];
    const hasMore = rows.length > limit;
    const selected = rows.slice(0, limit);
    const items = selected.map((row) => this.mapInteraction(row));
    const last = selected.at(-1);
    const unreadCount = (
      this.db.prepare("SELECT count(*) AS count FROM interactions WHERE read_at IS NULL AND hidden_at IS NULL").get() as {
        count: number;
      }
    ).count;
    return {
      items,
      nextCursor: hasMore && last ? this.encodeCursor(last.created_at, last.id) : null,
      unreadCount,
    };
  }

  getInteraction(postId: string): Interaction | null {
    const row = this.db
      .prepare(
        `${interactionPostSelect}
         JOIN interactions i ON i.post_id = p.id
         WHERE p.id = @postId AND i.hidden_at IS NULL
         GROUP BY p.id HAVING count(pa.id) > 0`,
      )
      .get({ now: Date.now(), postId }) as InteractionRow | undefined;
    return row ? this.mapInteraction(row) : null;
  }

  getInteractionThread(postId: string): InteractionThread {
    const replyRows = this.db
      .prepare(
        `SELECT resulting_post_id AS id FROM post_operations
         WHERE operation_type = 'reply' AND target_post_id = ?
           AND state = 'success' AND resulting_post_id IS NOT NULL
         ORDER BY created_at ASC`,
      )
      .all(postId) as Array<{ id: string }>;
    const outgoingReplies = replyRows
      .map((row) => this.getPost(row.id))
      .filter((item): item is XPost => item !== null);
    if (outgoingReplies.length === 0) return { outgoingReplies, laterResponses: [] };

    const placeholders = outgoingReplies.map(() => "?").join(",");
    const responseRows = this.db
      .prepare(
        `SELECT post_id FROM interactions
         WHERE hidden_at IS NULL AND parent_post_id IN (${placeholders})
         ORDER BY first_seen_at ASC`,
      )
      .all(...outgoingReplies.map((reply) => reply.id)) as Array<{ post_id: string }>;
    const laterResponses = responseRows
      .map((row) => this.getInteraction(row.post_id))
      .filter((item): item is Interaction => item !== null);
    return { outgoingReplies, laterResponses };
  }

  markRead(postId: string): void {
    const result = this.db.prepare("UPDATE interactions SET read_at = COALESCE(read_at, ?) WHERE post_id = ?").run(Date.now(), postId);
    if (result.changes === 0) throw new AppError(404, "NOT_FOUND", "Interaction not found.");
  }

  markAllRead(): number {
    return this.db.prepare("UPDATE interactions SET read_at = ? WHERE read_at IS NULL AND hidden_at IS NULL").run(Date.now()).changes;
  }

  getSettings(): Settings {
    const row = this.db
      .prepare(
        `SELECT theme, sync_interval_minutes, context_depth, cost_warnings,
         limit_mention_history_to_one_month FROM app_settings WHERE id = 1`,
      )
      .get() as {
        theme: Settings["theme"];
        sync_interval_minutes: number;
        context_depth: number;
        cost_warnings: number;
        limit_mention_history_to_one_month: number;
      };
    return {
      theme: row.theme,
      syncIntervalMinutes: row.sync_interval_minutes,
      contextDepth: row.context_depth,
      costWarnings: Boolean(row.cost_warnings),
      limitMentionHistoryToOneMonth: Boolean(row.limit_mention_history_to_one_month),
      xAccessLevel: "SELF_SERVE",
    };
  }

  updateSettings(patch: Partial<Settings>): Settings {
    const current = this.getSettings();
    const next = { ...current, ...patch, xAccessLevel: "SELF_SERVE" as const };
    this.db
      .prepare(
        `UPDATE app_settings SET theme = ?, sync_interval_minutes = ?, context_depth = ?,
         cost_warnings = ?, limit_mention_history_to_one_month = ?, updated_at = ? WHERE id = 1`,
      )
      .run(
        next.theme,
        next.syncIntervalMinutes,
        next.contextDepth,
        Number(next.costWarnings),
        Number(next.limitMentionHistoryToOneMonth),
        Date.now(),
      );
    return next;
  }

  purgeCache(): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM media_uploads").run();
      this.db.prepare("DELETE FROM interactions").run();
      this.db.prepare("DELETE FROM post_access").run();
      this.db.prepare("DELETE FROM x_posts").run();
      this.db.prepare("DELETE FROM activity_events").run();
      this.db.prepare("DELETE FROM x_users WHERE id NOT IN (SELECT x_user_id FROM x_accounts)").run();
      this.db
        .prepare(
          `UPDATE sync_state SET newest_post_id = NULL, pagination_token = NULL,
           last_successful_sync_at = NULL, last_stream_event_at = NULL,
           last_error_code = NULL, state = 'idle' WHERE id = 1`,
        )
        .run();
    })();
  }

  getSyncStatus(): SyncStatus {
    const row = this.db.prepare("SELECT * FROM sync_state WHERE id = 1").get() as {
      state: SyncStatus["state"];
      stream_connected: number;
      last_successful_sync_at: number | null;
      last_stream_event_at: number | null;
      last_error_code: string | null;
      newest_post_id: string | null;
    };
    return {
      state: row.state,
      streamConnected: Boolean(row.stream_connected),
      lastSuccessfulSyncAt: iso(row.last_successful_sync_at),
      lastStreamEventAt: iso(row.last_stream_event_at),
      lastErrorCode: row.last_error_code,
      newestPostId: row.newest_post_id,
    };
  }

  setSyncState(update: Partial<{
    state: SyncStatus["state"];
    streamConnected: boolean;
    lastSuccessfulSyncAt: number | null;
    lastStreamEventAt: number | null;
    lastErrorCode: string | null;
    newestPostId: string | null;
    paginationToken: string | null;
  }>): void {
    const mapping: Record<string, string> = {
      state: "state",
      streamConnected: "stream_connected",
      lastSuccessfulSyncAt: "last_successful_sync_at",
      lastStreamEventAt: "last_stream_event_at",
      lastErrorCode: "last_error_code",
      newestPostId: "newest_post_id",
      paginationToken: "pagination_token",
    };
    const entries = Object.entries(update).filter(([, value]) => value !== undefined);
    if (entries.length === 0) return;
    const assignments = entries.map(([key]) => `${mapping[key]} = ?`).join(", ");
    const values = entries.map(([key, value]) => (key === "streamConnected" ? Number(value) : value));
    this.db.prepare(`UPDATE sync_state SET ${assignments} WHERE id = 1`).run(...values);
  }

  recordActivityEvent(event: { id: string; type: string; postId: string | null; receivedAt: string }): boolean {
    const result = this.db
      .prepare("INSERT OR IGNORE INTO activity_events (event_id, event_type, post_id, received_at) VALUES (?, ?, ?, ?)")
      .run(event.id, event.type, event.postId, new Date(event.receivedAt).getTime());
    return result.changes > 0;
  }

  recordUsage(operation: "post" | "url-post" | "reply" | "read"): void {
    this.db.prepare("INSERT INTO usage_ledger (operation, occurred_at) VALUES (?, ?)").run(operation, Date.now());
  }

  getUsage(): Usage {
    const rows = this.db.prepare("SELECT operation, count(*) AS count FROM usage_ledger GROUP BY operation").all() as Array<{
      operation: string;
      count: number;
    }>;
    const counts = new Map(rows.map((row) => [row.operation, row.count]));
    const postsCreated = counts.get("post") ?? 0;
    const urlPostsCreated = counts.get("url-post") ?? 0;
    const repliesCreated = counts.get("reply") ?? 0;
    const approximateCostUsd = this.config.prices
      ? postsCreated * this.config.prices.standardPost +
        urlPostsCreated * this.config.prices.urlPost +
        repliesCreated * this.config.prices.reply
      : null;
    return {
      postsCreated,
      urlPostsCreated,
      repliesCreated,
      reads: counts.get("read") ?? 0,
      approximateCostUsd,
      pricingNote: this.config.prices
        ? "Estimate from server-configured prices; verify charges in the X Developer Console."
        : "Set the WOX_PRICE_* values from the X Developer Console to enable a local cost estimate.",
    };
  }

  beginOperation(input: {
    clientRequestId: string;
    type: "post" | "reply";
    targetPostId: string | null;
    fingerprint: string;
  }): { status: "new" } | { status: "success"; post: XPost } {
    const existing = this.db
      .prepare("SELECT request_fingerprint, state, resulting_post_id FROM post_operations WHERE client_request_id = ?")
      .get(input.clientRequestId) as
      | { request_fingerprint: string; state: "pending" | "success" | "failure"; resulting_post_id: string | null }
      | undefined;
    if (existing) {
      if (existing.request_fingerprint !== input.fingerprint) {
        throw new AppError(409, "CONFLICT", "That request ID was already used for different content.");
      }
      if (existing.state === "success" && existing.resulting_post_id) {
        const post = this.getPost(existing.resulting_post_id);
        if (post) return { status: "success", post };
      }
      throw new AppError(
        409,
        "CONFLICT",
        existing.state === "pending"
          ? "This post request is already in progress."
          : "This request previously failed; use a new request ID after reviewing its status.",
      );
    }
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO post_operations
         (client_request_id, operation_type, target_post_id, request_fingerprint, state, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(input.clientRequestId, input.type, input.targetPostId, input.fingerprint, now, now);
    return { status: "new" };
  }

  saveMediaUpload(input: {
    id: string;
    xUserId: string;
    xMediaId: string;
    mediaKey: string | null;
    kind: MediaKind;
    mimeType: string;
    fileName: string;
    sizeBytes: number;
    expiresAt: number;
  }): MediaUpload {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO media_uploads (
          id, x_user_id, x_media_id, media_key, kind, mime_type, file_name,
          size_bytes, expires_at, consumed_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        input.id,
        input.xUserId,
        input.xMediaId,
        input.mediaKey,
        input.kind,
        input.mimeType,
        input.fileName,
        input.sizeBytes,
        input.expiresAt,
        now,
      );
    return {
      id: input.id,
      kind: input.kind,
      mimeType: input.mimeType,
      fileName: input.fileName,
      sizeBytes: input.sizeBytes,
      expiresAt: new Date(input.expiresAt).toISOString(),
    };
  }

  getMediaUploads(ids: string[], xUserId: string): StoredMediaUpload[] {
    if (ids.length === 0) return [];
    if (new Set(ids).size !== ids.length) {
      throw new AppError(400, "BAD_REQUEST", "Each attachment may only be included once.");
    }
    const placeholders = ids.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `SELECT id, x_media_id, media_key, kind, mime_type, file_name, size_bytes, expires_at
         FROM media_uploads
         WHERE id IN (${placeholders}) AND x_user_id = ? AND consumed_at IS NULL AND expires_at > ?`,
      )
      .all(...ids, xUserId, Date.now()) as MediaUploadRow[];
    const byId = new Map(rows.map((row) => [row.id, row]));
    if (rows.length !== ids.length) {
      throw new AppError(400, "BAD_REQUEST", "One or more attachments expired or do not belong to this X account. Upload them again.");
    }
    return ids.map((id) => {
      const row = byId.get(id)!;
      return {
        id: row.id,
        xMediaId: row.x_media_id,
        mediaKey: row.media_key,
        kind: row.kind,
        mimeType: row.mime_type,
        fileName: row.file_name,
        sizeBytes: row.size_bytes,
        expiresAt: new Date(row.expires_at).toISOString(),
      };
    });
  }

  completeOperation(clientRequestId: string, post: XPost, mediaUploadIds: string[] = []): void {
    this.db.transaction(() => {
      this.savePost(post, "own");
      this.db
        .prepare(
          `UPDATE post_operations SET state = 'success', resulting_post_id = ?, sanitized_error_code = NULL,
           updated_at = ? WHERE client_request_id = ?`,
        )
        .run(post.id, Date.now(), clientRequestId);
      if (mediaUploadIds.length > 0) {
        const placeholders = mediaUploadIds.map(() => "?").join(",");
        this.db.prepare(`DELETE FROM media_uploads WHERE id IN (${placeholders})`).run(...mediaUploadIds);
      }
    })();
  }

  failOperation(clientRequestId: string, code: string): void {
    this.db
      .prepare(
        `UPDATE post_operations SET state = 'failure', sanitized_error_code = ?, updated_at = ?
         WHERE client_request_id = ?`,
      )
      .run(code, Date.now(), clientRequestId);
  }

  deleteExpiredData(): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM media_uploads WHERE expires_at <= ?").run(Date.now());
      this.db.prepare("DELETE FROM post_access WHERE expires_at IS NOT NULL AND expires_at <= ?").run(Date.now());
      this.db.prepare("DELETE FROM x_posts WHERE id NOT IN (SELECT post_id FROM post_access)").run();
      this.db.prepare("DELETE FROM x_users WHERE id NOT IN (SELECT author_id FROM x_posts) AND id NOT IN (SELECT x_user_id FROM x_accounts)").run();
      this.db.prepare("DELETE FROM oauth_transactions WHERE expires_at <= ?").run(Date.now());
    })();
  }

  private saveUser(user: XUser, now: number): void {
    this.db
      .prepare(
        `INSERT INTO x_users (id, username, display_name, avatar_url, is_protected, is_verified, cached_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           username = excluded.username, display_name = excluded.display_name,
           avatar_url = excluded.avatar_url, is_protected = excluded.is_protected,
           is_verified = excluded.is_verified, cached_at = excluded.cached_at`,
      )
      .run(user.id, user.username, user.name, user.profileImageUrl, Number(user.protected), Number(user.verified), now);
  }

  private mapPost(row: PostRow): XPost {
    const connected = this.connectedUser();
    return {
      id: row.id,
      text: row.text,
      author: {
        id: row.author_id,
        username: row.username,
        name: row.display_name,
        profileImageUrl: row.avatar_url,
        protected: Boolean(row.is_protected),
        verified: Boolean(row.is_verified),
      },
      createdAt: new Date(row.created_at).toISOString(),
      conversationId: row.conversation_id,
      inReplyToUserId: row.in_reply_to_user_id,
      references: parseJson(row.references_json, []),
      entities: parseJson(row.entities_json, {}),
      media: parseJson(row.media_json, []),
      accessReasons: (row.access_reasons?.split(",") ?? []) as PostAccessReason[],
      url: `https://x.com/${encodeURIComponent(row.username)}/status/${row.id}`,
      ownedByConnectedAccount: connected?.id === row.author_id,
    };
  }

  private mapInteraction(row: InteractionRow): Interaction {
    return {
      post: this.mapPost(row),
      kind: row.kind,
      parent: row.parent_post_id ? this.getPost(row.parent_post_id) : null,
      firstSeenAt: new Date(row.first_seen_at).toISOString(),
      readAt: iso(row.read_at),
    };
  }

  private encodeCursor(time: number, id: string): string {
    return Buffer.from(JSON.stringify({ time, id })).toString("base64url");
  }

  private decodeCursor(cursor: string | undefined): { time: number; id: string } | null {
    if (!cursor) return null;
    try {
      const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { time: number; id: string };
      if (!Number.isFinite(parsed.time) || !/^\d{1,19}$/.test(parsed.id)) throw new Error("invalid cursor");
      return parsed;
    } catch {
      throw new AppError(400, "BAD_REQUEST", "The inbox cursor is invalid.");
    }
  }
}
