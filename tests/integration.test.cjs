/* Real PostgreSQL, Redis, two API replicas and two workers. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { createClient } = require("redis");
const { start, wait } = require("../scripts/stack.cjs");
const { raw, call, logins, perform } = require("../scripts/client.cjs");
const { check } = require("../checker/linearize.cjs");
const { replay } = require("../checker/reinterpret.cjs");
const { parseAtlas, MODES } = require("../dist/domain/atlas");
const { search } = require("../dist/domain/search");
const save = (name, data) => {
  fs.mkdirSync("evidence", { recursive: true });
  fs.writeFileSync(
    `evidence/${name}.json`,
    JSON.stringify(data, null, 1) + "\n",
  );
};
const until = async (fn, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(100)) {
    const v = await fn();
    if (v) return v;
  }
  throw Error("Condition not reached: " + fn);
};
let stack, sql, redis, tk;
const lantern = parseAtlas(fs.readFileSync("data/lantern.json"));
const tidal = parseAtlas(fs.readFileSync("data/tidal.json"));
test.before(async () => {
  stack = await start({
    base: 8300,
    dir: ".local/test",
    fresh: true,
    env: { CLAIM_IDLE_MS: "1000" },
  });
  sql = new Client({ connectionString: stack.env.DATABASE_URL });
  await sql.connect();
  redis = createClient({ url: stack.env.REDIS_URL });
  await redis.connect();
  tk = await logins(stack.url);
});
test.after(async () => {
  await sql?.end();
  await redis?.close();
  await stack?.stop();
});
let n = 0;
const name = (p) => `${p}-${++n}`;
const at = (id, where = stack.url) => `${where}/api/dive/${id}`;
const open = (id, body = {}, key = randomUUID()) =>
  raw(at(id), tk.keeper, {
    key,
    action: "open",
    version: 0,
    world: "D",
    channel: "iris",
    ...body,
  });
const pick = (id, seat, beat, bit, o = {}) =>
  raw(at(id, o.where), tk[o.as ?? seat], {
    key: o.key ?? randomUUID(),
    action: "choose",
    seat,
    beat,
    bit,
  });
const publish = async (id) =>
  raw(at(id), tk.keeper, {
    key: randomUUID(),
    action: "publish",
    version: (await call(at(id), tk.keeper)).version,
  });
async function finish(id, pairs) {
  for (const [i, [a, b]] of pairs.entries()) {
    await pick(id, "iris", i + 1, a);
    await pick(id, "echo", i + 1, b);
  }
  return publish(id);
}

test("rehearsals: canal and tide, and reversed arrival", async () => {
  for (const [file, atlas, label] of [
    ["canal", lantern, "lantern"],
    ["tide", tidal, "tidal"],
  ]) {
    const commands = JSON.parse(fs.readFileSync(`data/${file}.json`));
    const swapped = [commands[0]];
    for (let i = 1; i < commands.length - 1; i += 2)
      swapped.push(commands[i + 1], commands[i]);
    swapped.push(commands.at(-1));
    const a = await perform(commands, name(file), {
      at: stack.url,
      atlas: atlas.revision,
      tokens: tk,
    });
    const b = await perform(swapped, name(file), {
      at: stack.url,
      atlas: atlas.revision,
      tokens: tk,
    });
    assert.equal(a.final.phase, "Published");
    assert.deepEqual(a.final.trace, b.final.trace);
    assert.deepEqual(a.final.result, b.final.result);
    assert.notDeepEqual(
      a.events.map((e) => e.actor),
      b.events.map((e) => e.actor),
    );
    save(`rehearsal-${label}`, {
      asSupplied: a,
      reversed: { events: b.events, final: b.final },
    });
  }
});
test("commands: 400, 401, 403 and 409 leave no trace", async () => {
  const id = name("codes");
  assert.equal((await raw(at(id), "nonsense")).status, 401);
  assert.equal(
    (
      await raw(`${stack.url}/login`, null, {
        name: "iris",
        password: "wrong-password",
      })
    ).status,
    401,
  );
  assert.equal((await raw(at("Bad_Name"), tk.keeper)).status, 400);
  assert.equal((await open(id, { world: "Z" })).status, 400);
  assert.equal((await open(id, { seat: "iris" })).status, 400);
  assert.equal((await open(id)).status, 200);
  assert.equal((await open(id)).status, 409);
  assert.equal((await pick(id, "echo", 1, 0, { as: "iris" })).status, 403);
  assert.equal((await pick(id, "iris", 1, 2)).status, 400);
  assert.equal((await pick(id, "iris", 2, 0)).status, 409);
  assert.equal(
    (await raw(at(id), tk.iris, { key: "k", action: "publish", version: 1 }))
      .status,
    403,
  );
  const { rows } = await sql.query(
    "SELECT count(*)::int n FROM decision WHERE dive=$1",
    [id],
  );
  assert.equal(rows[0].n, 1);
});
test("database: history tables refuse updates and deletes", async () => {
  for (const q of [
    "UPDATE decision SET actor='x'",
    "DELETE FROM choice",
    "UPDATE atlas SET title='x'",
  ])
    await assert.rejects(sql.query(q), /append-only/);
});
test("receipts: an identical retry after the dream advances returns the original", async () => {
  const id = name("retry");
  await open(id);
  const key = randomUUID();
  const one = await pick(id, "iris", 1, 0, { key });
  await pick(id, "echo", 1, 0);
  const two = await pick(id, "iris", 1, 0, { key, where: stack.west });
  assert.deepEqual([two.status, two.data], [200, one.data]);
  assert.equal((await pick(id, "iris", 1, 1, { key })).status, 409);
});
test("open: twenty simultaneous openings through two replicas draw once", async () => {
  const id = name("draw");
  const key = randomUUID();
  const body = {
    key,
    action: "open",
    version: 0,
    world: "K",
    atlas: tidal.revision,
    channel: "silent",
    kind: "official",
  };
  const all = await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      raw(
        at(id, i % 2 ? stack.east : stack.west),
        tk.keeper,
        i < 10 ? body : { ...body, key: randomUUID() },
      ),
    ),
  );
  const ok = all.filter((r) => r.status === 200);
  assert.equal(new Set(ok.map((r) => JSON.stringify(r.data.draw))).size, 1);
  assert.ok(all.every((r) => [200, 409].includes(r.status)));
  const again = await raw(at(id), tk.keeper, body);
  if (ok.length === 10) assert.deepEqual(again.data.draw, ok[0].data.draw);
  const view = await call(at(id), tk.iris);
  assert.equal("draw" in view, false);
});
test("official: the prescribed action is enforced and the draw published", async () => {
  for (const [atlas, world, label] of [
    [lantern, "A", "lantern"],
    [tidal, "K", "tidal"],
  ]) {
    const id = name("official");
    const o = await open(id, {
      atlas: atlas.revision,
      world,
      channel: "silent",
      kind: "official",
      testTicket: 0,
    });
    assert.match(o.data.draw.source, /TEST MODE/);
    for (let b = 1; b <= 3; b++)
      for (const seat of ["echo", "iris"]) {
        const v = await call(at(id), tk[seat]);
        assert.equal(v.instruction.history, v.history);
        const wrong = await pick(id, seat, b, 1 - v.instruction.bit);
        assert.equal(wrong.status, 409);
        assert.equal((await pick(id, seat, b, v.instruction.bit)).status, 200);
      }
    await publish(id);
    const d = await call(`${at(id)}/draw`, tk.iris);
    const v = await call(at(id), tk.iris);
    const i = d.certificate.cases.findIndex((c) => c.id === world);
    assert.equal(v.result.final, d.certificate.entries[d.draw.entry].scores[i]);
    save(`official-${label}`, {
      draw: d.draw,
      allocation: d.allocation,
      expected: d.expected,
      guarantee: d.guarantee,
      realisedScores: d.realisedScores,
      realised: v.result.final,
      histories: v.histories,
    });
  }
});
test("race: final pair against publication is linearizable, 12 rounds", async () => {
  const kept = [];
  for (let round = 0; round < 12; round++) {
    const id = name("race");
    const operations = [];
    const go = async (op, actor, args, where, key = op) => {
      const o = {
        op,
        client: actor,
        order: operations.filter((x) => x.client === actor).length,
        key,
        actor,
        args,
        invoked: performance.now(),
        completed: null,
        response: null,
      };
      operations.push(o);
      const r = await raw(at(id, where), tk[actor], { key, ...args });
      o.completed = performance.now();
      o.response = {
        status: r.status,
        ...(r.status === 200 ? { body: r.data } : {}),
      };
    };
    const choose = (seat, beat, bit) => ({ action: "choose", seat, beat, bit });
    await open(id);
    for (const b of [1, 2])
      await Promise.all([pick(id, "iris", b, 0), pick(id, "echo", b, 0)]);
    await Promise.all([
      go("iris-last", "iris", choose("iris", 3, 1), stack.east),
      go("echo-last", "echo", choose("echo", 3, 0), stack.west),
      go("iris-other", "iris", choose("iris", 3, 0), stack.west),
      go("iris-retry", "iris", choose("iris", 3, 1), stack.west, "iris-last"),
      go("stale", "echo", choose("echo", 2, 1), stack.east),
      go("publish", "keeper", { action: "publish", version: 7 }, stack.east),
    ]);
    const end = await call(at(id), tk.keeper);
    const journal = await call(`${at(id)}/events`, tk.keeper);
    const history = {
      beats: 3,
      initial: {
        phase: "Dreaming",
        version: 5,
        done: 2,
        pending: {},
        trace: [
          [0, 0],
          [0, 0],
        ],
      },
      operations,
      final: {
        version: end.version,
        phase: end.phase,
        trace: end.trace.map((f) => [f.iris, f.echo]),
      },
    };
    const verdict = check(history);
    assert.equal(verdict.linearizable, true, JSON.stringify(verdict));
    kept.push({ history, verdict, journal });
  }
  const altered = structuredClone(kept[0].history);
  altered.operations.find((o) => o.op === "stale").response = {
    status: 200,
    body: { action: "choose", beat: 2, bit: 1, status: "sealed" },
  };
  const rejected = check(altered);
  assert.equal(rejected.linearizable, false);
  save("race-final-pair", {
    rounds: kept.slice(0, 3),
    altered: { changed: "stale: 409 recorded as 200", verdict: rejected },
  });
});
test("locks: an unrelated dive proceeds while another is held", async () => {
  const [a, b] = [name("held"), name("free")];
  await Promise.all([open(a), open(b)]);
  await sql.query("BEGIN");
  await sql.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('dive:' || $1, 0))",
    [a],
  );
  let done = false;
  const held = pick(a, "iris", 1, 0).then((r) => ((done = true), r));
  assert.equal((await pick(b, "iris", 1, 0)).status, 200);
  assert.equal(done, false);
  await sql.query("COMMIT");
  assert.equal((await held).status, 200);
});
test("curtain: paired executions for every eligible world pair", async () => {
  /*
   * Excluded, and why: dive and beatRef (independent identifier), key
   * (client-made request identifier). No other field is removed.
   */
  const clean = (v, id) => JSON.parse(JSON.stringify(v).replaceAll(id, "DIVE"));
  const report = {
    inspected: [],
    eligiblePairs: 0,
    comparisons: 0,
    firstDifference: null,
    partnerPendingComparisons: 0,
  };
  const logs = [];
  for (const mode of MODES) {
    const table = search(lantern.atlas, mode).best.table;
    for (const w of lantern.atlas.worlds) {
      const id = name("pair");
      await open(id, { world: w.id, channel: mode });
      const log = { mode, world: w.id, iris: [], echo: [] };
      const sample = async (seat) => {
        const http = clean(await call(at(id), tk[seat]), id);
        const refusal = clean(
          await raw(at(id), tk[seat], {
            key: "x",
            action: "choose",
            seat,
            beat: 3 - (http.beat > 2 ? 2 : 0),
            bit: 0,
          }),
          id,
        );
        const event = clean(await firstEvent(id, tk[seat]), id);
        return { http, refusal: [refusal.status, refusal.data], event };
      };
      for (let b = 1; b <= 3; b++) {
        for (const seat of ["iris", "echo"]) log[seat].push(await sample(seat));
        for (const [seat, other] of b % 2
          ? [
              ["echo", "iris"],
              ["iris", null],
            ]
          : [
              ["iris", "echo"],
              ["echo", null],
            ]) {
          const h = log[seat].at(-1).http.history;
          const r = await pick(id, seat, b, table[h]);
          log[seat].at(-1).receipt = clean(r.data, id);
          if (other) {
            const again = clean(await call(at(id), tk[other]), id);
            assert.deepEqual(
              again,
              log[other].at(-1).http,
              "partner submission is invisible",
            );
            report.partnerPendingComparisons++;
          }
        }
      }
      logs.push(log);
    }
  }
  for (const [i, x] of logs.entries())
    for (const y of logs.slice(i + 1)) {
      if (x.mode !== y.mode) continue;
      for (const seat of ["iris", "echo"])
        for (let b = 0; b < 3; b++) {
          const same = x[seat][b].http.history === y[seat][b].http.history;
          if (same) {
            report.eligiblePairs += b === 0 ? 1 : 0;
            report.comparisons++;
            assert.deepEqual(
              x[seat][b],
              y[seat][b],
              `${x.mode} ${x.world}${y.world} ${seat} beat ${b + 1}`,
            );
          } else {
            assert.notDeepEqual(x[seat][b].http, y[seat][b].http);
            const d = {
              mode: x.mode,
              worlds: [x.world, y.world],
              seat,
              beat: b + 1,
              left: x[seat][b].http.history,
              right: y[seat][b].http.history,
            };
            if (!report.firstDifference || d.beat < report.firstDifference.beat)
              report.firstDifference = d;
            break;
          }
        }
    }
  report.inspected = Object.keys(logs[0].iris[0].http)
    .map((f) => `view.${f}`)
    .concat(["refusal.status", "refusal.body", "stream event", "receipt"]);
  assert.ok(report.eligiblePairs > 0);
  assert.ok(report.firstDifference, "a legitimate difference is detected");
  const lost = { ...structuredClone(lantern.atlas) };
  lost.worlds[1].link = lost.worlds[0].link = "lost";
  lost.worlds[1].iris = "011";
  const { revision } = await call(`${stack.url}/api/atlases`, tk.keeper, {
    source: JSON.stringify(lost),
  });
  const seen = [];
  for (const [world, bit] of [
    ["A", 0],
    ["A", 1],
  ]) {
    const id = name("lost");
    await open(id, { world, atlas: revision, channel: "iris" });
    await pick(id, "iris", 1, 0);
    await pick(id, "echo", 1, 0);
    await pick(id, "iris", 2, bit);
    await pick(id, "echo", 2, 0);
    seen.push(clean(await call(at(id), tk.echo), id));
  }
  assert.equal(seen[0].message, "?");
  assert.deepEqual(seen[0], seen[1]);
  save("paired-observations", {
    ...report,
    lostTransmission: {
      sentBits: [0, 1],
      receiverView: seen[0],
      identical: true,
    },
  });
});
async function firstEvent(id, token) {
  const c = new AbortController();
  const r = await fetch(`${at(id)}/feed`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: c.signal,
  });
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  while (!/data: \{.*\n\n/.test(text)) text += (await reader.read()).value;
  c.abort();
  return JSON.parse(/data: (\{.*)\n\n/.exec(text)[1]);
}
test("privacy: guides cannot use versions, lenses, journals or other worlds", async () => {
  const id = name("private");
  await open(id);
  for (const q of ["?at=1", "?as=echo", "?beat=2"])
    assert.ok((await raw(at(id) + q, tk.iris)).status >= 400, q);
  for (const p of [
    "events",
    "draw",
    "bulletins",
    "notes",
    "interpretation",
    "frame?beat=1",
  ])
    assert.equal((await raw(`${at(id)}/${p}`, tk.echo)).status, 403, p);
});
test("history: an earlier guide view stays frozen during play and after publication", async () => {
  const id = name("frozen");
  await open(id);
  const one = await call(at(id), tk.iris);
  await pick(id, "iris", 1, 0);
  await pick(id, "echo", 1, 0);
  assert.deepEqual(await call(`${at(id)}?beat=1`, tk.iris), one);
  await pick(id, "iris", 2, 0);
  await pick(id, "echo", 2, 0);
  await pick(id, "iris", 3, 0);
  await pick(id, "echo", 3, 1);
  await publish(id);
  assert.deepEqual(await call(`${at(id)}?beat=1`, tk.iris), one);
  assert.equal((await call(at(id), tk.iris)).world, "D");
});
test("replay: three clients survive reordered and repeated events", async () => {
  const { newest } = await import("../web/progress.js");
  const { random } = require("../dist/domain/generate");
  const id = name("threefold");
  const roles = ["keeper", "iris", "echo"];
  const seen = { keeper: [], iris: [], echo: [] };
  const stop = new AbortController();
  const listen = async (role, where) => {
    const r = await fetch(`${at(id, where)}/feed`, {
      headers: { Authorization: `Bearer ${tk[role]}` },
      signal: stop.signal,
    });
    let text = "";
    for await (const part of r.body.pipeThrough(new TextDecoderStream())) {
      text += part;
      let end;
      while ((end = text.indexOf("\n\n")) >= 0) {
        const data = /^data: (.*)$/m.exec(text.slice(0, end));
        if (data && data[1] !== "{}") seen[role].push(JSON.parse(data[1]));
        text = text.slice(end + 2);
      }
    }
  };
  const streams = roles.map((r, i) =>
    listen(r, i % 2 ? stack.east : stack.west).catch(() => {}),
  );
  const caught = (role, fn) => until(() => seen[role].some(fn));
  await open(id);
  await caught("iris", (v) => v.beat === 1);
  const frozen = await call(`${at(id)}?beat=1`, tk.iris);
  for (const [i, [a, b]] of [
    [0, 0],
    [1, 0],
    [0, 1],
  ].entries()) {
    await pick(id, "iris", i + 1, a);
    await caught("iris", (v) => v.beat === i + 1 && v.status === "sealed");
    await pick(id, "echo", i + 1, b);
    if (i < 2)
      for (const r of ["iris", "echo"])
        await caught(r, (v) => v.beat === i + 2);
    assert.deepEqual(await call(`${at(id)}?beat=1`, tk.iris), frozen);
  }
  await publish(id);
  for (const r of roles) await caught(r, (v) => v.phase === "Published");
  stop.abort();
  await Promise.all(streams);
  const report = {
    seed: 42,
    orders: 50,
    events: {},
    frozenViewUnchanged: true,
  };
  const next = random(42);
  for (const r of roles) {
    const fresh = await call(at(id), tk[r]);
    report.events[r] = seen[r].length;
    for (let n = 0; n < 50; n++) {
      const shuffled = [...seen[r], ...seen[r]]
        .map((v) => [next(), v])
        .sort((x, y) => x[0] - y[0])
        .map((x) => x[1]);
      assert.deepEqual(shuffled.reduce(newest, null), fresh);
    }
  }
  assert.deepEqual(await call(`${at(id)}?beat=1`, tk.iris), frozen);
  save("three-client-replay", report);
});
test("sessions: sign-out on one replica is refused by the other", async () => {
  const r = await raw(`${stack.east}/login`, null, {
    name: "iris",
    password: "iris-local",
  });
  const cookie = r.cookie.split(";")[0];
  assert.equal(
    (await raw(`${stack.west}/api/atlas`, r.data.token)).status,
    200,
  );
  const renew = () =>
    fetch(`${stack.west}/session/renew`, {
      method: "POST",
      headers: { cookie },
    });
  assert.equal((await renew()).status, 200);
  await fetch(`${stack.east}/session/end`, {
    method: "POST",
    headers: { cookie },
  });
  assert.equal(
    (await raw(`${stack.west}/api/atlas`, r.data.token)).status,
    401,
  );
  assert.equal((await renew()).status, 401);
});
test("cache: a warm read through the other replica gives the same guide view", async () => {
  const id = name("warm");
  await open(id);
  const a = await raw(at(id, stack.east), tk.iris);
  const b = await raw(at(id, stack.west), tk.iris);
  assert.deepEqual(a.data, b.data);
  assert.notEqual(a.node, b.node);
  assert.equal(await redis.exists(`lucid:snap:${id}:1`), 1);
});
test("appeal: overlapping corrections, out-of-order projections, stable answers", async () => {
  const fresh = structuredClone(lantern.atlas);
  fresh.title = "Appeal " + randomUUID();
  const { revision } = await call(`${stack.url}/api/atlases`, tk.keeper, {
    source: JSON.stringify(fresh),
  });
  const id = name("appeal");
  await open(id, { atlas: revision, world: "D" });
  await finish(id, [
    [0, 0],
    [0, 0],
    [1, 0],
  ]);
  const fix = (from, to, tiles) =>
    call(
      `${stack.url}/api/atlases/${revision}/archive/corrections`,
      tk.keeper,
      {
        key: randomUUID(),
        world: "D",
        from,
        to,
        tiles,
        reason: "Printed from another street",
      },
    );
  const before = await call(`${at(id)}/interpretation?seq=0`, tk.keeper);
  await fix(1, 3, ["-++-", "+--+"]);
  await fix(2, 4, ["-++-", "+--+"]);
  const list = (
    await call(
      `${stack.url}/api/atlases/${revision}/archive/corrections`,
      tk.keeper,
    )
  ).map((c) => ({ ...c }));
  const out = [];
  for (const s of [2, 0, 1]) {
    await until(
      async () =>
        (await call(`${at(id)}/interpretation?seq=${s}`, tk.keeper)).projections
          .contiguousVersion === 8,
    );
    const v = await call(`${at(id)}/interpretation?seq=${s}`, tk.iris);
    const independent = replay(
      {
        weights: fresh.weights,
        tiles: fresh.worlds[3].tiles,
        trace: [
          [0, 0],
          [0, 0],
          [1, 0],
        ],
        corrections: list,
      },
      s,
    );
    assert.deepEqual(
      v.rows.map((r) => [
        r.fullTile,
        r.accumulated,
        r.fractured,
        r.source.sequence,
      ]),
      independent.map((r) => [
        r.fullTile,
        r.accumulated,
        r.fractured,
        r.source,
      ]),
    );
    for (let b = 1; b <= 3; b++) {
      const f = await call(`${at(id)}/frame?beat=${b}&seq=${s}`, tk.echo);
      assert.deepEqual(
        [f.effectiveTile, f.cumulativeScore, f.fractured],
        [
          independent[b - 1].fullTile,
          independent[b - 1].accumulated,
          independent[b - 1].fractured,
        ],
      );
    }
    out.push({
      sequence: s,
      fractured: v.fractured,
      reason: v.reason,
      final: v.final,
      rows: v.rows,
    });
  }
  const same = await call(`${at(id)}/interpretation?seq=0`, tk.keeper);
  assert.deepEqual(same.rows, before.rows);
  assert.equal(
    new Set(out.map((o) => `${o.fractured}${o.final}`)).size > 1,
    true,
  );
  save("appeal", { dive: id, corrections: list, interpretations: out });
});
test("workers: crash after commit and after send still give one result", async () => {
  const pid = (w) => stack.children[w].pid;
  const ids = [name("crash"), name("crash")];
  const died = async (point, id) => {
    await redis.set(`lucid:fault:${point}`, "crash");
    await open(id);
    const dead = await until(() =>
      ["loom-1", "loom-2"].find((w) => stack.children[w].exitCode === 70),
    );
    const old = pid(dead);
    await stack.restart(dead);
    await until(
      async () =>
        (await sql.query("SELECT 1 FROM projection WHERE dive=$1", [id]))
          .rowCount === 1,
    );
    return { point, worker: dead, oldPid: old, newPid: pid(dead) };
  };
  const a = await died("consumer-after-commit", ids[0]);
  const b = await died("relay-after-send", ids[1]);
  await until(
    async () => (await redis.xPending("lucid:dispatch", "loom")).pending === 0,
    20000,
  );
  const { rows } = await sql.query(
    "SELECT dive, count(*)::int results FROM projection WHERE dive = ANY($1) GROUP BY dive ORDER BY dive",
    [ids],
  );
  assert.deepEqual(
    rows.map((r) => r.results),
    [1, 1],
  );
  save("worker-recovery", { crashes: [a, b], rows, pendingAfter: 0 });
});
test("workers: a poison message is quarantined", async () => {
  await redis.xAdd("lucid:dispatch", "*", {
    dive: "nobody",
    version: "1",
    interpretation: "0",
    type: "score",
    trace: "",
  });
  await until(
    async () => (await sql.query("SELECT 1 FROM quarantine")).rowCount === 1,
    40000,
  );
});
test("reconcile: projections are rebuilt after the stream is lost", async () => {
  const id = name("rebuild");
  await open(id);
  await until(
    async () =>
      (await sql.query("SELECT 1 FROM projection WHERE dive=$1", [id]))
        .rowCount,
  );
  await sql.query("DELETE FROM projection WHERE dive=$1", [id]);
  await redis.del("lucid:dispatch");
  const { execFileSync } = require("node:child_process");
  const out = JSON.parse(
    execFileSync(process.execPath, ["dist/reconcile.js"], { env: stack.env }),
  );
  assert.ok(out.requeued >= 1);
  await until(
    async () =>
      (await sql.query("SELECT 1 FROM projection WHERE dive=$1", [id]))
        .rowCount === 1,
  );
});
test("jobs: pause, resume, and a stale fencing token is refused", async () => {
  process.env.DATABASE_URL = stack.env.DATABASE_URL;
  const { db } = require("../dist/database");
  await db.initialize();
  const jobs = require("../dist/jobs");
  const make = () =>
    call(`${stack.url}/api/jobs`, tk.keeper, {
      atlas: tidal.revision,
      channel: "iris",
    });
  const job = (id) => call(`${stack.url}/api/jobs/${id}`, tk.keeper);
  const verb = (id, v) =>
    call(`${stack.url}/api/jobs/${id}/${v}`, tk.keeper, {});
  await Promise.all(["loom-1", "loom-2"].map((w) => stack.kill(w)));
  const { id } = await make();
  const old = await jobs.claim("slow-worker", 1);
  assert.equal(old.id, id);
  assert.equal(
    await jobs.saveCheckpoint(old, { shard: 1, shards: 9, found: {} }, null, 1),
    true,
  );
  await wait(1200);
  const next = await jobs.claim("new-worker", 30);
  assert.equal(next.fence, old.fence + 1);
  const stale = await jobs.saveCheckpoint(old, {
    shard: 2,
    shards: 9,
    found: {},
  });
  const fresh = await jobs.saveCheckpoint(next, {
    shard: 0,
    shards: 9,
    found: {},
  });
  assert.deepEqual([stale, fresh], [false, true]);
  await verb(id, "pause");
  assert.equal(
    await jobs.saveCheckpoint(next, { shard: 3, shards: 9, found: {} }),
    false,
  );
  await verb(id, "resume");
  await Promise.all(["loom-1", "loom-2"].map((w) => stack.restart(w)));
  const end = await until(
    async () => ((await job(id)).status === "done" ? job(id) : null),
    20000,
  );
  assert.deepEqual(
    [end.result.safeVectors, end.result.pureFloor, end.result.value],
    [364, 7, "17/2"],
  );
  const other = await make();
  await verb(other.id, "cancel").catch(() => {});
  save("job-fencing", {
    staleToken: old.fence,
    staleAccepted: stale,
    currentToken: next.fence,
    currentAccepted: fresh,
    final: end,
  });
  await db.destroy();
});
test("replicas: choices continue after one API replica is lost", async () => {
  const id = name("failover");
  await open(id);
  await stack.kill("east");
  const codes = [];
  for (let b = 1; b <= 3; b++)
    for (const s of ["iris", "echo"])
      codes.push((await pick(id, s, b, 0)).status);
  assert.deepEqual(codes, Array(6).fill(200));
  await stack.restart("east");
});
test("fallback: reads and choices work with Redis data flushed", async () => {
  const id = name("flush");
  await open(id);
  await redis.flushAll();
  assert.equal((await call(at(id), tk.iris)).beat, 1);
  assert.equal((await pick(id, "iris", 1, 0)).status, 200);
});
test("telemetry: traces join API, relay and consumer without private fields", async () => {
  const spans = fs
    .readFileSync(".local/test/traces.jsonl", "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  const by = Object.groupBy(spans, (s) => s.trace);
  const whole = Object.values(by).find((t) =>
    ["dive.transaction", "relay.send", "projection.apply"].every((k) =>
      t.some((s) => s.name === k),
    ),
  );
  assert.ok(whole);
  const keys = new Set(spans.flatMap((s) => Object.keys(s.attributes)));
  for (const k of keys)
    assert.ok(
      ["node", "action", "type", "http.route", "http.status_code"].includes(k),
      k,
    );
  save("trace-example", whole);
  const scrape = await fetch(`${stack.workers[0]}/metrics`);
  assert.match(scrape.headers.get("content-type") ?? "", /^text\/plain/);
  const m = await scrape.text();
  for (const k of [
    "lucid_outbox_backlog",
    "lucid_stalled_pairs",
    "lucid_interpretation_lag",
  ])
    assert.match(m, new RegExp(k));
});
