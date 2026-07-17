import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { loadConfig } from "../src/config";
import { openDatabase } from "../src/db/client";
import { SessionService } from "../src/security/sessions";

const config = loadConfig();
const database = openDatabase(config.databasePath);
const sessions = new SessionService(database.sqlite, config.sessionDays);

try {
  if (!sessions.isSetupRequired()) {
    process.stderr.write("A PIN is already configured. Change it from Settings after unlocking.\n");
    process.exitCode = 1;
  } else {
    const fromEnvironment = process.env.WOX_NEW_PIN;
    const reader = fromEnvironment ? null : createInterface({ input: stdin, output: stdout });
    const pin = fromEnvironment ?? (await reader!.question("New PIN (input is visible): "));
    const confirmation = fromEnvironment ?? (await reader!.question("Confirm PIN: "));
    reader?.close();
    if (pin !== confirmation) throw new Error("PINs do not match");
    await sessions.setInitialPin(pin);
    process.stdout.write("PIN configured. WOX_NEW_PIN was not stored.\n");
  }
} finally {
  database.close();
}

