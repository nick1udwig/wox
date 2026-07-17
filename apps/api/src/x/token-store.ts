import type Database from "better-sqlite3";
import { OAuth2, type OAuth2Token } from "@xdevplatform/xdk";
import type { XUser } from "@wox/contracts";
import type { AppConfig } from "../config";
import { AppError, sanitizeXError } from "../errors";
import { decryptSecret, encryptSecret } from "../security/crypto";
import { withXRequestTimeout } from "./request-timeout";

interface AccountRow {
  x_user_id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  access_token_ciphertext: string;
  refresh_token_ciphertext: string | null;
  token_expires_at: number | null;
  granted_scopes: string;
  connection_state: "connected" | "reauthorization-required";
  is_protected: number;
  is_verified: number;
}

export interface StoredAccount {
  user: XUser;
  state: "connected" | "reauthorization-required";
  scopes: string[];
}

export class XTokenStore {
  private refreshInFlight: Promise<string> | null = null;

  constructor(
    private readonly db: Database.Database,
    private readonly config: AppConfig,
  ) {}

  getAccount(): StoredAccount | null {
    const row = this.accountRow();
    if (!row) return null;
    return {
      user: {
        id: row.x_user_id,
        username: row.username,
        name: row.display_name,
        profileImageUrl: row.avatar_url,
        protected: Boolean(row.is_protected),
        verified: Boolean(row.is_verified),
      },
      state: row.connection_state,
      scopes: row.granted_scopes.split(" ").filter(Boolean),
    };
  }

  saveAccount(user: XUser, token: OAuth2Token): void {
    const now = Date.now();
    const previousUserId = this.accountRow()?.x_user_id ?? null;
    const access = encryptSecret(token.access_token, this.config.tokenKey, "x-access-token");
    const refresh = token.refresh_token
      ? encryptSecret(token.refresh_token, this.config.tokenKey, "x-refresh-token")
      : null;
    const expiresAt = now + token.expires_in * 1000;
    this.db.transaction(() => {
      if (previousUserId && previousUserId !== user.id) {
        // A different account must never inherit the former account's Inbox,
        // explicit lookups, reply permissions, or synchronization cursor.
        this.db.prepare("DELETE FROM interactions").run();
        this.db.prepare("DELETE FROM post_access").run();
        this.db.prepare("DELETE FROM post_operations").run();
        this.db.prepare("DELETE FROM x_posts").run();
        this.db.prepare("DELETE FROM activity_events").run();
        this.db.prepare("DELETE FROM x_users").run();
        this.db
          .prepare(
            `UPDATE sync_state SET newest_post_id = NULL, pagination_token = NULL,
             last_successful_sync_at = NULL, last_stream_event_at = NULL,
             last_error_code = NULL, stream_connected = 0, state = 'idle' WHERE id = 1`,
          )
          .run();
      }
      this.db.prepare("DELETE FROM x_accounts WHERE x_user_id <> ?").run(user.id);
      this.db
        .prepare(
          `INSERT INTO x_accounts (
             x_user_id, username, display_name, avatar_url, access_token_ciphertext,
             refresh_token_ciphertext, token_expires_at, granted_scopes, connection_state, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'connected', ?, ?)
           ON CONFLICT(x_user_id) DO UPDATE SET
             username = excluded.username,
             display_name = excluded.display_name,
             avatar_url = excluded.avatar_url,
             access_token_ciphertext = excluded.access_token_ciphertext,
             refresh_token_ciphertext = COALESCE(excluded.refresh_token_ciphertext, x_accounts.refresh_token_ciphertext),
             token_expires_at = excluded.token_expires_at,
             granted_scopes = excluded.granted_scopes,
             connection_state = 'connected',
             updated_at = excluded.updated_at`,
        )
        .run(
          user.id,
          user.username,
          user.name,
          user.profileImageUrl,
          access,
          refresh,
          expiresAt,
          token.scope ?? "tweet.read users.read tweet.write media.write offline.access",
          now,
          now,
        );
      this.db
        .prepare(
          `INSERT INTO x_users (id, username, display_name, avatar_url, is_protected, is_verified, cached_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET username = excluded.username, display_name = excluded.display_name,
             avatar_url = excluded.avatar_url, is_protected = excluded.is_protected,
             is_verified = excluded.is_verified, cached_at = excluded.cached_at`,
        )
        .run(user.id, user.username, user.name, user.profileImageUrl, Number(user.protected), Number(user.verified), now);
    })();
  }

