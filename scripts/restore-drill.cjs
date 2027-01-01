/*
 * pg_dump restore on a running Compose project. Plays and publishes a dive,
 * dumps, deletes both volumes, restores into an empty database with an empty
 * Redis, and compares every view. ENV_FILE and PROJECT select the stack.
 */
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const { perform, call, logins, base } = require("./client.cjs");
const compose = (args, input) =>
  execFileSync(
    "docker",
    [
      "compose",
      "-p",
      process.env.PROJECT,
      "--env-file",
      process.env.ENV_FILE,
      ...args,
    ],
    {
      input,
      maxBuffer: 2 ** 28,
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
const views = async (id) => {
  const t = await logins();
  const url = `${base}/api/dive/${id}`;
  return {
    public: await call(url, t.iris),
    earlier: await call(`${url}?beat=2`, t.echo),
    journal: await call(`${url}/events`, t.keeper),
    projections: await call(`${url}/bulletins`, t.keeper),
  };
};
(async () => {
  const id = `keepsake-${Date.now()}`;
  await perform(JSON.parse(fs.readFileSync("data/canal.json")), id);
  for (let i = 0; i < 50 && (await views(id)).projections.length < 8; i++)
    await new Promise((r) => setTimeout(r, 200));
  const before = await views(id);
  const dump = compose([
    "exec",
    "-T",
    "db",
    "pg_dump",
    "-U",
    "lucid",
    "-Fc",
    "lucid",
  ]);
  compose(["down", "-v"]);
  compose(["up", "-d", "--no-build", "--wait", "db"]);
  compose(
    [
      "exec",
      "-T",
      "db",
      "pg_restore",
      "-U",
      "lucid",
      "-d",
      "lucid",
      "--exit-on-error",
    ],
    dump,
  );
  compose(["up", "-d", "--no-build", "--wait", "--wait-timeout", "150"]);
  // The restart closed this process's pooled connections; wait for a fresh one.
  for (let i = 0; i < 60; i++) {
    if (
      await call(`${base}/ready`).then(
        () => true,
        () => false,
      )
    )
      break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const after = await views(id);
  const report = {
    ranAt: new Date().toISOString(),
    method: "pg_dump -Fc, both volumes deleted, pg_restore, empty Redis",
    dumpBytes: dump.length,
    dive: id,
    score: after.public.result.final,
    identical: JSON.stringify(before) === JSON.stringify(after),
  };
  fs.writeFileSync(
    "evidence/restore-drill.json",
    JSON.stringify(report, null, 1) + "\n",
  );
  console.log(JSON.stringify(report));
  process.exitCode = report.identical ? 0 : 1;
})();
