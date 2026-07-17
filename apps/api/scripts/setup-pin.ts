import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { loadConfig } from "../src/config";
import { openDatabase } from "../src/db/client";
import { parsePipedPin } from "../src/security/pin-input";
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
    let pin: string;
    let confirmation: string;
    if (fromEnvironment) {
      pin = fromEnvironment;
      confirmation = fromEnvironment;
    } else if (!stdin.isTTY) {
      stdin.setEncoding("utf8");
      let pipedInput = "";
      for await (const chunk of stdin) pipedInput += chunk;
      ({ pin, confirmation } = parsePipedPin(pipedInput));
    } else {
      const reader = createInterface({ input: stdin, output: stdout });
      try {
        pin = await reader.question("New PIN (input is visible): ");
        confirmation = await reader.question("Confirm PIN: ");
      } finally {
        reader.close();
      }
    }
    if (pin !== confirmation) throw new Error("PINs do not match");
    await sessions.setInitialPin(pin);
    process.stdout.write("PIN configured. WOX_NEW_PIN was not stored.\n");
  }
} finally {
  database.close();
}
