/* A reachable candidate with a wrong scoring rule must not be promoted. */
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { Client } = require("pg");
const { start } = require("./stack.cjs");
const { gate } = require("./gate.cjs");
const { call, logins } = require("./client.cjs");
const digest = (dir) => {
  const h = createHash("sha256");
  for (const f of fs.readdirSync(dir, { recursive: true }).sort()) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isFile()) h.update(String(f)).update(fs.readFileSync(p));
  }
  return "sha256:" + h.digest("hex");
};
(async () => {
  const good = path.resolve("dist"),
    bad = path.resolve(".local/candidate");
  fs.rmSync(bad, { recursive: true, force: true });
  fs.cpSync(good, bad, { recursive: true });
  const file = path.join(bad, "domain/rules.js");
  const text = fs.readFileSync(file, "utf8");
  const wrong = text.replace(
    "const position = 2 * iris + echo;",
    "const position = iris + 2 * echo;",
  );
  if (wrong === text) throw Error("The defect was not planted");
  fs.writeFileSync(file, wrong);
  const report = [];
  const stage = async (label, dist, fresh) => {
    const stack = await start({
      base: 9000,
      dir: ".local/release",
      dist,
      fresh,
    });
    const sql = new Client({ connectionString: stack.env.DATABASE_URL });
    await sql.connect();
    const result = await gate(stack.url);
    const t = await logins(stack.url);
    const old = (await call(`${stack.url}/api/dives`, t.keeper)).at(-1);
    const migration = (
      await sql.query("SELECT name FROM migrations ORDER BY id DESC LIMIT 1")
    ).rows[0].name;
    const decisions = (await sql.query("SELECT count(*)::int n FROM decision"))
      .rows[0].n;
    report.push({
      stage: label,
      release: digest(dist),
      ...result,
      databaseVersion: migration,
      decisions,
      oldestDiveStillReads: (
        await call(`${stack.url}/api/dive/${old.id}`, t.iris)
      ).phase,
    });
    await sql.end();
    await stack.stop();
  };
  await stage("current release", good, true);
  await stage("candidate", bad, false);
  await stage("rolled back to current release", good, false);
  fs.writeFileSync(
    "evidence/release-drill.json",
    JSON.stringify(report, null, 1) + "\n",
  );
  console.log(
    JSON.stringify(
      report.map((r) => [
        r.stage,
        r.promote,
        r.checks.filter((c) => !c.pass),
        r.databaseVersion,
        r.decisions,
      ]),
      null,
      1,
    ),
  );
  if (report.map((r) => r.promote).join() !== "true,false,true")
    process.exitCode = 1;
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
