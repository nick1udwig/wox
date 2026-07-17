import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema";

export interface WoxDatabase {
  sqlite: Database.Database;
  orm: BetterSQLite3Database<typeof schema>;
  close(): void;
}

export function migrateDatabase(sqlite: Database.Database, migrationsDirectory: string): void {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL
    )
  `);
  const applied = new Set(
    sqlite.prepare("SELECT filename FROM schema_migrations").all().map((row) => (row as { filename: string }).filename),
  );
  const files = fs
    .readdirSync(migrationsDirectory)
    .filter((filename) => filename.endsWith(".sql"))
    .sort();

  for (const filename of files) {
    if (applied.has(filename)) continue;
    const sql = fs.readFileSync(path.join(migrationsDirectory, filename), "utf8");
    sqlite.transaction(() => {
      sqlite.exec(sql);
      sqlite
        .prepare("INSERT OR IGNORE INTO schema_migrations (filename, applied_at) VALUES (?, ?)")
        .run(filename, Date.now());
    })();
  }
}

export function resolveMigrationsDirectory(): string {
  const candidates = [
    path.resolve(process.cwd(), "migrations"),
    path.resolve(process.cwd(), "../../migrations"),
    path.resolve(import.meta.dirname, "../../../../migrations"),
  ];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error("Could not locate the migrations directory");
  return found;
}

export function openDatabase(databasePath: string, migrationsDirectory = resolveMigrationsDirectory()): WoxDatabase {
  const resolvedDatabasePath = databasePath === ":memory:" ? null : path.resolve(databasePath);
  if (databasePath !== ":memory:") {
    fs.mkdirSync(path.dirname(resolvedDatabasePath!), { recursive: true, mode: 0o700 });
  }
  const sqlite = new Database(databasePath);
  if (resolvedDatabasePath) fs.chmodSync(resolvedDatabasePath, 0o600);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");
  migrateDatabase(sqlite, migrationsDirectory);
  return {
    sqlite,
    orm: drizzle(sqlite, { schema }),
    close: () => sqlite.close(),
  };
}
