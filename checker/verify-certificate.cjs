"use strict";
/*
 * Independent certificate checker. It imports nothing from src or dist.
 * Usage: node checker/verify-certificate.cjs atlas.json certificate.json
 * Exit 0 = accepted, 1 = rejected (first false statement printed).
 */
const fs = require("node:fs");
const crypto = require("node:crypto");
class Rejected extends Error {}
const must = (ok, statement) => {
  if (!ok) throw new Rejected(statement);
};
const gcd = (a, b) => (b ? gcd(b, a % b) : a < 0n ? -a : a);
const Q = (n, d = 1n) => {
  const g = gcd(n, d) || 1n;
  return [n / g, d / g];
};
const read = (s, name) => {
  const m = typeof s === "string" && /^(\d+)(?:\/([1-9]\d*))?$/.exec(s);
  must(m, `${name} is a nonnegative rational`);
  const [n, d] = [BigInt(m[1]), BigInt(m[2] || 1)];
  must(gcd(n, d) === 1n || n === 0n, `${name} is reduced`);
  return Q(n, d);
};
const plus = (a, b) => Q(a[0] * b[1] + b[0] * a[1], a[1] * b[1]);
const times = (a, k) => Q(a[0] * BigInt(k), a[1]);
const cmp = (a, b) => {
  const d = a[0] * b[1] - b[0] * a[1];
  return d < 0n ? -1 : d > 0n ? 1 : 0;
};
const str = (a) => (a[1] === 1n ? `${a[0]}` : `${a[0]}/${a[1]}`);

