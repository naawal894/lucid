/* Builds docs/Lucid-Report.pdf from recorded evidence. */
const fs = require("node:fs");
const { chromium } = require("playwright-core");
const J = (n) => JSON.parse(fs.readFileSync(`evidence/${n}.json`));
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
const table = (head, rows) =>
  `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
const shot = (n, cap, cls = "") =>
  `<figure class="${cls}"><img src="data:image/png;base64,${fs.readFileSync(`evidence/screens/${n}.png`).toString("base64")}"><figcaption>${cap}</figcaption></figure>`;
const cmp = (a) => {
  const d = J(`compare-${a}`),
    w = J(`compare-${a}-underwater`);
  return d.modes.map((m, i) => [
    m.mode,
    m.safeVectors,
    m.pureFloor,
    m.value,
    m.gainOverSilence,
    w.modes[i].value,
  ]);
};
const H = [
  "Line",
  "Safe score vectors",
  "Best single policy",
  "Best shared lottery",
  "Gain over silent",
  "Lottery after one line may be lost",
];
const W = J("workload-summary"),
  D = J("database-drill"),
  P = J("paired-observations"),
  A = J("appeal"),
  R = J("release-drill"),
  X = J("counterexample");
const ol = J("official-lantern"),
  ot = J("official-tidal");
const kind = (k) => [
  k,
  W.healthy.kinds[k].requests,
  W.healthy.kinds[k].p95,
  W.broken.kinds[k].p95,
];
const ms = (plan) => plan.at(-1).replace("Execution Time: ", "");
const html = `<!doctype html><meta charset="utf-8"><title>Lucid report</title><style>
@page{size:A4;margin:18mm 17mm}body{font:10.5pt/1.5 "Segoe UI",sans-serif;color:#16202b}h1{font:400 28pt Georgia;margin:0 0 4pt}h2{font:400 17pt Georgia;margin:22pt 0 4pt;break-after:avoid}h3{font-size:11pt;margin:12pt 0 2pt;break-after:avoid}table{border-collapse:collapse;width:100%;margin:8pt 0;break-inside:avoid;font-size:9.5pt}th,td{text-align:left;padding:4pt 8pt 4pt 0;border-bottom:.6pt solid #b8c2cc;vertical-align:top}th{color:#465564;font-weight:600}code{font:9pt Consolas}figure{margin:10pt 0;break-inside:avoid}img{max-width:100%;max-height:210mm;border:.6pt solid #b8c2cc}figcaption{color:#465564;font-size:9pt}.phones{display:flex;gap:10mm}.phones figure{width:48%}.phones img{max-height:120mm}li{margin:2pt 0}.fill{border-bottom:.6pt solid #16202b;display:inline-block;width:60mm}</style>
<h1>Lucid: the city that can be remembered only once</h1>
<p>CS 301 L, Full Stack Web Development Lab, final examination, 1 January 2027<br>Student ID: <span class="fill">&nbsp;</span></p>
<h2>What was asked, and the answers</h2>
<p>Two guides protect a memory. Iris sees light, Echo hears sound, and neither knows what the other knows. The council asked three questions.</p>
<h3>Did the demonstration work because the software knew the street?</h3>
<p>The starter did leak. Guides could see the journal version, which goes up when the partner submits. The new system does not. In ${P.eligiblePairs} pairs of runs where a guide should see the same thing, responses, refusals, receipts and live events were the same at all ${P.comparisons} decision points compared. One pair was also compared in real Chrome, including the page and its stored data. When a cue really differed, both tests noticed.</p>
<h3>Is drawing instructions from a hat better than one fixed pair?</h3>
<p>Yes. In Lantern Canal with a silent line, the best single pair guarantees 3. A shared draw of four pairs guarantees 15/2. The smallest example has two worlds with weights 1 and 1: one pair guarantees ${X.pureFloor}, the draw guarantees ${X.lottery}. Both guides must share one draw. If each draws alone on Tidal, world M fractures with probability 31/81.</p>
<h3>Which way should the line run?</h3>
<p>Iris should send, in both atlases. Both directions give the same value, and the paper prefers Iris on a tie. If the council may cut one more line, the line gives no gain and silent is recommended.</p>
<h2>Part A: what is possible</h2>
<h3>Lantern Canal (a keeper who knows the world could guarantee ${J("compare-lantern").keeper.floor})</h3>${table(H, cmp("lantern"))}
<h3>The Rooms Below the Tide (keeper: ${J("compare-tidal").keeper.floor})</h3>${table(H, cmp("tidal"))}
<p>Values are exact fractions. Each has two proofs that meet: a lottery that gives every world at least that value, and a mix of worlds against which no safe policy does better. A separate checker, which shares no code with the service, accepted all 12 certificates. It rejected the altered one with: <code>${esc(J("cert-altered-verdict").firstRejectedStatement)}</code>.</p>
<p>The search was compared with plain enumeration on 60 seeded atlases. Every score vector and every winning table matched. The proof of each shortcut is in <code>docs/SEARCH.md</code>.</p>
<h3>Worked example</h3>
<p>The supplied canal recording plays 00, 10, 01 in world D. Entry 2i + e of each tile gives +, -, +. With weights 1, 2, 6 the score is 1 + 0 + 6 = 7.</p>
<h3>Why a keeper's plan can be impossible</h3>
<p>In <code>fixtures/same-iris.json</code>, worlds A and B show Iris the same light. World A needs her to hold and world B needs her to release. A keeper scores 2 in both. Iris has one history, <code>iris/0//_</code>, so she cannot do both, and no safe policy exists.</p>
${shot("keeper-1366-certificates", "Certificates page: both bounds for the chosen line.")}
<h2>Part B: the performance</h2>
<p>React, Redux and client-side routes cover the atlas, theatre, policy lab, certificates and archive. Each account signs in separately. Guides choose per beat, and a choice is sealed once accepted.</p>
<div class="phones">${shot("echo-390-message", "Echo at 390 px. Cues are text, and the message is explained.")}${shot("iris-390-offline", "Iris offline. The draft waits and is checked before sending.")}</div>
<p>If a reply is lost, the browser asks the server whether that exact command was accepted. If another window already chose a different bit, the draft is marked superseded. Nobody has to repeat an accepted choice.</p>
<h3>Official dives (recorded in test mode, ticket 0)</h3>
${table(
  ["Atlas", "Score", "Expected", "Guarantee", "Probability of each score"],
  [
    ["Lantern, world A", ol],
    ["Tidal, world K", ot],
  ].map(([n, o]) => [
    n,
    o.realised,
    o.expected,
    o.guarantee,
    o.realisedScores.map((r) => `${r.score}: ${r.probability}`).join(", "),
  ]),
)}
<p>The guarantee is an average fixed before the draw. One performance can score lower.</p>
${shot("keeper-1366-lab", "Policy lab at 1366 px: score matrix, supporting run and side-by-side policies.")}
<h2>Part C: the distributed theatre</h2>
<p>NestJS, PostgreSQL with TypeORM migrations, Redis Streams, two API replicas and two workers. One transaction stores the choice, state, receipt and outbox event. Journal tables refuse updates and deletes.</p>
<ul><li><b>Races.</b> Twelve rounds raced both final choices, a competing choice, a retry, a stale request and publication. The independent history checker found a legal order every time and rejected an altered copy.</li>
<li><b>Worker crashes.</b> One was killed after saving and before acknowledging, one after sending and before recording. Each dive ended with one result.</li>
<li><b>Fencing.</b> A worker that woke after losing its lease was refused by the database.</li></ul>
<h3>The appeal</h3>
${table(
  ["Archive sequence", "Same choices now earn", "Reason"],
  A.interpretations
    .sort((a, b) => a.sequence - b.sequence)
    .map((i) => [
      i.sequence || "0, original",
      i.final ?? "No score",
      i.reason ?? "Intact",
    ]),
)}
<h3>Workload: 1,500 requests, 30 clients, seed ${W.healthy.seed}</h3>
${table(["Request", "Count", "p95 healthy (ms)", "p95 with failures (ms)"], ["live read", "choice", "retry", "historical read", "policy job"].map(kind))}
<p>${W.hardware.cpu}, ${W.hardware.memoryGiB} GiB, ${W.hardware.os}. Unexpected failures: ${W.healthy.unexpectedFailures} healthy, ${W.broken.unexpectedFailures} with failures. In the second run one API replica was killed and both workers were stopped. After recovery all ${W.broken.reconciliation.decisions} decisions had a receipt and a projection. The target was p95 below 500 ms.</p>
<p>Serving a cue took ${W.cost.cueP95IdleMs} ms at p95 when idle and ${W.cost.cueP95WhileSolvingMs} ms while guarantees were being calculated. A full Tidal comparison took about ${Math.round(W.cost.guaranteeMedianMs)} ms (${W.cost.guaranteesCalculated} samples). Searches run in separate threads.</p>
<h3>Database</h3>
<p>Over ${D.index.decisions.toLocaleString("en")} decisions, an index on time cut an archive query from ${ms(D.index.planBefore)} to ${ms(D.index.planAfter)}. Inserting 10,000 rows went from ${D.index.insert10000Ms.withoutIndex} ms to ${D.index.insert10000Ms.withIndex} ms. No screen needs that query, so the index is not kept. A copied database, started with empty Redis, reproduced the published dive exactly.</p>
<h3>Release decision</h3>
${table(
  ["Stage", "Promoted", "Canal score check"],
  R.map((r) => [
    r.stage,
    r.promote ? "Yes" : "No, halted",
    r.checks.find((c) => c.name.startsWith("canal")).detail,
  ]),
)}
<p>The candidate answered every health check but scored tiles wrongly. The gate stopped it.</p>
<h2>Part D: ready for the live appeal</h2>
<p><code>scripts/appeal.cjs</code> seals a prediction with a hash, runs the original and changed atlas, and reports the first history, vector and bound that differ. A practice case is in <code>evidence/appeal-practice</code>. The live prediction, interface change, service change and incident are done with the examiner.</p>
<h2>What was not done</h2>
<ul><li>Docker, GitHub Actions, Prometheus, Grafana and trace viewing are written but were not run, because this computer has no Docker. The same programs were run directly with PostgreSQL 17 and Memurai, a Redis-compatible server. Alert conditions were measured by the workload script, not by Prometheus.</li>
<li>The restore used a copy of the stopped database, not <code>pg_dump</code>.</li>
<li>No image was published, and no repository or live Agile board exists yet. The board in <code>docs/ENGINEERING.md</code> was written after the work.</li>
<li>No person tested the lost-message screen. That exhibit needs a real reader.</li></ul>
<h2>AI assistance</h2>
<p>The paper permits AI tools. Claude Code wrote this implementation, its tests and this report. Results were checked by automated tests, by independent checkers and by hand calculation of the rehearsal score. Nine defects found in the starter and four mistakes made on the way are listed in <code>docs/ENGINEERING.md</code>.</p>
<h2>Run it</h2>
<p><code>npm ci</code>, <code>npm run build</code>, <code>npm run local</code>, then open http://127.0.0.1:8080. All 67 tests: <code>npm test</code>. The README lists one command per exhibit.</p>`;
(async () => {
  const b = await chromium.launch({ channel: "chrome" });
  const p = await b.newPage();
  await p.setContent(html);
  await p.pdf({
    path: "docs/Lucid-Report.pdf",
    format: "A4",
    printBackground: true,
    displayHeaderFooter: true,
    headerTemplate: "<span></span>",
    footerTemplate:
      '<div style="font:8px sans-serif;width:100%;text-align:center"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
  });
  await b.close();
})();
