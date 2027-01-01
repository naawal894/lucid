/*
 * Business rehearsal used before promotion. A service that merely answers is
 * not enough: the canal recording must score nine, guides must stay blind to
 * the journal and a worker must store every projection.
 * BASE_URL=... node scripts/gate.cjs      exit 1 = do not promote
 */
const fs = require("node:fs");
const { perform, call, logins, base } = require("./client.cjs");
async function gate(at = base) {
  const checks = [];
  const add = (name, pass, detail) =>
    checks.push({ name, pass: Boolean(pass), detail });
  try {
    const id = `gate-${Date.now()}`;
    const ready = await call(`${at}/ready`);
    add("service is reachable", ready.ok, ready.node);
    const tokens = await logins(at);
    const lantern = (await call(`${at}/api/atlases`, tokens.keeper)).items.find(
      (a) => a.title === "Lantern Canal",
    ).revision;
    const r = await perform(
      JSON.parse(fs.readFileSync("data/canal.json")),
      id,
      { at, tokens, atlas: lantern },
    );
    const want = JSON.parse(fs.readFileSync("fixtures/gate.json"));
    add(
      "canal recording keeps its known score",
      r.final.result.final === want.score,
      `expected ${want.score}, got ${r.final.result.final}`,
    );
    add(
      "guide projection has no journal version",
      r.steps
        .slice(0, -1)
        .every((s) => !("version" in s.iris) && !("world" in s.echo)),
    );
    let stored = 0;
    for (let i = 0; i < 50 && stored < 8; i++) {
      stored = (await call(`${at}/api/dive/${id}/bulletins`, tokens.keeper))
        .length;
      if (stored < 8) await new Promise((x) => setTimeout(x, 200));
    }
    add("workers stored eight projections", stored === 8, `${stored}`);
  } catch (e) {
    add("rehearsal completed", false, e.message);
  }
  return { promote: checks.every((c) => c.pass), checks };
}
module.exports = { gate };
if (require.main === module)
  gate().then((r) => {
    console.log(JSON.stringify(r, null, 1));
    process.exitCode = r.promote ? 0 : 1;
  });
