const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const A = require("../dist/domain/atlas");
const R = require("../dist/domain/rules");
const S = require("../dist/domain/search");
const G = require("../dist/domain/guarantee");
const D = require("../dist/domain/dive");
const C = require("../dist/domain/corrections");
const { visibleNotes } = require("../dist/domain/notes");
const { generate } = require("../dist/domain/generate");
const load = (n) => A.parseAtlas(fs.readFileSync(`data/${n}.json`));
const lantern = load("lantern");
const tidal = load("tidal");
const first = JSON.parse(fs.readFileSync("fixtures/first-rehearsal.json"));
const edit = (fn) => {
  const a = structuredClone(lantern.atlas);
  fn(a);
  return () => A.parseAtlas(JSON.stringify(a));
};
const frames = (s) => s.split(",").map((p) => ({ iris: +p[0], echo: +p[1] }));

/** Plain enumeration of whole tables, written without the layered search. */
function brute(atlas, mode, cases) {
  const found = new Map();
  const table = {};
  const walk = () => {
    for (const c of cases) {
      const r = R.play(atlas, c, table, mode);
      if (r.need) {
        for (const b of [0, 1]) {
          table[r.need] = b;
          walk();
        }
        delete table[r.need];
        return;
      }
    }
    const e = R.evaluate(atlas, table, mode, cases);
    if (!e.safe) return;
    const text = R.canonicalTable(table);
    const k = e.scores.join();
    if (!found.has(k) || text < found.get(k)) found.set(k, text);
  };
  walk();
  return found;
}

test("atlas: both supplied files validate and keep world order", () => {
  assert.deepEqual(
    lantern.atlas.worlds.map((w) => w.id),
    ["A", "B", "C", "D"],
  );
  assert.equal(tidal.atlas.worlds.length, 7);
});
test("atlas: revision ignores layout and world order, bytes hash does not", () => {
  const shuffled = structuredClone(lantern.atlas);
  shuffled.worlds.reverse();
  const r = A.parseAtlas(JSON.stringify(shuffled));
  assert.equal(r.revision, lantern.revision);
  assert.notEqual(r.bytesSha, lantern.bytesSha);
});
for (const [name, fn] of [
  ["unknown field", (a) => (a.worlds[0].hint = 1)],
  ["duplicate identifier", (a) => (a.worlds[1].id = "A")],
  ["weight of ten", (a) => (a.weights[0] = 10)],
  ["text weight", (a) => (a.weights[0] = "1")],
  ["sendAfter equal to H", (a) => (a.sendAfter = 3)],
  ["short signal", (a) => (a.worlds[0].iris = "00")],
  ["five-character tile", (a) => (a.worlds[0].tiles[0] = "+++++")],
  ["one world", (a) => (a.worlds.length = 1)],
  ["unknown link", (a) => (a.worlds[0].link = "wet")],
  ["blank place", (a) => (a.worlds[0].place = " ")],
])
  test(`atlas: rejects ${name}`, () => assert.throws(edit(fn), A.AtlasError));

test("score: first rehearsal earns 5, and changing Iris at beat two fractures it", () => {
  const w = first.worlds[0];
  const good = R.score(first.weights, w.tiles, frames("10,01"));
  // 10 reads entry 2 of +--+ = -, 01 reads entry 1 of -++X = +
  assert.deepEqual(
    good.rows.map((r) => r.tile),
    ["-", "+"],
  );
  assert.equal(good.final, 5);
  const changed = R.score(first.weights, w.tiles, frames("10,11"));
  assert.deepEqual(
    changed.rows.map((r) => r.tile),
    ["-", "X"],
  );
  assert.equal(changed.final, null);
});
test("score: two misses fracture and later events are still recorded", () => {
  const r = R.score([1, 2, 3], ["----", "----", "++++"], frames("00,00,00"));
  assert.equal(r.fractured, true);
  assert.equal(r.final, null);
  assert.equal(r.accumulated, 3);
  assert.match(r.reason, /Beats 1 and 2/);
});
test("score: a plus clears the previous miss", () =>
  assert.equal(
    R.score([1, 2, 3], ["-+++", "+---", "-+++"], frames("00,00,00")).fractured,
    false,
  ));

test("history: starter key format", () => {
  const w = { ...lantern.atlas.worlds[2], iris: "011" };
  assert.equal(
    R.history(lantern.atlas, w, "clear", "iris", frames("10"), "silent").key,
    "iris/01/1/_",
  );
});
test("history: receiver sees bit or ?, sender always sees _", () => {
  const [w] = lantern.atlas.worlds;
  const t = frames("00,10");
  const see = (seat, link) =>
    R.history(lantern.atlas, w, link, seat, t, "iris").message;
  assert.equal(see("echo", "clear"), "1");
  assert.equal(see("echo", "lost"), "?");
  assert.equal(see("iris", "lost"), "_");
  assert.equal(
    R.history(lantern.atlas, w, "clear", "echo", frames("00"), "iris").message,
    "_",
  );
});

