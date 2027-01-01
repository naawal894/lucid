import { createHash } from "node:crypto";

export type Seat = "iris" | "echo";
export type Mode = "silent" | Seat;
export type Link = "clear" | "lost";
export type World = {
  id: string;
  place: string;
  iris: string;
  echo: string;
  link: Link;
  tiles: string[];
};
export type Atlas = {
  title: string;
  weights: number[];
  sendAfter: number;
  worlds: World[];
};
export type Revision = {
  atlas: Atlas;
  canonical: string;
  revision: string;
  bytesSha: string;
};
export const MODES: Mode[] = ["silent", "iris", "echo"];
export const SEATS: Seat[] = ["iris", "echo"];
export const MAX_ATLAS_BYTES = 65536;

export class AtlasError extends Error {}
const fail = (why: string): never => {
  throw new AtlasError(why);
};
export const sha256 = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");

function exactFields(value: unknown, fields: string[], where: string) {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    fail(`${where} must be an object`);
  const keys = Object.keys(value as object);
  for (const k of keys)
    if (!fields.includes(k)) fail(`${where} has unknown field ${k}`);
  for (const k of fields)
    if (!keys.includes(k)) fail(`${where} is missing ${k}`);
  return value as Record<string, unknown>;
}

/** Validates, then orders worlds by identifier and fixes field order. */
export function parseAtlas(source: string | Buffer): Revision {
  const bytes = Buffer.isBuffer(source) ? source : Buffer.from(source, "utf8");
  if (bytes.length > MAX_ATLAS_BYTES) fail("Atlas exceeds 64 KiB");
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString("utf8"));
  } catch {
    fail("Atlas is not valid JSON");
  }
  const a = exactFields(
    raw,
    ["title", "weights", "sendAfter", "worlds"],
    "Atlas",
  );
  if (typeof a.title !== "string" || !a.title.trim())
    fail("title must be a nonempty string");
  const weights = a.weights as number[];
  if (!Array.isArray(weights) || weights.length < 2 || weights.length > 3)
    fail("weights must contain two or three beats");
  if (!weights.every((n) => Number.isInteger(n) && n >= 1 && n <= 9))
    fail("weights must be integers from one through nine");
  const H = weights.length;
  const sendAfter = a.sendAfter as number;
  if (!Number.isInteger(sendAfter) || sendAfter < 1 || sendAfter >= H)
    fail("sendAfter must be at least one and less than H");
  if (!Array.isArray(a.worlds) || a.worlds.length < 2 || a.worlds.length > 8)
    fail("An atlas needs two to eight worlds");
  const ids = new Set<string>();
  const worlds = (a.worlds as unknown[]).map((item, i) => {
    const where = `worlds[${i}]`;
    const w = exactFields(
      item,
      ["id", "place", "iris", "echo", "link", "tiles"],
      where,
    ) as unknown as World;
    if (typeof w.id !== "string" || !/^[A-Z]$/.test(w.id))
      fail(`${where}.id must be one uppercase letter`);
    if (ids.has(w.id)) fail(`Duplicate world ${w.id}`);
    ids.add(w.id);
    if (typeof w.place !== "string" || !w.place.trim())
      fail(`${where}.place must be a nonempty string`);
    for (const seat of SEATS)
      if (
        typeof w[seat] !== "string" ||
        !/^[01]+$/.test(w[seat]) ||
        w[seat].length !== H
      )
        fail(`${where}.${seat} must be a binary string of length ${H}`);
    if (w.link !== "clear" && w.link !== "lost")
      fail(`${where}.link must be clear or lost`);
    if (
      !Array.isArray(w.tiles) ||
      w.tiles.length !== H ||
      !w.tiles.every((t) => typeof t === "string" && /^[+\-X]{4}$/.test(t))
    )
      fail(`${where}.tiles must be ${H} strings of four +, - or X`);
    return {
      id: w.id,
      place: w.place,
      iris: w.iris,
      echo: w.echo,
      link: w.link,
      tiles: [...w.tiles],
    };
  });
  worlds.sort((x, y) => (x.id < y.id ? -1 : 1));
  const atlas: Atlas = {
    title: a.title as string,
    weights: [...weights],
    sendAfter,
    worlds,
  };
  const canonical = JSON.stringify(atlas);
  return {
    atlas,
    canonical,
    revision: sha256(canonical),
    bytesSha: sha256(bytes),
  };
}
