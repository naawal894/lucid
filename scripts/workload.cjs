/*
 * Seeded workload: 100 warm-up reads, then 1,500 measured requests from 30
 * clients. Runs healthy, then repeats while losing a replica and the workers.
 * node scripts/workload.cjs    writes evidence/workload-*.json and a summary
 */
const fs = require("node:fs");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { start, wait } = require("./stack.cjs");
const { raw, call, logins } = require("./client.cjs");
const { random } = require("../dist/domain/generate");
const SEED = 20270101;
const PAIRS = 150;
const p95 = (a) => [...a].sort((x, y) => x - y)[Math.ceil(0.95 * a.length) - 1];
const round = (x) => Math.round(x * 10) / 10;
async function alerts(stack) {
  // Same expressions and thresholds as ops/alerts.yml, sampled directly.
  const up = async (u) =>
    fetch(u, { signal: AbortSignal.timeout(900) }).then(
      (r) => r.ok,
      () => false,
    );
  const firing = [];
  for (const [n, u] of [
    ["east", stack.east],
    ["west", stack.west],
  ])
    if (!(await up(`${u}/health`))) firing.push(`LucidInstanceDown ${n}`);
  const alive = [];
  for (const w of stack.workers) if (await up(`${w}/`)) alive.push(w);
  if (!alive.length) firing.push("LucidInstanceDown workers");
  return firing;
}
async function experiment(stack, label, broken) {
  const next = random(SEED);
  const tk = await logins(stack.url);
  const sql = new Client({ connectionString: stack.env.DATABASE_URL });
  await sql.connect();
  const id = (i) => `${label}-${i}`;
  await Promise.all(
    Array.from({ length: 15 }, async (_, w) => {
      for (let i = w; i < PAIRS; i += 15)
        await call(`${stack.url}/api/dive/${id(i)}`, tk.keeper, {
          key: "open",
          action: "open",
          version: 0,
          world: "ABCD"[i % 4],
          channel: "iris",
        });
    }),
  );
  const { default: revision } = await call(
    `${stack.url}/api/atlases`,
    tk.keeper,
  );
  for (let i = 0; i < 100; i++)
    await call(`${stack.url}/api/dive/${id(i % PAIRS)}`, tk.iris);
  const jobsList = [];
  const mix = [];
  for (let i = 0; i < 980; i++) {
    const d = Math.floor(next() * PAIRS);
    mix.push({
      kind: "live read",
      role: next() < 0.5 ? "iris" : "echo",
      path: `dive/${id(d)}`,
    });
  }
  for (let i = 0; i < 100; i++)
    mix.push({
      kind: "historical read",
      role: "keeper",
      path: `dive/${id(Math.floor(next() * PAIRS))}?at=1`,
    });
  for (let i = 0; i < 20; i++)
    mix.push({
      kind: "policy job",
      role: "keeper",
      path: "jobs",
      body: { atlas: revision, channel: ["silent", "iris", "echo"][i % 3] },
    });
  for (let i = mix.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [mix[i], mix[j]] = [mix[j], mix[i]];
  }
  // Each pair is one slot that fires both seats together; the retry follows.
  const slots = mix.map((m) => [m]);
  for (let i = 0; i < PAIRS; i++) {
    const choose = (seat) => ({
      kind: "choice",
      role: seat,
      path: `dive/${id(i)}`,
      body: { key: `c-${seat}`, action: "choose", seat, beat: 1, bit: 0 },
    });
    slots.splice(Math.floor(next() * slots.length), 0, [
      choose("iris"),
      choose("echo"),
      ...(i < 100 ? [{ ...choose("iris"), kind: "retry", after: true }] : []),
    ]);
  }
  const samples = [];
  const timeline = [];
  const begun = performance.now();
  const clock = () => round(performance.now() - begun);
  const note = (event, extra) =>
    timeline.push({ ms: clock(), event, ...extra });
  const send = async (r, client) => {
    const t = performance.now();
    const at = clock();
    let status = 0,
      attempts = 0,
      body;
    // A client repeats an unanswered request with the same key, as browsers do.
    while (attempts++ < 3) {
      try {
        const x = await raw(`${stack.url}/api/${r.path}`, tk[r.role], r.body);
        status = x.status;
        body = x.data;
        if (status !== 502) break;
      } catch {
        status = 0;
      }
      await wait(100);
    }
    if (r.kind === "policy job" && status === 201) jobsList.push(body.id);
    samples.push({
      client,
      kind: r.kind,
      at,
      ms: round(performance.now() - t),
      status,
      attempts,
    });
  };
  let cursor = 0;
  const clients = Array.from({ length: 30 }, async (_, c) => {
    while (cursor < slots.length) {
      const slot = slots[cursor++];
      await Promise.all(slot.filter((r) => !r.after).map((r) => send(r, c)));
      for (const r of slot.filter((x) => x.after)) await send(r, c);
      await wait(150 + next() * 150);
    }
  });
  const faults =
    broken &&
    (async () => {
      await wait(1500);
      await stack.kill("east");
      note("API replica east killed", { alerts: await alerts(stack) });
      await wait(1500);
      await Promise.all(["loom-1", "loom-2"].map(stack.kill));
      note("workers stopped", { alerts: await alerts(stack) });
      await wait(3000);
      const {
        rows: [l],
      } = await sql.query(
        "SELECT count(*)::int missing, coalesce(extract(epoch FROM clock_timestamp()-min(created_at)),0)::float age FROM outbox o WHERE NOT EXISTS (SELECT 1 FROM projection p WHERE (p.dive,p.interpretation,p.version,p.type)=(o.dive,o.interpretation,o.version,o.type))",
      );
      note("publication delay measured", {
        missing: l.missing,
        oldestSeconds: round(l.age),
        alert:
          l.age > 2 ? "LucidPublicationDelay (2 s drill threshold)" : "none",
      });
      await stack.restart("east");
      note("east restored");
      await Promise.all(["loom-1", "loom-2"].map(stack.restart));
      note("workers restored", { alerts: await alerts(stack) });
    })();
  await Promise.all(clients);
  note("requests finished");
  await faults;
  const missing = async () =>
    (
      await sql.query(
        "SELECT count(*)::int n FROM outbox o WHERE dive LIKE $1 AND NOT EXISTS (SELECT 1 FROM projection p WHERE (p.dive,p.interpretation,p.version,p.type)=(o.dive,o.interpretation,o.version,o.type))",
        [label + "-%"],
      )
    ).rows[0].n;
  for (let i = 0; i < 200 && (await missing()); i++) await wait(100);
  note("projections complete");
  let jobs;
  for (let i = 0; i < 200; i++) {
    jobs = (
      await sql.query(
        "SELECT status, count(*)::int n FROM job WHERE id = ANY($1) GROUP BY 1",
        [jobsList],
      )
    ).rows;
    if (jobs.every((j) => j.status === "done")) break;
    await wait(100);
  }
  note("policy jobs complete");
  const count = async (q) => (await sql.query(q, [label + "-%"])).rows[0].n;
  const reconciliation = {
    decisions: await count(
      "SELECT count(*)::int n FROM decision WHERE dive LIKE $1",
    ),
    choices: await count(
      "SELECT count(*)::int n FROM choice WHERE dive LIKE $1",
    ),
    completedPairs: await count(
      "SELECT count(*)::int n FROM (SELECT 1 FROM choice WHERE dive LIKE $1 GROUP BY dive, beat HAVING count(*)=2) x",
    ),
    receipts: await count(
      "SELECT count(*)::int n FROM receipt WHERE dive LIKE $1",
    ),
    projections: await count(
      "SELECT count(*)::int n FROM projection WHERE dive LIKE $1",
    ),
    missingProjections: await missing(),
    jobs,
  };
  await sql.end();
  const good = (s) => s.status >= 200 && s.status < 300;
  const kinds = Object.fromEntries(
    [...new Set(samples.map((s) => s.kind))].map((k) => {
      const all = samples.filter((s) => s.kind === k);
      const ok = all.filter(good).map((s) => s.ms);
      return [
        k,
        {
          requests: all.length,
          succeeded: ok.length,
          p50: [...ok].sort((a, b) => a - b)[Math.ceil(ok.length / 2) - 1],
          p95: p95(ok),
          max: Math.max(...ok),
        },
      ];
    }),
  );
  const summary = {
    label,
    seed: SEED,
    measured: samples.length,
    warmup: 100,
    clients: 30,
    kinds,
    timeouts: samples.filter((s) => s.status === 0).length,
    deliberateConflicts: samples.filter((s) => s.status === 409).length,
    unexpectedFailures: samples.filter((s) => !good(s) && s.status !== 409)
      .length,
    neededResend: samples.filter((s) => s.attempts > 1).length,
    reconciliation,
    timeline,
  };
  fs.writeFileSync(
    `evidence/workload-${label}.json`,
    JSON.stringify({ summary, samples }) + "\n",
  );
  return summary;
}
async function separate(stack) {
  // Cost of serving the next cue, idle and while guarantees are calculated.
  const tk = await logins(stack.url);
  const list = (await call(`${stack.url}/api/atlases`, tk.keeper)).items;
  const tidal = list.find((a) => a.title.includes("Tide")).revision;
  const reads = async (n) => {
    const t = [];
    for (let i = 0; i < n; i++) {
      const s = performance.now();
      await call(`${stack.url}/api/dive/healthy-1`, tk.iris);
      t.push(performance.now() - s);
    }
    return round(p95(t));
  };
  const idle = await reads(100);
  let on = true;
  const solves = [];
  const load = Promise.all(
    [0, 1].map(async () => {
      while (on) {
        const s = performance.now();
        await call(
          `${stack.url}/api/atlases/${tidal}/compare?underwater=1`,
          tk.keeper,
        );
        solves.push(performance.now() - s);
      }
    }),
  );
  const busy = await reads(200);
  on = false;
  await load;
  return {
    cueP95IdleMs: idle,
    cueP95WhileSolvingMs: busy,
    guaranteeMedianMs: round(
      solves.sort((a, b) => a - b)[Math.floor(solves.length / 2)],
    ),
    guaranteesCalculated: solves.length,
  };
}
(async () => {
  const stack = await start({
    base: 8700,
    dir: ".local/workload",
    fresh: true,
  });
  try {
    const healthy = await experiment(stack, "healthy", false);
    const cost = await separate(stack);
    const broken = await experiment(stack, "broken", true);
    const report = {
      hardware: {
        cpu: os.cpus()[0].model,
        threads: os.cpus().length,
        memoryGiB: Math.round(os.totalmem() / 2 ** 30),
        os: os.version(),
        node: process.version,
      },
      healthy,
      broken,
      cost,
    };
    fs.writeFileSync(
      "evidence/workload-summary.json",
      JSON.stringify(report, null, 1) + "\n",
    );
    console.log(JSON.stringify(report, null, 1));
  } finally {
    await stack.stop();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
