/*
 * 1. Query plans over generated decisions, before and after an index.
 * 2. Backup, restore into a new cluster with an empty Redis, and comparison.
 */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { Client } = require("pg");
const { start } = require("./stack.cjs");
const { call, logins, perform } = require("./client.cjs");
(async () => {
  const report = {};
  let stack = await start({ base: 8800, dir: ".local/drill", fresh: true });
  const made = await perform(
    JSON.parse(fs.readFileSync("data/canal.json")),
    "keepsake",
    { at: stack.url },
  );
  const view = async (s) => {
    const t = await logins(s.url);
    return {
      view: await call(`${s.url}/api/dive/keepsake`, t.iris),
      earlier: await call(`${s.url}/api/dive/keepsake?beat=2`, t.echo),
      events: await call(`${s.url}/api/dive/keepsake/events`, t.keeper),
    };
  };
  const before = await view(stack);
  const sql = new Client({ connectionString: stack.env.DATABASE_URL });
  await sql.connect();
  const q = (t, v) => sql.query(t, v).then((r) => r.rows);
  await q(`INSERT INTO dive (id, revision, world, channel, kind, phase, version)
    SELECT 'gen-'||g, (SELECT revision FROM dive WHERE id='keepsake'), 'D','iris','rehearsal','Published',8 FROM generate_series(1,2500) g`);
  const insert = (
    from,
  ) => `INSERT INTO decision (dive, version, actor, key, command, snapshot, at)
    SELECT 'gen-'||g, d.version, d.actor, d.key, d.command, d.snapshot, now() - (g || ' minutes')::interval
    FROM decision d, generate_series(${from}, ${from + 1249}) g WHERE d.dive='keepsake'`;
  const time = async (t) => {
    const s = performance.now();
    await q(t);
    return Math.round((performance.now() - s) * 10) / 10;
  };
  const writeBefore = await time(insert(1));
  await q("ANALYZE decision");
  const lookup =
    "EXPLAIN (ANALYZE, BUFFERS) SELECT dive, version FROM decision WHERE at <= now() - interval '600 minutes' ORDER BY at DESC LIMIT 20";
  const plan = async (t) => (await q(t)).map((r) => r["QUERY PLAN"]);
  await plan(lookup);
  const planBefore = await plan(lookup);
  await q("CREATE INDEX decision_at ON decision (at DESC)");
  await q("ANALYZE decision");
  await plan(lookup);
  const planAfter = await plan(lookup);
  const writeAfter = await time(insert(1251));
  report.index = {
    decisions: (await q("SELECT count(*)::int n FROM decision"))[0].n,
    query: lookup,
    planBefore,
    planAfter,
    insert10000Ms: { withoutIndex: writeBefore, withIndex: writeAfter },
    indexBytes: Number(
      (await q("SELECT pg_relation_size('decision_at') b"))[0].b,
    ),
    primaryKeyLookup: await plan(
      "EXPLAIN (ANALYZE, BUFFERS) SELECT snapshot FROM decision WHERE dive='gen-77' AND version=4",
    ),
  };
  await q("DROP INDEX decision_at");
  await sql.end();
  await stack.stop();
  const home = process.env.LUCID_HOME ?? path.join(os.homedir(), "lucid-local");
  const [from, to] = [
    path.join(home, "data-8800"),
    path.join(home, "data-8900"),
  ];
  fs.rmSync(to, { recursive: true, force: true });
  fs.cpSync(from, to, { recursive: true });
  stack = await start({ base: 8900, dir: ".local/restored" });
  const after = await view(stack);
  await stack.stop();
  report.restore = {
    method:
      "cold physical copy of the stopped cluster into a new data directory; new empty Redis",
    dive: "keepsake",
    identical: JSON.stringify(before) === JSON.stringify(after),
    version: made.final.version,
    result: after.view.result,
  };
  fs.writeFileSync(
    "evidence/database-drill.json",
    JSON.stringify(report, null, 1) + "\n",
  );
  console.log(JSON.stringify(report, null, 1));
  if (!report.restore.identical) process.exitCode = 1;
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
