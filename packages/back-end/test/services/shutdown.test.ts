import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { createInterface } from "node:readline";

it.each([
  [{}, 10000, 5000],
  [{ SHUTDOWN_DRAIN_TIMEOUT_MS: "110000" }, 115000, 110000],
  [{ SHUTDOWN_DRAIN_TIMEOUT_MS: "0" }, 5000, 0],
  [{ SHUTDOWN_DRAIN_TIMEOUT_MS: "2147483648" }, 10000, 5000],
  [
    { SHUTDOWN_DRAIN_TIMEOUT_MS: "110000", APP_KILL_TIMEOUT_MS: "10000" },
    10000,
    8000,
  ],
  [{ APP_KILL_TIMEOUT_MS: "60000" }, 60000, 55000],
  [{ PM2_KILL_TIMEOUT: "60000" }, 60000, 55000],
  [
    { APP_KILL_TIMEOUT_MS: "60000", SHUTDOWN_DRAIN_TIMEOUT_MS: "4000" },
    60000,
    4000,
  ],
  [{ PM2_KILL_TIMEOUT: "4000" }, 4000, 2000],
  [{ APP_KILL_TIMEOUT_MS: "1500", PM2_KILL_TIMEOUT: "4000" }, 1500, 0],
] as const)(
  "coordinates container and server deadlines for %j",
  async (env, kill, drain) => {
    const supervisor = spawn(
      process.execPath,
      [
        path.resolve(__dirname, "../../../../scripts/run-apps.js"),
        path.resolve(__dirname, "fixtures/shutdown.config.cjs"),
      ],
      { env: { ...env }, timeout: 15000 },
    );
    const exit = once(supervisor, "exit");
    const stdout = createInterface({ input: supervisor.stdout });
    const [line] = await Promise.race([once(stdout, "line"), exit]);
    supervisor.kill("SIGTERM");
    expect(await exit).toEqual([0, null]);
    expect(JSON.parse(line)).toEqual([kill, drain]);
  },
  20000,
);
