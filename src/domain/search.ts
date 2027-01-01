import { Atlas, Mode, SEATS, Seat } from "./atlas";
import {
  canonicalTable,
  Case,
  casesOf,
  evaluate,
  Frame,
  history,
  play,
  Table,
} from "./rules";

/*
 * Exact layered search.
 * Two partial policies are merged only if, for every case, they agree on the
 * accumulated score, on "last beat was a miss" and on the received symbol.
 * Those three facts determine every later partition and every later outcome,
 * so both have exactly the same completions. The lexicographically earlier
 * table is retained. docs/SEARCH.md proves this preserves vectors and ties.
 */
export type Node = {
  table: Table;
  traces: Frame[][];
  miss: boolean[];
  pay: number[];
};
export type Counts = {
  visited: number;
  fractured: number;
  merged: number;
  completed: number;
};
export const NODE_LIMIT = 40_000_000;
export class SearchLimit extends Error {}

export const root = (cases: Case[]): Node => ({
  table: {},
  traces: cases.map(() => []),
  miss: cases.map(() => false),
  pay: cases.map(() => 0),
});
export const newCounts = (): Counts => ({
  visited: 0,
  fractured: 0,
  merged: 0,
  completed: 0,
});

/** Calls emit once for every safe joint assignment at the next beat. */
export function expand(
  atlas: Atlas,
  mode: Mode,
  cases: Case[],
  node: Node,
  counts: Counts,
  emit: (n: Node) => void,
) {
  const t = node.traces[0].length;
  const keys = cases.map((c, i) =>
    SEATS.map(
      (s) => history(atlas, c.world, c.link, s, node.traces[i], mode).key,
    ),
  );
  const bits: Table = {};
  const walk = (i: number) => {
    if (++counts.visited > NODE_LIMIT)
      throw new SearchLimit(`Search stopped at ${NODE_LIMIT} nodes`);
    if (i === cases.length) {
      const frames = keys.map(
        ([a, b]) => ({ iris: bits[a], echo: bits[b] }) as Frame,
      );
      const tile = frames.map(
        (f, j) => cases[j].world.tiles[t][2 * f.iris + f.echo],
      );
      emit({
        table: { ...node.table, ...bits },
        traces: node.traces.map((tr, j) => [...tr, frames[j]]),
        miss: tile.map((x) => x === "-"),
        pay: node.pay.map((p, j) =>
          tile[j] === "+" ? p + atlas.weights[t] : p,
        ),
      });
      return;
    }
    const [ik, ek] = keys[i];
    const irisOptions = ik in bits ? [bits[ik]] : [0, 1];
    const echoOptions = ek in bits ? [bits[ek]] : [0, 1];
    const freeI = irisOptions.length === 2;
    const freeE = echoOptions.length === 2;
    for (const a of irisOptions)
      for (const b of echoOptions) {
        const tile = cases[i].world.tiles[t][2 * a + b];
        if (tile === "X" || (tile === "-" && node.miss[i])) {
          counts.fractured++;
          continue;
        }
        bits[ik] = a;
        bits[ek] = b;
        walk(i + 1);
        if (freeI) delete bits[ik];
        if (freeE) delete bits[ek];
      }
  };
  walk(0);
}

function signature(atlas: Atlas, mode: Mode, cases: Case[], n: Node) {
  const t = n.traces[0].length;
  if (t === atlas.weights.length) return n.pay.join(",");
  const symbol = cases
    .map((c, i) =>
      mode === "silent" || t < atlas.sendAfter
        ? "_"
        : c.link === "lost"
          ? "?"
          : n.traces[i][atlas.sendAfter - 1][mode as Seat],
    )
    .join("");
  return `${n.pay.join(",")}|${n.miss.map(Number).join("")}|${symbol}`;
}
export function absorb(
  atlas: Atlas,
  mode: Mode,
  cases: Case[],
  layer: Map<string, Node>,
  n: Node,
  counts: Counts,
) {
  const id = signature(atlas, mode, cases, n);
  const old = layer.get(id);
  if (!old) layer.set(id, n);
  else {
    counts.merged++;
    if (canonicalTable(n.table) < canonicalTable(old.table)) layer.set(id, n);
  }
}
export function advance(
  atlas: Atlas,
  mode: Mode,
  cases: Case[],
  layer: Iterable<Node>,
  counts: Counts,
) {
  const next = new Map<string, Node>();
  for (const node of layer)
    expand(atlas, mode, cases, node, counts, (n) =>
      absorb(atlas, mode, cases, next, n, counts),
    );
  return next;
}

