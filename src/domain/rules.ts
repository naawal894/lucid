import { Atlas, Link, Mode, Seat, SEATS, World } from "./atlas";

export type Frame = { iris: 0 | 1; echo: 0 | 1 };
export type Table = Record<string, number>;
/** One score coordinate: a world together with its effective link. */
export type Case = { id: string; world: World; link: Link };

export function casesOf(atlas: Atlas, underwater = false): Case[] {
  return atlas.worlds.flatMap((world) => {
    const own: Case = { id: world.id, world, link: world.link };
    return underwater && world.link === "clear"
      ? [own, { id: world.id + "~lost", world, link: "lost" as Link }]
      : [own];
  });
}

/** The complete local history. Nothing else may influence a guide. */
export function history(
  atlas: Atlas,
  w: World,
  link: Link,
  seat: Seat,
  trace: Frame[],
  mode: Mode,
) {
  const t = trace.length;
  const received = mode !== "silent" && mode !== seat && t >= atlas.sendAfter;
  const message = !received
    ? "_"
    : link === "lost"
      ? "?"
      : String(trace[atlas.sendAfter - 1][mode as Seat]);
  const prefix = w[seat].slice(0, t + 1);
  const own = trace.map((f) => f[seat]).join("");
  return { prefix, own, message, key: [seat, prefix, own, message].join("/") };
}

export type ScoreRow = {
  beat: number;
  iris: number;
  echo: number;
  position: number;
  tile: string;
  points: number;
  accumulated: number;
  fractured: boolean;
  reason: string | null;
};
export function score(weights: number[], tiles: string[], trace: Frame[]) {
  let accumulated = 0;
  let miss = false;
  let reason: string | null = null;
  const rows: ScoreRow[] = trace.map(({ iris, echo }, i) => {
    const position = 2 * iris + echo;
    const tile = tiles[i][position];
    if (!reason && tile === "X") reason = `Beat ${i + 1}: tile X`;
    if (!reason && tile === "-" && miss)
      reason = `Beats ${i} and ${i + 1}: two consecutive minus results`;
    miss = tile === "-";
    const points = tile === "+" ? weights[i] : 0;
    accumulated += points;
    return {
      beat: i + 1,
      iris,
      echo,
      position,
      tile,
      points,
      accumulated,
      fractured: reason !== null,
      reason,
    };
  });
  return {
    rows,
    accumulated,
    fractured: reason !== null,
    reason,
    final: reason === null ? accumulated : null,
  };
}

export type Play = {
  case: string;
  need: string | null;
  trace: Frame[];
  keys: { iris: string; echo: string }[];
} & ReturnType<typeof score>;

export function play(atlas: Atlas, c: Case, table: Table, mode: Mode): Play {
  const trace: Frame[] = [];
  const keys: { iris: string; echo: string }[] = [];
  let need: string | null = null;
  while (trace.length < atlas.weights.length && !need) {
    const k = {} as { iris: string; echo: string };
    const f = {} as Frame;
    for (const seat of SEATS) {
      k[seat] = history(atlas, c.world, c.link, seat, trace, mode).key;
      const bit = Object.prototype.hasOwnProperty.call(table, k[seat])
        ? table[k[seat]]
        : undefined;
      if (bit !== 0 && bit !== 1) {
        need = k[seat];
        break;
      }
      f[seat] = bit;
    }
    if (need) break;
    keys.push(k);
    trace.push(f);
  }
  return {
    case: c.id,
    need,
    trace,
    keys,
    ...score(atlas.weights, c.world.tiles, trace),
  };
}

export const canonicalTable = (t: Table) =>
  Object.keys(t)
    .sort()
    .map((k) => `${k}=${t[k]}`)
    .join("\n");

export function evaluate(
  atlas: Atlas,
  table: Table,
  mode: Mode,
  cases = casesOf(atlas),
) {
  const runs = cases.map((c) => play(atlas, c, table, mode));
  const safe = runs.every((r) => !r.need && !r.fractured);
  const scores = runs.map((r) => r.accumulated);
  return {
    runs,
    safe,
    scores,
    floor: safe ? Math.min(...scores) : null,
    sum: safe ? scores.reduce((a, b) => a + b, 0) : null,
  };
}
