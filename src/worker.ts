import "reflect-metadata";
import { startTracing, metrics, traced } from "./telemetry";
startTracing("lucid-worker");
import { createServer } from "node:http";
import { hostname } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { register } from "prom-client";
import { redis } from "./cache";
import { connect, db } from "./database";
import { Correction, reinterpret } from "./domain/corrections";
import { claim, runJob } from "./jobs";

const STREAM = "lucid:dispatch";
const GROUP = "loom";
const me = process.env.NODE_NAME || `${hostname()}-${process.pid}`;
const RETRIES = 5;
const log = (o: object) => console.log(JSON.stringify({ worker: me, ...o }));
let stopping = false;

/** Fault points for the interruption exhibits; inert unless FAULTS=yes. */
async function fault(point: string) {
  if (process.env.FAULTS !== "yes") return;
  const v = await redis.getDel(`lucid:fault:${point}`);
  if (!v) return;
  log({ event: "fault", point, action: v });
  if (v === "crash") process.exit(70);
  await sleep(Number(v));
}
async function ensureGroup() {
  await redis
    .xGroupCreate(STREAM, GROUP, "0", { MKSTREAM: true })
    .catch((e) => {
      if (!String(e).includes("BUSYGROUP")) throw e;
    });
}
/** At-least-once: a crash between XADD and commit sends the row again. */
async function relay() {
  await db.transaction(async (m) => {
    const rows = await m.query(
      `SELECT id, dive, version, interpretation, type, trace FROM outbox
       WHERE NOT sent ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED`,
    );
    if (!rows.length) return;
    for (const r of rows)
      await traced(
        "relay.send",
        { type: r.type },
        async () => {
          await redis.xAdd(STREAM, "*", {
            dive: r.dive,
            version: String(r.version),
            interpretation: String(r.interpretation),
            type: r.type,
            trace: r.trace ?? "",
          });
        },
        r.trace,
      );
    await fault("relay-after-send");
    await m.query("UPDATE outbox SET sent=true WHERE id = ANY($1)", [
      rows.map((r: { id: string }) => r.id),
    ]);
  });
}
type Message = { id: string; message: Record<string, string> };
async function handle({ id, message: j }: Message) {
  await traced(
    "projection.apply",
    { type: j.type ?? "unknown" },
    async () => {
      const version = Number(j.version);
      const seq = Number(j.interpretation);
      const [row] = await db.query(
        `SELECT d.revision, a.canonical, x.snapshot FROM decision x
       JOIN dive d ON d.id=x.dive JOIN atlas a USING (revision)
       WHERE x.dive=$1 AND x.version=$2`,
        [j.dive, version],
      );
      if (!row || j.type !== "score" || !Number.isInteger(seq))
        throw new Error("No such source decision");
      const list: Correction[] = await db.query(
        `SELECT seq, world, "from", "to", tiles, author, reason FROM correction
       WHERE revision=$1 AND world=$2 AND seq <= $3`,
        [row.revision, row.snapshot.world, seq],
      );
      const body = reinterpret(
        JSON.parse(row.canonical),
        list,
        row.snapshot.world,
        row.snapshot.trace,
        seq,
      );
      const inserted = await db.query(
        `INSERT INTO projection (dive, interpretation, version, type, body)
       VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING version`,
        [j.dive, seq, version, j.type, body],
      );
      metrics.projected.inc({
        result: inserted.length ? "applied" : "duplicate",
      });
      await fault("consumer-after-commit");
      await redis.xAck(STREAM, GROUP, id);
    },
    j.trace,
  );
}
async function guarded(m: Message) {
  try {
    await handle(m);
  } catch (e) {
    const [p] = await redis.xPendingRange(STREAM, GROUP, m.id, m.id, 1);
    log({
      event: "projection-failed",
      message: m.id,
      deliveries: p?.deliveriesCounter,
      error: String(e),
    });
    if ((p?.deliveriesCounter ?? 0) < RETRIES) return;
    await db.query(
      "INSERT INTO quarantine (message, body, error) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
      [m.id, m.message, String(e)],
    );
    metrics.projected.inc({ result: "quarantined" });
    await redis.xAck(STREAM, GROUP, m.id);
  }
}
async function consume() {
  const idle = Number(process.env.CLAIM_IDLE_MS || 4000);
  const stale = await redis.xAutoClaim(STREAM, GROUP, me, idle, "0", {
    COUNT: 20,
  });
  for (const m of stale.messages) if (m) await guarded(m as Message);
  const got = (await redis.xReadGroup(
    GROUP,
    me,
    { key: STREAM, id: ">" },
    { COUNT: 20 },
  )) as { messages: Message[] }[] | null;
  for (const s of got ?? []) for (const m of s.messages) await guarded(m);
  return (got?.[0]?.messages.length ?? 0) + stale.messages.length;
}
async function loop(name: string, step: () => Promise<unknown>, pause: number) {
  while (!stopping) {
    let busy = false;
    try {
      if (redis.isReady) busy = Number(await step()) > 0;
    } catch (e) {
      log({ event: "retry", loop: name, error: String(e) });
      if (String(e).includes("NOGROUP")) await ensureGroup().catch(() => {});
      await sleep(500);
    }
    if (!busy) await sleep(pause);
  }
}
async function jobs() {
  const lease = await claim(me);
  if (!lease) return 0;
  const end = await runJob(lease, () => fault("job-after-checkpoint"));
  log({ event: "job", id: lease.id, fence: lease.fence, end });
  return 1;
}
const gauges = {
  backlog: metrics.gauge("lucid_outbox_backlog", "Outbox rows not yet sent"),
  lag: metrics.gauge(
    "lucid_projection_lag",
    "Requested projections not yet durable",
  ),
  age: metrics.gauge(
    "lucid_oldest_pending_seconds",
    "Age of the oldest missing projection",
  ),
  interp: metrics.gauge(
    "lucid_interpretation_lag",
    "Missing projections of corrected interpretations",
  ),
  stalled: metrics.gauge(
    "lucid_stalled_pairs",
    "Beats with one sealed half for over 60 seconds",
  ),
};
async function measure() {
  const [r] = await db.query(`
    SELECT count(*) FILTER (WHERE NOT o.sent)::int backlog, count(*)::int lag,
      count(*) FILTER (WHERE o.interpretation > 0)::int interp,
      coalesce(extract(epoch FROM clock_timestamp() - min(o.created_at)), 0)::float age,
      (SELECT count(*)::int FROM dive WHERE waiting_since < now() - interval '60 seconds') stalled
    FROM outbox o WHERE NOT EXISTS (SELECT 1 FROM projection p WHERE p.dive=o.dive
      AND p.interpretation=o.interpretation AND p.version=o.version AND p.type=o.type)`);
  for (const k of Object.keys(gauges) as (keyof typeof gauges)[])
    gauges[k].set(r[k]);
  return r;
}
async function main() {
  await connect();
  while (!redis.isReady) {
    await redis.connect().catch(() => {});
    if (!redis.isReady) await sleep(500);
  }
  await ensureGroup();
  const port = Number(process.env.METRICS_PORT || 3001);
  createServer((req, res) => {
    void (async () => {
      try {
        // Prometheus 3 refuses a scrape without a content type.
        if (req.url === "/metrics") {
          await measure();
          res.setHeader("Content-Type", register.contentType);
        } else await db.query("SELECT 1");
        res.end(req.url === "/metrics" ? await register.metrics() : "ok");
      } catch {
        res.writeHead(503).end();
      }
    })();
  }).listen(port, process.env.HOST || "127.0.0.1");
  log({ event: "ready", port });
  for (const s of ["SIGTERM", "SIGINT"] as const)
    process.on(s, () => {
      stopping = true;
      setTimeout(() => process.exit(0), 1500);
    });
  await Promise.all([
    loop("relay", relay, 150),
    loop("consume", consume, 100),
    loop("jobs", jobs, 400),
  ]);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
