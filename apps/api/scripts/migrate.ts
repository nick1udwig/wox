import { loadConfig } from "../src/config";
import { openDatabase } from "../src/db/client";

const config = loadConfig();
const database = openDatabase(config.databasePath);
database.close();
process.stdout.write(`Migrations applied to ${config.databasePath}\n`);

