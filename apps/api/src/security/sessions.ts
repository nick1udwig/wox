import type Database from "better-sqlite3";
import { AppError } from "../errors";
import { hashPin, verifyPinHash } from "./pin";
import { randomToken, sha256 } from "./crypto";

interface SessionRow {
  id: string;
  expires_at: number;
}

export interface CreatedSession {
  id: string;
  token: string;
  expiresAt: number;
}

export interface AuthenticatedSession {
  id: string;
  expiresAt: number;
}

interface FailureState {
  count: number;
  lastAttemptAt: number;
}

export class SessionService {
  private failures = new Map<string, FailureState>();
  private readonly installationFailureKey = "__wox_installation__";

  constructor(
    private readonly db: Database.Database,
    private readonly defaultSessionDays: number,
  ) {}

  isSetupRequired(): boolean {
    const row = this.db.prepare("SELECT pin_hash FROM app_settings WHERE id = 1").get() as { pin_hash: string | null };
    return !row.pin_hash;
  }

  async setInitialPin(pin: string): Promise<void> {
    if (!this.isSetupRequired()) {
      throw new AppError(409, "CONFLICT", "A PIN has already been configured.");
    }
    const encoded = await hashPin(pin);
    this.db.prepare("UPDATE app_settings SET pin_hash = ?, updated_at = ? WHERE id = 1").run(encoded, Date.now());
  }

  async changePin(currentPin: string, newPin: string, currentSessionId: string): Promise<void> {
    const row = this.db.prepare("SELECT pin_hash FROM app_settings WHERE id = 1").get() as { pin_hash: string | null };
    if (!row.pin_hash || !(await verifyPinHash(row.pin_hash, currentPin))) {
      throw new AppError(401, "UNAUTHORIZED", "The current PIN is incorrect.");
    }
    const encoded = await hashPin(newPin);
    this.db.transaction(() => {
      this.db.prepare("UPDATE app_settings SET pin_hash = ?, updated_at = ? WHERE id = 1").run(encoded, Date.now());
      this.db.prepare("DELETE FROM local_sessions WHERE id <> ?").run(currentSessionId);
    })();
  }

  async unlock(pin: string, failureKey: string): Promise<CreatedSession> {
    const settings = this.db
      .prepare("SELECT pin_hash, session_lifetime_days FROM app_settings WHERE id = 1")
      .get() as { pin_hash: string | null; session_lifetime_days: number };
    if (!settings.pin_hash) throw new AppError(503, "FORBIDDEN", "Complete the local PIN setup first.");

    const failure = this.failures.get(failureKey);
    const installationFailure = this.failures.get(this.installationFailureKey);
    let longestRemaining = 0;
    for (const candidate of [failure, installationFailure]) {
      if (!candidate || candidate.count < 3) continue;
      const delayMs = Math.min(15_000, 500 * 2 ** (candidate.count - 3));
      longestRemaining = Math.max(longestRemaining, delayMs - (Date.now() - candidate.lastAttemptAt));
    }
    if (longestRemaining > 0) {
      throw new AppError(429, "RATE_LIMITED", "Too many failed unlock attempts.", Math.ceil(longestRemaining / 1000));
    }

    if (!(await verifyPinHash(settings.pin_hash, pin))) {
      const now = Date.now();
      this.failures.set(failureKey, { count: (failure?.count ?? 0) + 1, lastAttemptAt: now });
      this.failures.set(this.installationFailureKey, {
        count: (installationFailure?.count ?? 0) + 1,
        lastAttemptAt: now,
      });
      throw new AppError(401, "UNAUTHORIZED", "The PIN is incorrect.");
    }

    this.failures.clear();
    this.purgeExpired();
    const id = randomToken(18);
    const token = randomToken(32);
    const now = Date.now();
    const days = settings.session_lifetime_days || this.defaultSessionDays;
    const expiresAt = now + days * 86_400_000;
    this.db
      .prepare(
        "INSERT INTO local_sessions (id, token_hash, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(id, sha256(token), now, now, expiresAt);
    return { id, token, expiresAt };
  }

  authenticate(token: string | undefined): AuthenticatedSession | null {
    if (!token) return null;
    const row = this.db
      .prepare("SELECT id, expires_at FROM local_sessions WHERE token_hash = ? AND expires_at > ?")
      .get(sha256(token), Date.now()) as SessionRow | undefined;
    if (!row) return null;
    this.db.prepare("UPDATE local_sessions SET last_seen_at = ? WHERE id = ?").run(Date.now(), row.id);
    return { id: row.id, expiresAt: row.expires_at };
  }

  lock(token: string | undefined): void {
    if (token) this.db.prepare("DELETE FROM local_sessions WHERE token_hash = ?").run(sha256(token));
  }

  purgeExpired(): void {
    const now = Date.now();
    this.db.prepare("DELETE FROM oauth_transactions WHERE expires_at <= ?").run(now);
    this.db.prepare("DELETE FROM local_sessions WHERE expires_at <= ?").run(now);
  }
}
