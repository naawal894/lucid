# Engineering record

## Decisions

**ADR 1: guides refer to beats, not versions.** The starter used one version for everyone. It rises when the partner submits, so it is a hidden signal. Cost: two reference kinds in one API.

**ADR 2: PostgreSQL everywhere.** The starter used SQL.js locally and PostgreSQL in Docker, with different locking. One database means local tests exercise the real locks. Cost: a larger first install.

**ADR 3: snapshots instead of event deltas for the live view.** Simple to prove private and simple to resume. Cost: each open stream polls PostgreSQL every 400 ms. At larger scale use LISTEN/NOTIFY.

**Index trade-off.** `decision_at` made an "as of this time" archive query much faster but slowed inserts. No screen uses that query, so it is not kept. Single-dive history already uses the primary key. Numbers are in `evidence/database-drill.json`.

## Defects found in the starter

| Defect | Effect | Regression check |
|---|---|---|
| Search sorted each score vector | Different worlds were merged | domain: permuted vectors stay distinct |
| No final tie-break; list cut to 12 | Winner not canonical, lottery could miss policies | domain: 60-seed comparison |
| Lottery used approximate play and decimals | Value not exact | checker: certificates |
| Cached reads ignored `?at=` | Wrong history returned | integration: earlier view stays frozen |
| Guides saw `version`; the feed sent every partner action | Hidden signal | integration and browser: curtain |
| Retry returned current state | Original receipt lost | integration: retry after the dream advances |
| Same key with another bit was accepted | Conflicting meaning hidden | integration: same test |
| Notes removed by text, last write won | Concurrent note lost | domain: notes |
| Worker never reclaimed pending messages | Projections lost after a crash | integration: worker crashes |

## Mistakes made during this build

| Expected | Observed | Resolution |
|---|---|---|
| Canal recording scores 9 | Gate refused the good release and passed the broken one | Hand calculation gives 7. The fixture was wrong, not the service |
| A replayed receipt equals the original | `jsonb` reordered its keys | Column changed to `json` |
| Separate draws fracture Lantern | They only lower its average | Tidal shows the fracture: 31/81 in world M |
| Enumeration test finishes for all sizes | Three-beat underwater cases exploded | Plain enumeration limited to sizes it can finish |
| Image passes the security scan | Trivy halted it: critical CVE-2026-137199 in the npm bundled with the base image | npm removed from the runtime image; the service never used it |
| Prometheus reads all four instances | It rejected both workers: no content type on their metrics | Header added; the integration test now checks it |
| Newest view wins on every screen | The replay test showed a guide's published view sorted before the last beat | Guide views are ordered by phase, then beat; replay test added |

## AI assistance

Claude Code (Claude Opus 5.6) read the paper and the starter and wrote this implementation, its tests and these documents in one session on 1 January 2027. The paper permits AI tools. Claims were checked by running the tests, an independent checker, and hand calculation of the rehearsal scores. The student should record here what they reviewed and decided:

- Reviewed by:
- Parts checked by hand:
- Decisions changed:

## Board

Definition of done: acceptance check automated, suites green, documented. The live board is https://github.com/users/naawal894/projects/1. Its items were written up after the work, not tracked live.

| Item | Acceptance | Depends on | State |
|---|---|---|---|
| Keeper gets an exact guarantee | Checker accepts all 12 certificates | none | Done |
| Guide sees only authorised facts | Curtain tests pass | dive service | Done |
| Choice survives a lost reply | Browser journey 2 | receipts | Done |
| Resident appeals a tile | Appeal test | archive | Done |
| Engineer survives lost parts | Workload, broken run | workers | Done |
| Release halts on a wrong score | Release drill | gate | Done |
| Stack runs in Docker | `docker compose up` and gate pass | Dockerfile | Done, on GitHub Actions |
| Pipeline publishes an image | Green GitHub Actions run on main | repository | See the Actions page for the current state |
| Monitoring sees a stopped replica | Monitoring drill passes | Docker stack | Done, `evidence/monitoring-drill.json` |
| A reader explains a lost message, twice | `docs/READER-TEST.md` filled in | interface | To do by the student |