function caseList(atlas, underwater) {
  const out = [];
  for (const w of [...atlas.worlds].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    out.push({ id: w.id, world: w, link: w.link });
    if (underwater && w.link === "clear")
      out.push({ id: w.id + "~lost", world: w, link: "lost" });
  }
  return out;
}
/** Walks one case. Stops at the first missing instruction. */
function walk(atlas, mode, c, table) {
  let io = "";
  let eo = "";
  let missed = false;
  let points = 0;
  const used = [];
  for (let b = 0; b < atlas.weights.length; b++) {
    const symbol = (seat) => {
      if (mode === "silent" || mode === seat || b < atlas.sendAfter) return "_";
      if (c.link === "lost") return "?";
      return (mode === "iris" ? io : eo)[atlas.sendAfter - 1];
    };
    const kI = `iris/${c.world.iris.slice(0, b + 1)}/${io}/${symbol("iris")}`;
    const kE = `echo/${c.world.echo.slice(0, b + 1)}/${eo}/${symbol("echo")}`;
    for (const k of [kI, kE])
      if (!Object.hasOwn(table, k)) return { need: k, beat: b, points, used };
    used.push(kI, kE);
    const mark =
      c.world.tiles[b][
        "00 01 10 11".split(" ").indexOf(`${table[kI]}${table[kE]}`)
      ];
    if (mark === "X" || (mark === "-" && missed))
      return { fracture: b + 1, points, used };
    missed = mark === "-";
    if (mark === "+") points += atlas.weights[b];
    io += table[kI];
    eo += table[kE];
  }
  return { done: true, points, used };
}
function verify(atlasText, cert) {
  const atlas = JSON.parse(atlasText);
  must(cert.format === "lucid-certificate/1", "format is lucid-certificate/1");
  const canonical = JSON.stringify({
    title: atlas.title,
    weights: atlas.weights,
    sendAfter: atlas.sendAfter,
    worlds: [...atlas.worlds]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((w) => ({
        id: w.id,
        place: w.place,
        iris: w.iris,
        echo: w.echo,
        link: w.link,
        tiles: w.tiles,
      })),
  });
  must(
    crypto.createHash("sha256").update(canonical).digest("hex") ===
      cert.revision,
    "certificate revision matches the atlas",
  );
  must(["silent", "iris", "echo"].includes(cert.mode), "mode is known");
  const cases = caseList(atlas, cert.underwater === true);
  must(
    JSON.stringify(cert.cases) ===
      JSON.stringify(
        cases.map((c) => ({ id: c.id, world: c.world.id, link: c.link })),
      ),
    "case order lists every world and effective link",
  );
  must(
    JSON.stringify(cert.weights) === JSON.stringify(atlas.weights),
    "beat weights match the atlas",
  );
  must(
    Array.isArray(cert.entries) && cert.entries.length > 0,
    "the lottery has an entry",
  );
  const value = read(cert.value, "value");
  let sum = Q(0n);
  let tickets = 0n;
  const expected = cases.map(() => Q(0n));
  cert.entries.forEach((e, i) => {
    const name = `entry ${i + 1}`;
    const p = read(e.probability, `${name} probability`);
    must(p[0] > 0n, `${name} probability is positive`);
    must(
      Number.isSafeInteger(e.tickets) && e.tickets > 0,
      `${name} ticket count is a positive integer`,
    );
    must(
      cmp(p, Q(BigInt(e.tickets), BigInt(cert.totalTickets))) === 0,
      `${name} tickets equal its probability`,
    );
    must(
      Object.values(e.table).every((b) => b === 0 || b === 1),
      `${name} table holds bits`,
    );
    tickets += BigInt(e.tickets);
    sum = plus(sum, p);
    const reached = new Set();
    cases.forEach((c, j) => {
      const r = walk(atlas, cert.mode, c, e.table);
      must(!r.need, `${name} has an instruction for ${r.need}`);
      must(!r.fracture, `${name} keeps ${c.id} intact`);
      must(
        r.points === e.scores[j],
        `${name} scores ${e.scores[j]} in ${c.id} (recomputed ${r.points})`,
      );
      r.used.forEach((k) => reached.add(k));
      expected[j] = plus(expected[j], times(p, r.points));
    });
    must(
      Object.keys(e.table).every((k) => reached.has(k)),
      `${name} lists only reachable histories`,
    );
  });
  must(cmp(sum, Q(1n)) === 0, "probabilities sum to one");
  must(
    tickets === BigInt(cert.totalTickets),
    "ticket counts sum to totalTickets",
  );
  cases.forEach((c, j) => {
    must(
      cmp(expected[j], value) >= 0,
      `expected score in ${c.id} (${str(expected[j])}) is at least ${str(value)}`,
    );
    must(
      cert.expected[c.id] === str(expected[j]),
      `stated expectation in ${c.id} is ${str(expected[j])}`,
    );
  });
  const q = cases.map((c) => read(cert.worldDistribution[c.id], `q(${c.id})`));
  must(
    Object.keys(cert.worldDistribution).length === cases.length,
    "q names only listed cases",
  );
  must(
    cmp(q.reduce(plus, Q(0n)), Q(1n)) === 0,
    "world distribution sums to one",
  );
  const upper = read(cert.upperBound, "upperBound");
  must(cmp(upper, value) === 0, "upper bound equals the guaranteed value");
  cert.entries.forEach((e, i) => {
    const avg = e.scores.reduce((s, x, j) => plus(s, times(q[j], x)), Q(0n));
    must(
      cmp(avg, upper) === 0,
      `entry ${i + 1} attains the upper bound against q`,
    );
  });
  const tight = cases
    .filter((_, j) => cmp(expected[j], value) === 0)
    .map((c) => c.id);
  must(
    JSON.stringify(tight) === JSON.stringify(cert.tight),
    "tight list is exact",
  );

  /*
   * Absent policies: depth-first search over whole instruction tables for any
   * safe policy whose q-average exceeds the bound. A branch closes only when a
   * case fractures or when points so far plus every remaining weight cannot
   * exceed the bound. Both reasons hold for every completion of the branch.
   */
  const den = q.reduce((l, x) => (l / gcd(l, x[1])) * x[1], upper[1]);
  const Qi = q.map((x) => (x[0] * den) / x[1]);
  const U = (upper[0] * den) / upper[1];
  const rest = atlas.weights.map((_, b) =>
    BigInt(atlas.weights.slice(b).reduce((a, x) => a + x, 0)),
  );
  const table = {};
  const stats = { nodes: 0, fractured: 0, bounded: 0, completed: 0 };
  const limit = Number(process.env.CHECK_LIMIT || 20000000);
  const order = cases
    .map((_, j) => j)
    .sort((a, b) => (Qi[b] > Qi[a] ? 1 : Qi[b] < Qi[a] ? -1 : a - b));
  const dfs = () => {
    if (++stats.nodes > limit)
      throw new Rejected(
        `coverage finished within ${limit} nodes (uncertain: lower bound ${str(value)} stands, upper bound unproved)`,
      );
    let need = null;
    let needBeat = 99;
    let bound = 0n;
    for (const j of order) {
      const r = walk(atlas, cert.mode, cases[j], table);
      if (r.fracture) return void stats.fractured++;
      bound += Qi[j] * (BigInt(r.points) + (r.need ? rest[r.beat] : 0n));
      if (r.need && r.beat < needBeat) [need, needBeat] = [r.need, r.beat];
    }
    if (bound <= U) return void stats.bounded++;
    if (!need) {
      stats.completed++;
      throw new Rejected(
        `no safe policy exceeds ${str(upper)} against q; counterexample ${JSON.stringify(table)}`,
      );
    }
    for (const bit of [0, 1]) {
      table[need] = bit;
      dfs();
    }
    delete table[need];
  };
  dfs();
  return {
    accepted: true,
    mode: cert.mode,
    underwater: cert.underwater,
    value: cert.value,
    coverage: stats,
  };
}
/** Replays a refutation tree for "No safe policy". */
function verifyRefutation(atlasText, doc) {
  const atlas = JSON.parse(atlasText);
  const cases = caseList(atlas, doc.underwater === true);
  const table = {};
  let leaves = 0;
  (function descend(n) {
    if (n.case) {
      const c = cases.find((x) => x.id === n.case);
      must(
        c && walk(atlas, doc.mode, c, table).fracture,
        `leaf ${n.case} fractures under ${JSON.stringify(table)}`,
      );
      leaves++;
      return;
    }
    must(
      typeof n.key === "string" && !(n.key in table),
      "branch names a fresh history",
    );
    must(n.zero && n.one, `both instructions are excluded for ${n.key}`);
    table[n.key] = 0;
    descend(n.zero);
    table[n.key] = 1;
    descend(n.one);
    delete table[n.key];
  })(doc.refutation);
  return { accepted: true, statement: "No safe policy", leaves };
}
module.exports = { verify, verifyRefutation, walk, caseList, Rejected };
if (require.main === module) {
  try {
    const [atlasFile, certFile] = process.argv.slice(2);
    const text = fs.readFileSync(atlasFile, "utf8");
    const doc = JSON.parse(fs.readFileSync(certFile, "utf8"));
    console.log(
      JSON.stringify(
        doc.refutation ? verifyRefutation(text, doc) : verify(text, doc),
        null,
        2,
      ),
    );
  } catch (e) {
    console.log(
      JSON.stringify(
        { accepted: false, firstRejectedStatement: e.message },
        null,
        2,
      ),
    );
    process.exitCode = 1;
  }
}