export type SafePolicy = {
  scores: number[];
  table: Table;
  floor: number;
  sum: number;
};
export type Catalogue = {
  mode: Mode;
  cases: string[];
  status: "ok" | "No safe policy";
  count: number;
  policies: SafePolicy[];
  best: (SafePolicy & { worldsAtFloor: string[]; canonical: string }) | null;
  counts: Counts;
};

export function rank(
  atlas: Atlas,
  mode: Mode,
  cases: Case[],
  final: Iterable<Node>,
  counts: Counts,
): Catalogue {
  const policies = [...final].map((n) => ({
    scores: n.pay,
    table: n.table,
    floor: Math.min(...n.pay),
    sum: n.pay.reduce((a, b) => a + b, 0),
  }));
  counts.completed = policies.length;
  policies.sort(
    (a, b) =>
      b.floor - a.floor ||
      b.sum - a.sum ||
      (canonicalTable(a.table) < canonicalTable(b.table) ? -1 : 1),
  );
  const top = policies[0];
  return {
    mode,
    cases: cases.map((c) => c.id),
    status: top ? "ok" : "No safe policy",
    count: policies.length,
    policies,
    best: top
      ? {
          ...top,
          canonical: canonicalTable(top.table),
          worldsAtFloor: cases
            .filter((_, i) => top.scores[i] === top.floor)
            .map((c) => c.id),
        }
      : null,
    counts,
  };
}
export function search(
  atlas: Atlas,
  mode: Mode,
  cases = casesOf(atlas),
): Catalogue {
  const counts = newCounts();
  let layer: Map<string, Node> = new Map([["", root(cases)]]);
  for (let t = 0; t < atlas.weights.length; t++)
    layer = advance(atlas, mode, cases, layer.values(), counts);
  return rank(atlas, mode, cases, layer.values(), counts);
}

/** A binary refutation tree. Every leaf names a fracture in one case. */
export type Refutation =
  | { case: string; reason: string }
  | { key: string; zero: Refutation; one: Refutation };
export function refute(
  atlas: Atlas,
  mode: Mode,
  cases = casesOf(atlas),
): Refutation | null {
  const table: Table = {};
  const walk = (): Refutation | null => {
    let need: string | null = null;
    for (const c of cases) {
      const r = play(atlas, c, table, mode);
      if (r.fractured) return { case: c.id, reason: r.reason! };
      need ??= r.need;
    }
    if (!need) return null;
    table[need] = 0;
    const zero = walk();
    table[need] = 1;
    const one = zero && walk();
    delete table[need];
    return zero && one ? { key: need, zero, one } : null;
  };
  return walk();
}

/** The keeper knows the world, so each world is solved alone. */
export function keeper(atlas: Atlas) {
  const H = atlas.weights.length;
  const plans = atlas.worlds.map((w) => {
    let best: { score: number; trace: Frame[] } | null = null;
    for (let n = 0; n < 4 ** H; n++) {
      const trace = Array.from({ length: H }, (_, i) => {
        const pair = Math.floor(n / 4 ** (H - 1 - i)) % 4;
        return { iris: pair >> 1, echo: pair & 1 } as Frame;
      });
      let miss = false;
      let total = 0;
      const ok = trace.every((f, i) => {
        const tile = w.tiles[i][2 * f.iris + f.echo];
        const bad = tile === "X" || (tile === "-" && miss);
        miss = tile === "-";
        if (tile === "+") total += atlas.weights[i];
        return !bad;
      });
      if (ok && (!best || total > best.score)) best = { score: total, trace };
    }
    return { world: w.id, best };
  });
  const blocked = plans.filter((p) => !p.best).map((p) => p.world);
  const violations: Partial<Record<Mode, object | null>> = {};
  for (const mode of ["silent", "iris", "echo"] as Mode[]) {
    const seen = new Map<string, { world: string; bit: number }>();
    violations[mode] = null;
    for (const p of plans) {
      if (!p.best) continue;
      const w = atlas.worlds.find((x) => x.id === p.world)!;
      for (let t = 0; t < H; t++)
        for (const seat of SEATS) {
          const { key } = history(
            atlas,
            w,
            w.link,
            seat,
            p.best.trace.slice(0, t),
            mode,
          );
          const bit = p.best.trace[t][seat];
          const old = seen.get(key);
          if (old && old.bit !== bit)
            violations[mode] ??= {
              history: key,
              beat: t + 1,
              first: old,
              second: { world: p.world, bit },
            };
          if (!old) seen.set(key, { world: p.world, bit });
        }
    }
  }
  return {
    plans,
    blocked,
    floor: blocked.length
      ? null
      : Math.min(...plans.map((p) => p.best!.score)),
    /** null means the selected plan is locally implementable in that mode */
    violations,
  };
}