test("search: published vectors, floors and ties for both atlases", () => {
  const facts = {
    lantern: { silent: [32, 3], iris: [60, 9], echo: [60, 9] },
    tidal: { silent: [174, 5], iris: [364, 7], echo: [364, 7] },
  };
  for (const [n, r] of [
    ["lantern", lantern],
    ["tidal", tidal],
  ])
    for (const m of A.MODES) {
      const c = S.search(r.atlas, m);
      assert.deepEqual([c.count, c.best.floor], facts[n][m], `${n} ${m}`);
    }
});
test("search: starter defect, permuted vectors stay distinct", () => {
  const c = S.search(lantern.atlas, "silent");
  const sorted = new Set(c.policies.map((p) => [...p.scores].sort().join()));
  assert.ok(sorted.size < c.count, "sorting would merge different worlds");
});
test("search: equals plain enumeration, witnesses included, on 60 seeds", () => {
  let none = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const long = seed % 5 === 0;
    const atlas = generate(seed, {
      worlds: 2 + (seed % (long ? 2 : 3)),
      beats: long ? 3 : 2,
      doomed: seed % 10 === 0,
    });
    for (const mode of A.MODES)
      for (const wet of long ? [false] : [false, true]) {
        const cases = R.casesOf(atlas, wet);
        const got = S.search(atlas, mode, cases);
        const want = brute(atlas, mode, cases);
        assert.deepEqual(
          Object.fromEntries(
            got.policies
              .map((p) => [p.scores.join(), R.canonicalTable(p.table)])
              .sort(),
          ),
          Object.fromEntries([...want].sort()),
          `seed ${seed} ${mode} ${wet}`,
        );
        if (!got.count) none++;
      }
  }
  assert.ok(none > 0, "the seeds include impossible atlases");
});
test("search: no safe policy differs from a safe policy earning zero", () => {
  const zero = structuredClone(first);
  zero.worlds.forEach((w) => (w.tiles = ["----", "++++"]));
  assert.equal(S.search(zero, "silent").status, "ok");
  const dead = structuredClone(first);
  dead.worlds[0].tiles = ["XXXX", "++++"];
  const r = S.search(dead, "silent");
  assert.equal(r.status, "No safe policy");
  assert.equal(r.best, null);
  assert.ok(S.refute(dead, "silent"));
});
test("keeper: reports maxima, blocked worlds and a knowledge violation", () => {
  const k = S.keeper(lantern.atlas);
  assert.equal(k.floor, 9);
  assert.ok(k.violations.silent.history);
  const dead = generate(10, { doomed: true });
  assert.ok(S.keeper(dead).blocked.includes("D"));
  assert.equal(S.keeper(dead).floor, null);
});
test("map: one edge per world, including parallel edges", () => {
  const m = S.informationMap(
    tidal.atlas,
    "silent",
    S.search(tidal.atlas, "silent").best.table,
  );
  assert.equal(m[2].edges.length, 7);
  const pair = (e) => e.iris + e.echo;
  const [l, r] = ["L", "R"].map((id) => m[2].edges.find((e) => e.world === id));
  assert.equal(pair(l), pair(r));
});
test("conflict: smallest set is jointly unsafe and every smaller set is safe", () => {
  let checked = 0;
  for (let seed = 1; seed < 200 && checked < 10; seed++) {
    const atlas = generate(seed, { worlds: 4 });
    if (S.search(atlas, "silent").count) continue;
    const r = S.conflict(atlas, "silent", {}, 1);
    const has = (ids) =>
      S.search(
        atlas,
        "silent",
        R.casesOf(atlas).filter((c) => ids.includes(c.id)),
      ).count > 0;
    assert.equal(has(r.conflict), false);
    for (const x of r.conflict)
      if (r.conflict.length > 1)
        assert.equal(has(r.conflict.filter((y) => y !== x)), true);
    checked++;
  }
  assert.equal(checked, 10);
});
test("lottery: exact values for all modes and the amended problem", () => {
  const v = (r, wet) => G.compare(r.atlas, r.revision, wet);
  assert.deepEqual(
    v(lantern).modes.map((m) => m.value),
    ["15/2", "9", "9"],
  );
  assert.deepEqual(
    v(tidal).modes.map((m) => m.value),
    ["25/3", "17/2", "17/2"],
  );
  assert.deepEqual(
    v(lantern, true).modes.map((m) => m.value),
    ["15/2", "15/2", "15/2"],
  );
  assert.deepEqual(
    v(tidal, true).modes.map((m) => m.value),
    ["25/3", "25/3", "25/3"],
  );
  assert.equal(v(tidal).recommended, "iris");
  assert.equal(v(tidal, true).recommended, "silent");
});
test("lottery: separate draws per seat lower one atlas and fracture the other", () => {
  const draw = (r) =>
    G.independentDraw(
      r.atlas,
      G.analyse(r.atlas, r.revision, "silent").certificate,
    );
  assert.equal(draw(lantern).find((x) => x.case === "B").eligiblePoints, "6");
  assert.equal(
    draw(tidal).find((x) => x.case === "M").failureProbability,
    "31/81",
  );
});
test("lottery: ticket intervals partition the range", () => {
  const { certificate } = G.analyse(tidal.atlas, tidal.revision, "silent");
  const rows = G.intervals(certificate);
  assert.equal(rows[0].from, 0);
  rows.slice(1).forEach((r, i) => assert.equal(r.from, rows[i].to));
  assert.equal(rows.at(-1).to, certificate.totalTickets);
  const d = G.scoreDistribution(certificate, "K");
  assert.equal(
    d.reduce((s, x) => s + x.tickets, 0),
    certificate.totalTickets,
  );
});

