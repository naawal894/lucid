import { Atlas } from "./atlas";
import { Frame, score } from "./rules";

/** Interval is [from, to). One replacement tile per covered beat. */
export type Correction = {
  seq: number;
  world: string;
  from: number;
  to: number;
  tiles: string[];
  author: string;
  reason: string;
};
export function checkCorrection(atlas: Atlas, c: Omit<Correction, "seq">) {
  const H = atlas.weights.length;
  if (!atlas.worlds.some((w) => w.id === c.world)) return "Unknown world";
  if (!Number.isInteger(c.from) || !Number.isInteger(c.to))
    return "Interval must use integers";
  if (c.from < 1 || c.to > H + 1 || c.from >= c.to)
    return `Interval must satisfy 1 <= from < to <= ${H + 1}`;
  if (
    c.tiles.length !== c.to - c.from ||
    !c.tiles.every((t) => /^[+\-X]{4}$/.test(t))
  )
    return "Supply one four-character tile per covered beat";
  return null;
}
export function effectiveTile(
  atlas: Atlas,
  corrections: Correction[],
  world: string,
  beat: number,
  seq: number,
) {
  let found: Correction | null = null;
  for (const c of corrections)
    if (
      c.world === world &&
      c.seq <= seq &&
      c.from <= beat &&
      beat < c.to &&
      (!found || c.seq > found.seq)
    )
      found = c;
  const original = atlas.worlds.find((w) => w.id === world)!.tiles[beat - 1];
  return found
    ? {
        tile: found.tiles[beat - found.from],
        source: { sequence: found.seq, from: found.from, to: found.to },
      }
    : { tile: original, source: { sequence: 0, from: beat, to: beat + 1 } };
}
export function reinterpret(
  atlas: Atlas,
  corrections: Correction[],
  world: string,
  trace: Frame[],
  seq: number,
) {
  const tiles = atlas.weights.map((_, i) =>
    effectiveTile(atlas, corrections, world, i + 1, seq),
  );
  const result = score(
    atlas.weights,
    tiles.map((t) => t.tile),
    trace,
  );
  return {
    sequence: seq,
    ...result,
    rows: result.rows.map((r, i) => ({
      ...r,
      fullTile: tiles[i].tile,
      source: tiles[i].source,
    })),
  };
}
export function correctedAtlas(
  atlas: Atlas,
  corrections: Correction[],
  seq: number,
): Atlas {
  return {
    ...atlas,
    worlds: atlas.worlds.map((w) => ({
      ...w,
      tiles: w.tiles.map(
        (_, i) => effectiveTile(atlas, corrections, w.id, i + 1, seq).tile,
      ),
    })),
  };
}
