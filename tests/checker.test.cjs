const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { execFileSync, spawnSync } = require("node:child_process");
const {
  verify,
  verifyRefutation,
} = require("../checker/verify-certificate.cjs");
const { check } = require("../checker/linearize.cjs");
const { parseAtlas, MODES } = require("../dist/domain/atlas");
const G = require("../dist/domain/guarantee");
const S = require("../dist/domain/search");
const R = require("../dist/domain/rules");
const { generate } = require("../dist/domain/generate");
const text = fs.readFileSync("data/tidal.json", "utf8");
const tidal = parseAtlas(text);
const cert = G.analyse(tidal.atlas, tidal.revision, "iris").certificate;
const altered = (fn) => {
  const c = structuredClone(cert);
  fn(c);
  return () => verify(text, c);
};
test("certificate: accepted in a separate process", () => {
  const dir = fs.mkdtempSync(
    require("node:path").join(require("node:os").tmpdir(), "lucid-"),
  );
  fs.writeFileSync(`${dir}/c.json`, JSON.stringify(cert));
  const out = JSON.parse(
    execFileSync(process.execPath, [
      "checker/verify-certificate.cjs",
      "data/tidal.json",
      `${dir}/c.json`,
    ]),
  );
  assert.equal(out.accepted, true);
  const bad = structuredClone(cert);
  bad.value = "9";
  fs.writeFileSync(`${dir}/c.json`, JSON.stringify(bad));
  const r = spawnSync(process.execPath, [
    "checker/verify-certificate.cjs",
    "data/tidal.json",
    `${dir}/c.json`,
  ]);
  assert.equal(r.status, 1);
  assert.match(JSON.parse(r.stdout).firstRejectedStatement, /at least 9/);
});
test("certificate: checker imports only Node built-ins", () => {
  for (const f of fs.readdirSync("checker"))
    for (const [, m] of fs
      .readFileSync(`checker/${f}`, "utf8")
      .matchAll(/require\("([^"]+)"\)/g))
      assert.match(m, /^node:/);
});
test("certificate: altered score, table, tickets and q are rejected", () => {
  assert.throws(
    altered((c) => c.entries[0].scores[0]++),
    /scores/,
  );
  assert.throws(
    altered((c) => {
      const k = Object.keys(c.entries[0].table)[0];
      c.entries[0].table[k] ^= 1;
    }),
  );
  assert.throws(
    altered((c) => c.entries[0].tickets++),
    /tickets/,
  );
  assert.throws(
    altered((c) => {
      c.worldDistribution.L = "1/4";
      c.worldDistribution.R = "3/4";
    }),
    /attains/,
  );
});
test("certificate: a suboptimal lottery with a false bound is caught by coverage", () => {
  const silent = S.search(tidal.atlas, "iris").best;
  const sub = structuredClone(cert);
  sub.entries = [
    {
      tickets: 1,
      probability: "1",
      scores: silent.scores,
      table: silent.table,
    },
  ];
  sub.totalTickets = 1;
  sub.value = sub.upperBound = String(silent.floor);
  sub.expected = Object.fromEntries(
    sub.cases.map((c, i) => [c.id, String(silent.scores[i])]),
  );
  sub.tight = sub.cases
    .filter((_, i) => silent.scores[i] === silent.floor)
    .map((c) => c.id);
  sub.worldDistribution = Object.fromEntries(
    sub.cases.map((c) => [c.id, c.id === sub.tight[0] ? "1" : "0"]),
  );
  assert.throws(() => verify(text, sub), /no safe policy exceeds/);
});
test("certificate: generated atlases in every mode, wet and dry", () => {
  let n = 0;
  for (let seed = 100; seed < 140; seed++) {
    const atlas = generate(seed, {
      worlds: 3 + (seed % 3),
      beats: 2 + (seed % 2),
    });
    const { revision } = parseAtlas(JSON.stringify(atlas));
    for (const mode of MODES)
      for (const wet of [false, true]) {
        const c = G.analyse(atlas, revision, mode, wet).certificate;
        if (c) {
          assert.equal(verify(JSON.stringify(atlas), c).accepted, true);
          n++;
        } else {
          const refutation = S.refute(atlas, mode, R.casesOf(atlas, wet));
          assert.equal(
            verifyRefutation(JSON.stringify(atlas), {
              mode,
              underwater: wet,
              refutation,
            }).accepted,
            true,
          );
        }
      }
  }
  assert.ok(n > 20);
});
const op = (name, t0, t1, actor, args, status, more = {}) => ({
  op: name,
  client: actor,
  order: 0,
  key: more.key ?? name,
  actor,
  args,
  invoked: t0,
  completed: t1,
  response: status ? { status, body: more.body } : null,
  ...("receipt" in more ? { receipt: more.receipt } : {}),
});
const open = op("open", 0, 1, "keeper", { action: "open", version: 0 }, 200);
const pick = (seat, beat, bit) => ({ action: "choose", seat, beat, bit });
test("history: overlapping different seats are legal", () => {
  const r = check({
    beats: 2,
    operations: [
      open,
      op("i", 2, 5, "iris", pick("iris", 1, 0), 200),
      op("e", 3, 4, "echo", pick("echo", 1, 1), 200),
    ],
  });
  assert.equal(r.linearizable, true);
});
test("history: two accepted bits from one seat are impossible", () => {
  const r = check({
    beats: 2,
    operations: [
      open,
      op("i0", 2, 5, "iris", pick("iris", 1, 0), 200),
      op("i1", 3, 4, "iris", pick("iris", 1, 1), 200),
      op("late", 9, 10, "echo", pick("echo", 1, 1), 200),
    ],
  });
  assert.equal(r.linearizable, false);
  assert.deepEqual(r.failingPrefix, ["open", "i0", "i1"]);
});
test("history: real-time order is enforced", () => {
  const ops = [
    op("i", 0, 1, "iris", pick("iris", 1, 0), 200),
    { ...open, invoked: 2, completed: 3 },
  ];
  assert.equal(check({ beats: 2, operations: ops }).linearizable, false);
});
test("history: an unanswered request follows its durable receipt", () => {
  const lost = (receipt) => ({
    beats: 2,
    operations: [
      open,
      op("i", 2, null, "iris", pick("iris", 1, 0), 0, { receipt }),
    ],
    final: receipt
      ? { version: 2, phase: "Dreaming", trace: [] }
      : { version: 1, phase: "Dreaming", trace: [] },
  });
  assert.deepEqual(check(lost({ status: 200 })).legalOrder, ["open", "i"]);
  assert.deepEqual(check(lost(null)).legalOrder, ["open", "i (no effect)"]);
});
