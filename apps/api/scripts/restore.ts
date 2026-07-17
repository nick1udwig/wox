import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { loadConfig } from "../src/config";

const config = loadConfig();
const sourceArgument = process.argv[2];
if (!sourceArgument || !process.argv.includes("--confirm")) {
  throw new Error("Usage: pnpm restore /path/to/backup.sqlite --confirm (stop wox first)");
}
if (config.databasePath === ":memory:") throw new Error("Cannot restore into an in-memory database");
const source = path.resolve(sourceArgument);
const destination = path.resolve(config.databasePath);
const check = new Database(source, { readonly: true, fileMustExist: true });
try {
  const result = check.pragma("integrity_check", { simple: true });
  if (result !== "ok") throw new Error(`Backup integrity check failed: ${String(result)}`);
} finally {
  check.close();
}
fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
const temporary = `${destination}.restore-${process.pid}`;
fs.copyFileSync(source, temporary, fs.constants.COPYFILE_EXCL);
fs.chmodSync(temporary, 0o600);
for (const suffix of ["-shm", "-wal"]) fs.rmSync(`${destination}${suffix}`, { force: true });
fs.renameSync(temporary, destination);
process.stdout.write(`Restored ${source} to ${destination}. Start wox and verify /api/health.\n`);
