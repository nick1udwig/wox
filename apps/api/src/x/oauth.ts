import type Database from "better-sqlite3";
import { OAuth2, generateCodeChallenge, generateCodeVerifier } from "@xdevplatform/xdk";
import type { AppConfig } from "../config";
import { AppError, sanitizeXError } from "../errors";
import { decryptSecret, encryptSecret, randomToken, sha256 } from "../security/crypto";
import { XdkGateway } from "./xdk-gateway";
import { withXRequestTimeout } from "./request-timeout";
import { XTokenStore } from "./token-store";

interface OAuthTransactionRow {
  pkce_verifier_ciphertext: string;
  local_session_id: string;
  expires_at: number;
}

export class XOAuthService {
  constructor(
    private readonly db: Database.Database,
    private readonly config: AppConfig,
    private readonly tokens: XTokenStore,
  ) {}

  async start(sessionId: string): Promise<string> {
    this.db.prepare("DELETE FROM oauth_transactions WHERE expires_at <= ?").run(Date.now());
    const oauth = this.oauthClient();
    const state = randomToken(32);
    const verifier = generateCodeVerifier(96);
    const challenge = await generateCodeChallenge(verifier);
    await oauth.setPkceParameters(verifier, challenge);
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO oauth_transactions
         (state_hash, pkce_verifier_ciphertext, local_session_id, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        sha256(state),
        encryptSecret(verifier, this.config.tokenKey, "oauth-pkce"),
        sessionId,
        now + 10 * 60_000,
        now,
      );
    return oauth.getAuthorizationUrl(state);
  }

  async callback(input: { state: string; code: string; sessionId: string }): Promise<void> {
    const stateHash = sha256(input.state);
    const transaction = this.db
      .prepare("SELECT * FROM oauth_transactions WHERE state_hash = ?")
      .get(stateHash) as OAuthTransactionRow | undefined;
    if (!transaction || transaction.expires_at <= Date.now() || transaction.local_session_id !== input.sessionId) {
      throw new AppError(400, "BAD_REQUEST", "The X authorization attempt is invalid or expired.");
    }
    this.db.prepare("DELETE FROM oauth_transactions WHERE state_hash = ?").run(stateHash);
    try {
      const verifier = decryptSecret(transaction.pkce_verifier_ciphertext, this.config.tokenKey, "oauth-pkce");
      const token = await withXRequestTimeout(this.oauthClient().exchangeCode(input.code, verifier));
      const gateway = new XdkGateway(token.access_token);
      const me = await gateway.getMe();
      this.tokens.saveAccount(me, token);
    } catch (error) {
      throw sanitizeXError(error);
    }
  }

  private oauthClient(): OAuth2 {
    if (!this.config.xClientId) {
      throw new AppError(503, "X_NOT_CONNECTED", "X_CLIENT_ID is not configured.");
    }
    return new OAuth2({
      clientId: this.config.xClientId,
      ...(this.config.xClientSecret ? { clientSecret: this.config.xClientSecret } : {}),
      redirectUri: this.config.xRedirectUri,
      scope: ["tweet.read", "users.read", "tweet.write", "media.write", "offline.access"],
    });
  }
}
