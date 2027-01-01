# Protocol

## Commands and changes from the starter

| Starter | Now | Reason |
|---|---|---|
| `choose` carried `version` | `choose` carries `beat` | The version rises when the partner submits, which leaked it |
| `open` with version 0 | same, plus optional `atlas`, `kind`, `testTicket`, `parent` | Official dives and several atlases |
| `publish` with `version` | same | Keeper only |
| POST returned the whole state | POST returns a receipt | A retry must return the original answer |
| `/api/dive/:id/plan`, `check`, `mix`, `events`, `notes`, `bulletins`, `feed` | kept | `mix` and `check` now validate |

`scripts/client.cjs` translates the supplied command files: it adds version 0, the open beat or the journal version.

## Transaction

Scope: one transaction per command. Lock order: dive name (advisory lock, taken before any row exists), then the atlas archive when publishing. Corrections take only the atlas lock, so there is no cycle. Inside it: look up the receipt, decide, draw if official, then write dive, decision, choice, receipt and outbox together. A refusal writes nothing. `choice` has primary key (dive, beat, seat). Journal tables reject UPDATE and DELETE by trigger.

A guide's receipt says "sealed" whether it arrived first or second.

## Draw

The world row is fixed first. Then `crypto.randomInt(0, N)` picks a ticket; it is unbiased. Ticket, range, interval and certificate are stored in the same transaction. Repeating the open returns the stored receipt. A test ticket is labelled TEST MODE in the record.

## What a guide may see

`GET /api/contract` lists fields by role and phase, and `project()` can emit nothing else. Guides address the past by `?beat=`. `?at=` and `?as=` are refused to them until publication. After publication `?beat=` still replays the original private view.

## Live stream

Each event is the whole permitted view, sent only when it changes. The id is a hash of that view and is the resume cursor. There are no deltas, so a lagging guide skips private intermediate states. Revoked sessions are closed within four seconds.

## Cache

Keys: `lucid:snap:<dive>:<version>` and `lucid:cert:<id>`. Both values are immutable, so nothing is invalidated. Expiry is ten minutes. The current version and the session are always read from PostgreSQL. The cache holds unprojected state; the role projection runs after every read. If Redis fails, reads fall back to PostgreSQL.

## Workers

Outbox row, then Redis stream, then projection. A projection's key is (dive, interpretation, version, type), so duplicates have no effect. A message is acknowledged after its row commits. Unacknowledged messages are reclaimed after four seconds and quarantined after five deliveries. Only contiguous versions are served.

Policy jobs hold a lease with a fencing number that rises on each claim. The checkpoint UPDATE requires the current number, so a worker that wakes late is refused by the database.

## Corrections

Interval [from, to), one tile per beat, server-assigned sequence. The latest correction covering a beat with sequence at most s wins. Choices, cues, message and journal never change. A search under the corrected atlas (`?seq=`) yields a new revision and never rewrites a dive. A new performance uses `parent`.
