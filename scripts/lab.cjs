/* Offline laboratory. Run without arguments for help. */
const fs = require("node:fs");
const path = require("node:path");
const { parseAtlas, MODES } = require("../dist/domain/atlas");
const S = require("../dist/domain/search");
const G = require("../dist/domain/guarantee");
const R = require("../dist/domain/rules");
const { generate } = require("../dist/domain/generate");
const help = `node scripts/lab.cjs <atlas.json> <command> [args]
  validate                       canonical form and revision
  search <mode> [underwater]     every safe vector, best pure policy
  certificate <mode> [underwater] [out.json]
  compare [underwater]           keeper, pure and lottery for all modes
  keeper                         full-knowledge comparison
  map <mode>                     information map for the best pure policy
  conflict <mode> <beat> [table.json]   smallest jointly unsafe world set
  independent <mode>             one draw per seat instead of a shared draw
  refute <mode>                  exclusion tree when nothing is safe
  play <mode> <world> <bits>     e.g. play iris D 00,10,01 (iris then echo)
node scripts/lab.cjs generate <seed> [worlds] [beats] [doomed]`;
const [file, command, ...args] = process.argv.slice(2);
function run() {
  if (file === "generate")
    return generate(Number(command), {
      worlds: Number(args[0] || 4),
      beats: Number(args[1] || 2),
      doomed: args[2] === "doomed",
    });
  if (!file || !command) return help;
  const { atlas, canonical, revision, bytesSha } = parseAtlas(
    fs.readFileSync(file),
  );
  const mode = args[0];
  const wet = args.includes("underwater");
  const needMode = () => {
    if (!MODES.includes(mode)) throw Error("Mode is silent, iris or echo");
  };
  const best = (orEmpty = false) => {
    needMode();
    const { best } = S.search(atlas, mode);
    if (!best && orEmpty) return {};
    if (!best) throw Error("No safe policy");
    return best.table;
  };
  switch (command) {
    case "validate":
      return { revision, bytesSha, canonical: JSON.parse(canonical) };
    case "search":
      needMode();
      return S.search(atlas, mode, R.casesOf(atlas, wet));
    case "certificate": {
      needMode();
      const a = G.analyse(atlas, revision, mode, wet);
      const doc = a.certificate ?? {
        mode,
        underwater: wet,
        status: "No safe policy",
        refutation: S.refute(atlas, mode, R.casesOf(atlas, wet)),
      };
      const out = args.find((x) => x.endsWith(".json"));
      if (!out) return doc;
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, JSON.stringify(doc, null, 2) + "\n");
      return { written: out, value: doc.value ?? null };
    }
    case "compare":
      return {
        title: atlas.title,
        revision,
        keeper: S.keeper(atlas),
        ...G.compare(atlas, revision, args[0] === "underwater"),
      };
    case "keeper":
      return S.keeper(atlas);
    case "map":
      return S.informationMap(atlas, mode, best());
    case "conflict":
      return S.conflict(
        atlas,
        mode,
        args[2] ? JSON.parse(fs.readFileSync(args[2])) : best(args[1] === "1"),
        Number(args[1]),
      );
    case "independent":
      needMode();
      return G.independentDraw(
        atlas,
        G.analyse(atlas, revision, mode).certificate,
      );
    case "refute":
      needMode();
      return { mode, refutation: S.refute(atlas, mode) };
    case "play": {
      const w = atlas.worlds.find((x) => x.id === args[1]);
      const trace = args[2]
        .split(",")
        .map((p) => ({ iris: +p[0], echo: +p[1] }));
      return {
        world: w.id,
        histories: trace.map((_, t) =>
          ["iris", "echo"].map(
            (s) => R.history(atlas, w, w.link, s, trace.slice(0, t), mode).key,
          ),
        ),
        ...R.score(atlas.weights, w.tiles, trace),
      };
    }
    default:
      throw Error(help);
  }
}
try {
  const r = run();
  console.log(typeof r === "string" ? r : JSON.stringify(r, null, 2));
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
