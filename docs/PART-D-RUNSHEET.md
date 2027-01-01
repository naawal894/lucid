# Part D run sheet

## Exhibit 1: sealed prediction

1. Save the examiner's atlas as `original.json` and the change as `changed.json`.
2. Write `prediction.txt` yourself: which history changes, the new single-policy floor, the new lottery value or a bound, and one result that would prove you wrong.
3. `node scripts/appeal.cjs seal appeal-live original.json changed.json prediction.txt`
4. `node scripts/appeal.cjs run appeal-live`
5. Read `firstChangedHistory`, `firstRemovedVector` and `tight`. Say where your reasoning first differed. Keep a wrong prediction; the tool will not overwrite it.

Quick bounds: the single-policy floor is never above the lottery value, and the lottery value is never above the keeper's result. A line never hurts, because the receiver may ignore it. Worlds that look the same to both seats always get the same actions.

Small counterexample: `node scripts/appeal.cjs counterexample`. Two worlds and weights 1 + 1 are the smallest legal atlas, so nothing smaller needs excluding.

## Exhibit 2: one change on a fresh branch

`git switch -c appeal-change`, write the failing test first, change, rerun, commit.

| Request | Start here |
|---|---|
| Delayed message | `history()` in `src/domain/rules.ts`, `signature()` in `src/domain/search.ts`, and both checkers |
| Higher minimum for a named world | `certify()` in `src/domain/guarantee.ts` and the checker's comparison with `value` |
| Fee for a sender | `compare()` in `src/domain/guarantee.ts`, before the recommendation |
| First beat worlds differ | `distinguish()` in `src/domain/search.ts`, shown in `web/pages/lab.jsx` |
| Compare two sequences | `Interpretations` in `web/pages/archive.jsx` |

Ask: do histories change? Then policy tables, job results and certificates are all invalid. Only the target or fee changed? Then policies and score vectors stay valid, and only certificates are redone. Published dives keep their pinned atlas and certificate. A new rule needs a version stored with the dive, so that old dives are still read under the old rule.

## Exhibit 3: interruption

| Symptom at one seat | Two explanations | Measurement that separates them |
|---|---|---|
| "Sealed" never moves on | Partner has not chosen; or the stream stopped | Keeper view shows one pending choice; or the page says Offline |
| No reply to a choice | Lost reply; or never received | `GET /api/dive/:id/receipt/:key` |
| Correction stays incomplete | Workers stopped; or message waiting to be reclaimed | `lucid_outbox_backlog` rising; or backlog zero with a missing projection |
| Requests fail sometimes | One replica down; or database down | `/ready` on each replica |

Recover by restarting the part. Never ask a guide to repeat an accepted choice. If the stream was lost, run `npm run reconcile`.
