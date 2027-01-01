/*
 * Part D bench.
 *   seal <appeal-dir> <original.json> <changed.json> <prediction.txt>
 *   run  <appeal-dir>                 measures both cases and first differences
 *   counterexample                    smallest atlas where a lottery beats any single policy
 * A sealed prediction is hashed and can never be overwritten by this tool.
 */
const fs = require("node:fs");
const path = require("node:path");
const { parseAtlas, MODES, sha256 } = require("../dist/domain/atlas");
const G = require("../dist/domain/guarantee");
const S = require("../dist/domain/search");
const R = require("../dist/domain/rules");
const { random } = require("../dist/domain/generate");
const [command, dir, ...rest] = process.argv.slice(2);
const read = (f) => parseAtlas(fs.readFileSync(f));
function measure(r) {
  return Object.fromEntries(
    MODES.map((mode) => {
      const a = G.analyse(r.atlas, r.revision, mode);
      return [
        mode,
        {
          safeVectors: a.catalogue.count,
          pureFloor: a.catalogue.best?.floor ?? null,
          value: a.certificate?.value ?? null,
          tight: a.certificate?.tight ?? [],
          vectors: a.catalogue.policies.map((p) => p.scores.join()),
          certificate: a.certificate,
        },
      ];
    }),
  );
}
function histories(r, mode) {
  const out = {};
  for (const c of R.casesOf(r.atlas))
    for (const seat of ["iris", "echo"])
      (out[`${seat}/${c.world[seat][0]}//_`] ??= []).push(c.id);
  const best = S.search(r.atlas, mode).best;
  if (best)
    for (const c of R.casesOf(r.atlas))
      R.play(r.atlas, c, best.table, mode)
        .keys.slice(1)
        .forEach((k) => {
          for (const s of ["iris", "echo"])
            if (!(out[k[s]] ??= []).includes(c.id)) out[k[s]].push(c.id);
        });
  return out;
}
if (command === "seal") {
  const [a, b, p] = rest;
  fs.mkdirSync(dir, { recursive: true });
  read(a);
  read(b);
  const text = fs.readFileSync(p, "utf8");
  const seal = {
    sealedAt: new Date().toISOString(),
    predictionSha256: sha256(text),
    prediction: text,
    original: sha256(fs.readFileSync(a)),
    changed: sha256(fs.readFileSync(b)),
  };
  fs.writeFileSync(
    path.join(dir, "prediction.json"),
    JSON.stringify(seal, null, 1),
    { flag: "wx" },
  );
  fs.copyFileSync(
    a,
    path.join(dir, "original.json"),
    fs.constants.COPYFILE_EXCL,
  );
  fs.copyFileSync(
    b,
    path.join(dir, "changed.json"),
    fs.constants.COPYFILE_EXCL,
  );
  console.log(`Sealed ${seal.predictionSha256}`);
} else if (command === "run") {
  const seal = JSON.parse(fs.readFileSync(path.join(dir, "prediction.json")));
  if (sha256(seal.prediction) !== seal.predictionSha256)
    throw Error("The sealed prediction was altered");
  const [o, c] = ["original.json", "changed.json"].map((f) =>
    read(path.join(dir, f)),
  );
  const [x, y] = [measure(o), measure(c)];
  const result = {
    measuredAt: new Date().toISOString(),
    predictionSha256: seal.predictionSha256,
    modes: {},
  };
  for (const m of MODES) {
    const [hx, hy] = [histories(o, m), histories(c, m)];
    const keys = [...new Set([...Object.keys(hx), ...Object.keys(hy)])].sort(
      (p, q) =>
        p.split("/")[1].length - q.split("/")[1].length || (p < q ? -1 : 1),
    );
    const k = keys.find((z) => String(hx[z]) !== String(hy[z]));
    result.modes[m] = {
      original: {
        safeVectors: x[m].safeVectors,
        pureFloor: x[m].pureFloor,
        value: x[m].value,
        tight: x[m].tight,
      },
      changed: {
        safeVectors: y[m].safeVectors,
        pureFloor: y[m].pureFloor,
        value: y[m].value,
        tight: y[m].tight,
      },
      firstChangedHistory: k
        ? {
            history: k,
            originalWorlds: hx[k] ?? [],
            changedWorlds: hy[k] ?? [],
          }
        : null,
      firstRemovedVector:
        x[m].vectors.find((v) => !y[m].vectors.includes(v)) ?? null,
      firstAddedVector:
        y[m].vectors.find((v) => !x[m].vectors.includes(v)) ?? null,
    };
    for (const [n, z] of [
      ["original", x],
      ["changed", y],
    ])
      if (z[m].certificate)
        fs.writeFileSync(
          path.join(dir, `certificate-${n}-${m}.json`),
          JSON.stringify(z[m].certificate, null, 1),
        );
  }
  fs.writeFileSync(
    path.join(dir, `result-${Date.now()}.json`),
    JSON.stringify(result, null, 1),
    { flag: "wx" },
  );
  console.log(JSON.stringify(result, null, 1));
} else if (command === "counterexample") {
  const next = random(1);
  const pick = (s) => s[Math.floor(next() * s.length)];
  const str = (s, n) => Array.from({ length: n }, () => pick(s)).join("");
  for (let tries = 1; ; tries++) {
    const atlas = {
      title: "Smallest lottery advantage",
      weights: [1, 1],
      sendAfter: 1,
      worlds: ["A", "B"].map((id) => ({
        id,
        place: `Street ${id}`,
        iris: str("01", 2),
        echo: str("01", 2),
        link: "clear",
        tiles: [str("+-X", 4), str("+-X", 4)],
      })),
    };
    const a = G.analyse(
      atlas,
      parseAtlas(JSON.stringify(atlas)).revision,
      "silent",
    );
    if (
      !a.certificate ||
      a.certificate.value === String(a.catalogue.best.floor)
    )
      continue;
    console.log(
      JSON.stringify(
        {
          tries,
          atlas,
          pureFloor: a.catalogue.best.floor,
          lottery: a.certificate.value,
          minimality:
            "An atlas needs two worlds and two beats of weight at least one, so two worlds with weight sum two is the smallest legal case. Nothing smaller exists to exclude.",
          certificate: a.certificate,
        },
        null,
        1,
      ),
    );
    break;
  }
} else console.log("seal | run | counterexample");
