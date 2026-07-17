import { loadConfig } from "./config";
import { buildApp } from "./server";

const config = loadConfig();
const app = await buildApp({ config });

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "shutting down");
  await app.close();
  process.exit(0);
};

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

try {
  await app.listen({ host: config.host, port: config.port });
  app.log.info({ address: `http://${config.host}:${config.port}` }, "wox is listening");
} catch (error) {
  app.log.error(error);
  process.exit(1);
}