function follow(atlas: Atlas, mode: Mode, cases: Case[], t: Table, n: number) {
  const node = root(cases);
  cases.forEach((c, i) => {
    const r = play(atlas, c, t, mode);
    if (r.trace.length < n) throw new Error(`Policy lacks ${r.need}`);
    const cut = r.trace.slice(0, n);
    const rows = r.rows.slice(0, n);
    if (rows.some((x) => x.fractured))
      throw new Error(`Prefix fractures ${c.id}`);
    node.traces[i] = cut;
    node.pay[i] = rows.at(-1)?.accumulated ?? 0;
    node.miss[i] = rows.at(-1)?.tile === "-";
    r.keys.slice(0, n).forEach((k, b) => {
      node.table[k.iris] = cut[b].iris;
      node.table[k.echo] = cut[b].echo;
    });
  });
  return node;
}
function complete(atlas: Atlas, mode: Mode, cases: Case[], node: Node) {
  const counts = newCounts();
  let layer: Map<string, Node> = new Map([["", node]]);
  for (let t = node.traces[0].length; t < atlas.weights.length; t++)
    layer = advance(atlas, mode, cases, layer.values(), counts);
  return [...layer.values()].sort((a, b) =>
    canonicalTable(a.table) < canonicalTable(b.table) ? -1 : 1,
  )[0];
}

/** Bipartite map of histories. Each world is one edge; parallels are kept. */
export function informationMap(
  atlas: Atlas,
  mode: Mode,
  table: Table,
  cases = casesOf(atlas),
) {
  return atlas.weights.map((_, t) => {
    const node = follow(atlas, mode, cases, table, t);
    const edges = cases.map((c, i) => {
      const allowed = [0, 1, 2, 3].filter((p) => {
        const tile = c.world.tiles[t][p];
        return tile !== "X" && !(tile === "-" && node.miss[i]);
      });
      return {
        world: c.id,
        iris: history(atlas, c.world, c.link, "iris", node.traces[i], mode).key,
        echo: history(atlas, c.world, c.link, "echo", node.traces[i], mode).key,
        allowed: allowed.map((p) => `${p >> 1}${p & 1}`),
      };
    });
    const next: Node[] = [];
    expand(atlas, mode, cases, node, newCounts(), (n) => next.push(n));
    const fresh = (n: Node) =>
      Object.fromEntries(
        Object.entries(n.table).filter(([k]) => !(k in node.table)),
      );
    const good = next.find((n) => complete(atlas, mode, cases, n));
    const stuck = next.find((n) => !complete(atlas, mode, cases, n));
    return {
      beat: t + 1,
      edges,
      locallyAdmissible: next.length,
      extendable: good ? fresh(good) : null,
      admissibleButDoomed: stuck ? fresh(stuck) : null,
    };
  });
}

/** Smallest world set with no common continuation from a fixed prefix. */
export function conflict(
  atlas: Atlas,
  mode: Mode,
  table: Table,
  beat: number,
  cases = casesOf(atlas),
) {
  const node = follow(atlas, mode, cases, table, beat - 1);
  const whole = complete(atlas, mode, cases, node);
  if (whole) return { beat, conflict: null, continuation: whole.table };
  const masks = Array.from({ length: 2 ** cases.length - 1 }, (_, i) => {
    const pick = cases.map((_, j) => j).filter((j) => ((i + 1) >> j) & 1);
    return pick;
  }).sort(
    (a, b) =>
      a.length - b.length ||
      (a.map((j) => cases[j].id).join() < b.map((j) => cases[j].id).join()
        ? -1
        : 1),
  );
  for (const pick of masks) {
    const sub = pick.map((j) => cases[j]);
    if (!complete(atlas, mode, sub, follow(atlas, mode, sub, table, beat - 1)))
      return { beat, conflict: sub.map((c) => c.id), continuation: null };
  }
  throw new Error("unreachable");
}

/** First beat at which each desk can tell two worlds apart. */
export function distinguish(
  atlas: Atlas,
  mode: Mode,
  table: Table,
  a: string,
  b: string,
) {
  const cases = casesOf(atlas);
  const [x, y] = [a, b].map((id) => {
    const c = cases.find((k) => k.id === id);
    if (!c) throw new Error(`Unknown world ${id}`);
    return play(atlas, c, table, mode);
  });
  const first = (seat: Seat) => {
    const i = x.keys.findIndex((k, n) => k[seat] !== y.keys[n]?.[seat]);
    return i < 0
      ? null
      : { beat: i + 1, [a]: x.keys[i][seat], [b]: y.keys[i][seat] };
  };
  return { iris: first("iris"), echo: first("echo") };
}
export { evaluate };
