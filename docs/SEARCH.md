# Why the search is exact

**Layers.** A partial policy is a table for beats 1..t that keeps every case intact. The next layer tries both bits at every history reachable at beat t+1. Worlds that share a history share the bit, so no table uses hidden knowledge.

**Pruning rule 1, fracture.** A branch stops when a case reads X or a second consecutive minus. The rules say a fracture cannot be undone, so every completion is unsafe.

**Pruning rule 2, merging.** Two partial policies merge only if every case has the same accumulated score, the same "last beat was a miss" flag and the same received symbol. Later histories depend on the cue prefix (fixed by the world), the received symbol and own earlier choices. Own choices are a function of the earlier history in a fixed policy, so worlds are grouped identically in both. Every continuation of one is a continuation of the other with the same outcomes. No score vector is lost.

**Ties.** The retained table is the lexicographically earlier one. Rows sort by seat, prefix, own choices, message. All rows on a history's ancestors sort before it, because `/` sorts before `0`. The first difference between two merged tables is therefore the value of a row, and giving both the same continuation cannot move that difference. The earlier table stays earlier.

**Check.** `tests/domain.test.cjs` enumerates whole tables for 60 seeded atlases in all modes, with and without the underwater cases, and compares every vector and every witness.

**Limit.** A search stops with an error after 40 million steps instead of giving a partial answer.

# Why the value is exact

The lottery p gives every world at least v, so the guides can guarantee v. The distribution q makes the average of every safe policy at most v. Any lottery is an average of safe policies, so it also averages at most v against q, and its worst world cannot exceed that average. Both bounds are equal fractions, computed with BigInt simplex and Bland's rule.

`checker/verify-certificate.cjs` recomputes supported policies and then searches whole tables for an absent policy whose q-average exceeds v. It closes a branch only on a fracture, or when points so far plus all remaining weights cannot exceed v.

**Underwater.** Each clear world adds a second case with its link lost. One policy must cover both. Marking one world changes only that world's case, so the worst mark is the minimum over cases.

**Several optima.** The value, and the fact that every optimal lottery satisfies the same q, hold for all optima. Which policies are drawn, and the expectation of worlds above the floor, belong only to the submitted witness. The API returns a second witness when it finds one.
