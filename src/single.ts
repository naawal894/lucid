import { spawn } from "node:child_process";
import { join } from "node:path";
/**
 * Runs one API and one worker in one container, for hosts with a single free
 * instance. If either stops, both stop, so the host restarts the pair.
 */
const children = [
  spawn(process.execPath, [join(__dirname, "main.js")], { stdio: "inherit" }),
  spawn(process.execPath, [join(__dirname, "worker.js")], {
    stdio: "inherit",
    env: { ...process.env, HOST: "127.0.0.1", METRICS_PORT: "3001" },
  }),
];
let ending = false;
const end = (code: number) => {
  if (ending) return;
  ending = true;
  for (const c of children) c.kill("SIGTERM");
  setTimeout(() => process.exit(code), 2000);
};
for (const c of children) c.on("exit", (code) => end(code || 1));
for (const s of ["SIGTERM", "SIGINT"] as const) process.on(s, () => end(0));
