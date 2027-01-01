# Lucid: operating guide

CS-301L final examination. Two guides, one memory, an exact guarantee.

## Run it locally (no Docker needed)

Needs Node.js 22.12 or later and Chrome (for the browser tests only).

    npm ci
    npm run build
    npm run local

Open http://127.0.0.1:8080 in three browser profiles.

| Account | Passphrase | Seat |
|---|---|---|
| keeper | keeper-local | Operates the theatre |
| iris | iris-local | Sees light |
| echo | echo-local | Hears sound |

`npm run local` starts real PostgreSQL 17, a Redis-compatible server, two API replicas, two workers and a round-robin proxy. The first start downloads the Redis binary (about 14 MB). On Windows, programs and the database live in `%USERPROFILE%\lucid-local`, because Windows cannot start programs from very long paths. Delete that folder to remove every local trace.

Redis on Windows is Memurai, a Redis-compatible build. Docker and CI use official Redis 7.

## Run it with Docker

    node scripts/setup.cjs
    docker build -t lucid:local .
    docker compose up --no-build -d --wait
    node --env-file=.env scripts/gate.cjs

Setup writes random passwords to `.env` once. The theatre is on port 8080, Grafana 3100 (admin and `GRAFANA_PASSWORD`), Prometheus 9090, traces 16686.

## Reproduce each exhibit

| What | Command |
|---|---|
| All tests | `npm test` |
| Both rehearsals, races, paired observations, appeal, recovery | `node --test tests/integration.test.cjs` |
| Browser journeys and browser curtain test | `node --test tests/browser.test.cjs` |
| Compare keeper, single policy and lottery | `node scripts/lab.cjs data/tidal.json compare` (add `underwater`) |
| Make a certificate | `node scripts/lab.cjs data/tidal.json certificate iris out.json` |
| Check a certificate in a separate process | `node checker/verify-certificate.cjs data/tidal.json out.json` |
| See one rejected | `node checker/verify-certificate.cjs data/tidal.json evidence/cert-altered.json` |
| Smallest conflict, information map, replay | `node scripts/lab.cjs` prints help |
| Generate an atlas from a seed | `node scripts/lab.cjs generate 13` |
| Check a recorded history | `node checker/linearize.cjs history.json` |
| Workload, healthy and broken | `npm run workload` |
| Query plans, backup and restore | `node scripts/database-drill.cjs` |
| Halted promotion and rollback | `node scripts/release-drill.cjs` |
| Rebuild projections after losing the stream | `npm run reconcile` with `DATABASE_URL` set |
| Part D: seal a prediction, then measure | `node scripts/appeal.cjs seal DIR a.json b.json prediction.txt`, then `run DIR` |
| API collection | `npx newman run ops/Lucid.postman_collection.json` |

## Legend

| Residents say | Atlas field |
|---|---|
| shade / light | 0 / 1 in `iris` |
| quiet / sound | 0 / 1 in `echo` |
| hold / release | choice 0 / 1 |
| tile entry for Iris i, Echo e | character 2i + e of that beat's tile |
| preserved, missed, fractured | `+` earns the weight, `-` earns zero, `X` fractures; two misses in a row fracture |
| underwater | `link: "lost"`; the receiver sees `?`, the sender is not told |

Worked example, `data/canal.json` in world D: pairs 00, 10, 01 read entry 0 of `+XX+`, entry 2 of `++-+` and entry 1 of `-++-`: `+`, `-`, `+`. Score 1 + 0 + 6 = 7, intact.

## Where things are

`src/domain` pure rules, search and exact lottery. `src` NestJS modules, migrations, worker. `web` React and Redux. `checker` independent checkers that import nothing from `src`. `ops` deployment. `docs` protocol, proof, decisions. `evidence` recorded results.
