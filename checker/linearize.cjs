"use strict";
/*
 * Independent linearizability checker for one dive. No production imports.
 * Usage: node checker/linearize.cjs history.json
 * Input: { beats, initial?, operations:[{ op, client, order, key, actor,
 *   args:{action,beat,bit,seat,version}, invoked, completed|null,
 *   response:{status, body?}|null, receipt?:{status}|null }], final? }
 * An operation with no response is classified by its durable receipt: with a
 * receipt it must take effect; with receipt null it must not; if the receipt
 * is unknown (undefined) both are tried.
 */
const fs = require("node:fs");
const start = (h) => ({
  phase: "Asleep",
  version: 0,
  done: 0,
  pending: {},
  trace: [],
  receipts: {},
  ...h.initial,
});
const clone = (s) => JSON.parse(JSON.stringify(s));
/** Sequential specification. Returns [status, body, nextState]. */
function step(s, o, beats) {
  const a = o.args;
  const meaning = JSON.stringify([
    a.action,
    a.seat ?? null,
    a.beat ?? null,
    a.bit ?? null,
    a.version ?? null,
  ]);
  const id = o.actor + "|" + o.key;
  const old = s.receipts[id];
  if (old) return old.meaning === meaning ? [200, old.body, s] : [409, null, s];
  if (o.actor !== (a.action === "choose" ? a.seat : "keeper"))
    return [403, null, s];
  const n = clone(s);
  let body;
  if (a.action === "open") {
    if (s.phase !== "Asleep") return [409, null, s];
    n.phase = "Dreaming";
    body = { action: "open", version: 1 };
  } else if (a.action === "choose") {
    if (
      s.phase !== "Dreaming" ||
      a.beat !== s.done + 1 ||
      s.pending[a.seat] !== undefined
    )
      return [409, null, s];
    n.pending[a.seat] = a.bit;
    if (Object.keys(n.pending).length === 2) {
      n.trace.push([n.pending.iris, n.pending.echo]);
      n.pending = {};
      if (++n.done === beats) n.phase = "Awake";
    }
    body = { action: "choose", beat: a.beat, bit: a.bit, status: "sealed" };
  } else {
    if (s.phase !== "Awake" || a.version !== s.version) return [409, null, s];
    n.phase = "Published";
    body = { action: "publish", version: s.version + 1 };
  }
  n.version++;
  n.receipts[id] = { meaning, body };
  return [200, body, n];
}
const agree = (want, got) =>
  !want ||
  Object.keys(got || {}).every(
    (k) => want[k] === undefined || want[k] === got[k],
  );
function search(h, ops, checkFinal) {
  const contradictions = [];
  const seen = new Set();
  const go = (left, s, order) => {
    if (!left.length) {
      const f = checkFinal && h.final;
      if (
        f &&
        (f.version !== s.version ||
          f.phase !== s.phase ||
          JSON.stringify(f.trace) !== JSON.stringify(s.trace))
      ) {
        contradictions.push({
          after: order,
          state: `v${s.version} ${s.phase}`,
          why: "final state differs",
        });
        return null;
      }
      return order;
    }
    const memo = left.map((o) => o.op).join() + JSON.stringify(s);
    if (seen.has(memo)) return null;
    seen.add(memo);
    for (const o of left) {
      // o may be next only if no other remaining operation completed before it began
      if (
        left.some(
          (x) => x !== o && x.completed != null && x.completed < o.invoked,
        )
      )
        continue;
      const rest = left.filter((x) => x !== o);
      const [status, body, next] = step(s, o, h.beats);
      if (o.response) {
        if (o.response.status !== status || !agree(o.response.body, body)) {
          contradictions.push({
            after: order,
            state: `v${s.version} ${s.phase} beat ${s.done + 1}`,
            operation: o.op,
            specification: { status, body },
            recorded: o.response,
          });
          continue;
        }
        const r = go(rest, next, [...order, o.op]);
        if (r) return r;
      } else {
        if (o.receipt !== null && status === 200) {
          const r = go(rest, next, [...order, o.op]);
          if (r) return r;
        }
        if (!o.receipt) {
          const r = go(rest, s, [...order, `${o.op} (no effect)`]);
          if (r) return r;
        }
      }
    }
    return null;
  };
  const order = go(ops, start(h), []);
  return { order, contradictions };
}
function check(h) {
  if (h.operations.length > 8)
    throw Error("Histories are limited to eight operations");
  const ops = [...h.operations].sort(
    (a, b) => a.invoked - b.invoked || (a.op < b.op ? -1 : 1),
  );
  const all = search(h, ops, true);
  if (all.order) return { linearizable: true, legalOrder: all.order };
  for (let n = 1; n <= ops.length; n++) {
    const r = search(h, ops.slice(0, n), false);
    if (!r.order)
      return {
        linearizable: false,
        failingPrefix: ops.slice(0, n).map((o) => o.op),
        contradictions: r.contradictions,
      };
  }
  return {
    linearizable: false,
    failingPrefix: ops.map((o) => o.op),
    contradictions: all.contradictions,
  };
}
module.exports = { check, step };
if (require.main === module) {
  const r = check(JSON.parse(fs.readFileSync(process.argv[2], "utf8")));
  console.log(JSON.stringify(r, null, 2));
  process.exitCode = r.linearizable ? 0 : 1;
}