  saveFixtureAccount(user: XUser): void {
    this.saveAccount(user, {
      access_token: "fixture-access-token",
      refresh_token: "fixture-refresh-token",
      expires_in: 31_536_000,
      token_type: "bearer",
      scope: "tweet.read users.read tweet.write media.write offline.access",
    });
  }

  async getAccessToken(): Promise<string> {
    const row = this.accountRow();
    if (!row) throw new AppError(409, "X_NOT_CONNECTED", "Connect an X account first.");
    if (row.connection_state === "reauthorization-required") {
      throw new AppError(401, "X_REAUTHORIZATION_REQUIRED", "Reconnect the X account to continue.");
    }
    if (!row.token_expires_at || row.token_expires_at > Date.now() + 60_000) {
      return decryptSecret(row.access_token_ciphertext, this.config.tokenKey, "x-access-token");
    }
    if (!this.refreshInFlight) {
      this.refreshInFlight = this.refresh(row).finally(() => {
        this.refreshInFlight = null;
      });
    }
    return this.refreshInFlight;
  }

  markReauthorizationRequired(): void {
    this.db
      .prepare("UPDATE x_accounts SET connection_state = 'reauthorization-required', updated_at = ?")
      .run(Date.now());
  }

  disconnect(): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM x_accounts").run();
      this.db.prepare("DELETE FROM interactions").run();
      this.db.prepare("DELETE FROM post_access").run();
      this.db.prepare("DELETE FROM post_operations").run();
      this.db.prepare("DELETE FROM x_posts").run();
      this.db.prepare("DELETE FROM activity_events").run();
      this.db.prepare("DELETE FROM x_users").run();
      this.db.prepare("DELETE FROM oauth_transactions").run();
      this.db
        .prepare(
          `UPDATE sync_state SET newest_post_id = NULL, pagination_token = NULL,
           last_successful_sync_at = NULL, last_stream_event_at = NULL,
           last_error_code = NULL, stream_connected = 0, state = 'idle' WHERE id = 1`,
        )
        .run();
    })();
  }

  private accountRow(): AccountRow | undefined {
    return this.db
      .prepare(
        `SELECT a.*, COALESCE(u.is_protected, 0) AS is_protected,
         COALESCE(u.is_verified, 0) AS is_verified
         FROM x_accounts a LEFT JOIN x_users u ON u.id = a.x_user_id LIMIT 1`,
      )
      .get() as AccountRow | undefined;
  }

  private async refresh(row: AccountRow): Promise<string> {
    if (!row.refresh_token_ciphertext || !this.config.xClientId) {
      this.markReauthorizationRequired();
      throw new AppError(401, "X_REAUTHORIZATION_REQUIRED", "Reconnect the X account to continue.");
    }
    try {
      const oauth = new OAuth2({
        clientId: this.config.xClientId,
        ...(this.config.xClientSecret ? { clientSecret: this.config.xClientSecret } : {}),
        redirectUri: this.config.xRedirectUri,
        scope: ["tweet.read", "users.read", "tweet.write", "media.write", "offline.access"],
      });
      const oldRefresh = decryptSecret(row.refresh_token_ciphertext, this.config.tokenKey, "x-refresh-token");
      const token = await withXRequestTimeout(oauth.refreshToken(oldRefresh));
      const accessCiphertext = encryptSecret(token.access_token, this.config.tokenKey, "x-access-token");
      const refreshCiphertext = token.refresh_token
        ? encryptSecret(token.refresh_token, this.config.tokenKey, "x-refresh-token")
        : row.refresh_token_ciphertext;
      this.db
        .prepare(
          `UPDATE x_accounts SET access_token_ciphertext = ?, refresh_token_ciphertext = ?,
           token_expires_at = ?, granted_scopes = COALESCE(?, granted_scopes),
           connection_state = 'connected', updated_at = ? WHERE x_user_id = ?`,
        )
        .run(
          accessCiphertext,
          refreshCiphertext,
          Date.now() + token.expires_in * 1000,
          token.scope ?? null,
          Date.now(),
          row.x_user_id,
        );
      return token.access_token;
    } catch (error) {
      const sanitized = sanitizeXError(error);
      if (sanitized.code === "X_REAUTHORIZATION_REQUIRED") this.markReauthorizationRequired();
      throw sanitized;
    }
  }
}
