import { SHUTDOWN_DRAIN_TIMEOUT_MS } from "back-end/src/util/secrets";

process.on("SIGTERM", () => process.exit(0));
process.stdout.write(
  JSON.stringify([
    Number(process.env.APP_KILL_TIMEOUT_MS),
    SHUTDOWN_DRAIN_TIMEOUT_MS,
  ]) + "\n",
);
setInterval(() => {}, 10000);