const openLantern = (world, channel = "iris") =>
  D.decide(
    lantern.atlas,
    D.asleep(),
    { action: "open", world, channel, kind: "rehearsal", version: 0 },
    "keeper",
  );
const choose = (s, seat, bit) =>
  D.decide(
    lantern.atlas,
    s,
    { action: "choose", seat, bit, beat: s.trace.length + 1 },
    seat,
  );
test("dive: arrival order changes the journal but not the performance", () => {
  const a = choose(choose(openLantern("D"), "iris", 0), "echo", 0);
  const b = choose(choose(openLantern("D"), "echo", 0), "iris", 0);
  assert.deepEqual(a, b);
});
test("dive: wrong seat 403, second choice 409, closed beat 409", () => {
  const s = choose(openLantern("D"), "iris", 0);
  const code = (fn) => {
    try {
      fn();
    } catch (e) {
      return e.status;
    }
  };
  assert.equal(
    code(() =>
      D.decide(
        lantern.atlas,
        s,
        { action: "choose", seat: "iris", beat: 1, bit: 0 },
        "echo",
      ),
    ),
    403,
  );
  assert.equal(
    code(() => choose(s, "iris", 1)),
    409,
  );
  assert.equal(
    code(() =>
      D.decide(
        lantern.atlas,
        s,
        { action: "choose", seat: "echo", beat: 2, bit: 0 },
        "echo",
      ),
    ),
    409,
  );
});
test("dive: a guide view has only contract fields and no version", () => {
  const ctx = { dive: "x", revision: "r", atlas: lantern.atlas };
  const v = D.project(ctx, openLantern("D"), "iris");
  assert.ok(Object.keys(v).every((k) => D.CONTRACT.guide.Dreaming.includes(k)));
  for (const k of ["version", "world", "link", "pending", "result"])
    assert.equal(k in v, false);
});
test("dive: the partner's sealed choice changes nothing a guide sees", () => {
  const ctx = { dive: "x", revision: "r", atlas: lantern.atlas };
  const s = openLantern("D");
  assert.deepEqual(
    D.project(ctx, s, "iris"),
    D.project(ctx, choose(s, "echo", 1), "iris"),
  );
});

test("corrections: latest covering sequence wins and earlier answers are stable", () => {
  const { random } = require("../dist/domain/generate");
  const next = random(77);
  const int = (n) => Math.floor(next() * n);
  const list = [];
  const asked = new Map();
  const ask = (seq) =>
    JSON.stringify(
      C.reinterpret(tidal.atlas, list, "K", frames("00,01,10"), seq),
    );
  for (let seq = 1; seq <= 12; seq++) {
    const from = 1 + int(3);
    const to = from + 1 + int(4 - from);
    list.push({
      seq,
      world: "K",
      from,
      to,
      tiles: Array.from({ length: to - from }, () =>
        Array.from({ length: 4 }, () => "+-X"[int(3)]).join(""),
      ),
      author: "keeper",
      reason: "t",
    });
    asked.set(seq, ask(seq));
    for (const s of [...asked.keys()].sort(() => next() - 0.5))
      assert.equal(ask(s), asked.get(s));
  }
  const { replay } = require("../checker/reinterpret.cjs");
  for (let s = 0; s <= 12; s++) {
    const mine = C.reinterpret(
      tidal.atlas,
      list,
      "K",
      frames("00,01,10"),
      s,
    ).rows;
    const other = replay(
      {
        weights: tidal.atlas.weights,
        tiles: tidal.atlas.worlds[0].tiles,
        trace: [
          [0, 0],
          [0, 1],
          [1, 0],
        ],
        corrections: list,
      },
      s,
    );
    assert.deepEqual(
      mine.map((r) => [
        r.fullTile,
        r.accumulated,
        r.fractured,
        r.source.sequence,
      ]),
      other.map((r) => [r.fullTile, r.accumulated, r.fractured, r.source]),
    );
  }
});
test("notes: removal before addition, repeats and a concurrent tag", () => {
  const add = (tag, author = "iris") => ({
    op: "add",
    tag,
    beat: 1,
    text: "Bell",
    author,
  });
  const gone = { op: "remove", tag: "r", seen: ["a"], author: "echo" };
  assert.deepEqual(visibleNotes([gone, add("a")]), []);
  assert.deepEqual(visibleNotes([add("a"), add("a"), gone, gone]), []);
  const both = visibleNotes([gone, add("b", "echo"), add("a")]);
  assert.deepEqual(
    both.map((n) => n.tags),
    [["b"]],
  );
  assert.equal(
    visibleNotes([add("a"), { ...add("b"), text: "bell" }]).length,
    2,
  );
});
