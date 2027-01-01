"use strict";
/* Independent bitemporal replay. node checker/reinterpret.cjs export.json */
const fs = require("node:fs");
function replay({ weights, tiles, trace, corrections }, seq) {
  const applicable = corrections
    .filter((c) => c.seq <= seq)
    .sort((a, b) => b.seq - a.seq);
  let run = 0,
    misses = 0,
    dead = false;
  return trace.map(([i, e], n) => {
    const c = applicable.find((x) => n + 1 >= x.from && n + 1 < x.to);
    const full = c ? c.tiles[n + 1 - c.from] : tiles[n];
    const t = full.charAt(i * 2 + e);
    misses = t === "-" ? misses + 1 : 0;
    if (t === "X" || misses === 2) dead = true;
    if (t === "+") run += weights[n];
    return {
      beat: n + 1,
      fullTile: full,
      tile: t,
      accumulated: run,
      fractured: dead,
      source: c ? c.seq : 0,
    };
  });
}
module.exports = { replay };
if (require.main === module) {
  const d = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  const max = Math.max(0, ...d.corrections.map((c) => c.seq));
  for (let s = 0; s <= max; s++)
    console.log(JSON.stringify({ sequence: s, rows: replay(d, s) }));
}
