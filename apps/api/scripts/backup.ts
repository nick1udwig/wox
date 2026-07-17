import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { loadConfig } from "../src/config";

const config = loadConfig();
if (config.databasePath === ":memory:") throw new Error("An in-memory database cannot be backed up");
const destinationDirectory = path.resolve(process.argv[2] ?? "./backups");
fs.mkdirSync(destinationDirectory, { recursive: true, mode: 0o700 });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const destination = path.join(destinationDirectory, `wox-${stamp}.sqlite`);
const database = new Database(config.databasePath, { readonly: true, fileMustExist: true });
try {
  await database.backup(destination);
  fs.chmodSync(destination, 0o600);
  process.stdout.write(`${destination}\n`);
} finally {
  database.close();
}

