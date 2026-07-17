import fs from "node:fs";
import { openDatabase } from "../src/db/client";
import { SessionService } from "../src/security/sessions";

const databasePath = "/tmp/wox-e2e.sqlite";
for (const suffix of ["", "-shm", "-wal"]) fs.rmSync(`${databasePath}${suffix}`, { force: true });
const database = openDatabase(databasePath);
try {
  const sessions = new SessionService(database.sqlite, 7);
  await sessions.setInitialPin("123456");
  process.stdout.write(`Prepared ${databasePath}\n`);
} finally {
  database.close();
}

