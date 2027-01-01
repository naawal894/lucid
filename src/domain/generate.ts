import { Atlas, Link, parseAtlas, World } from "./atlas";

/** mulberry32: small, seeded and reproducible on every platform. */
export function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/**
 * Seeded atlas in the supplied file format. World B repeats A's signals under
 * another name, C shares A's first Iris cue and is lost, and when doomed is
 * set the last world has no intact path.
 */
export function generate(
  seed: number,
  { worlds = 4, beats = 2, doomed = false } = {},
): Atlas {
  const next = random(seed);
  const int = (n: number) => Math.floor(next() * n);
  const bits = () => Array.from({ length: beats }, () => int(2)).join("");
  const tile = () =>
    Array.from({ length: 4 }, () => "+++--X"[int(6)]).join("");
  const list: World[] = Array.from({ length: worlds }, (_, i) => ({
    id: String.fromCharCode(65 + i),
    place: `Seed ${seed} street ${i + 1}`,
    iris: bits(),
    echo: bits(),
    link: (int(3) === 0 ? "lost" : "clear") as Link,
    tiles: Array.from({ length: beats }, tile),
  }));
  list[1].iris = list[0].iris;
  list[1].echo = list[0].echo;
  if (list[2]) {
    list[2].iris = list[0].iris[0] + list[2].iris.slice(1);
    list[2].link = "lost";
  }
  if (doomed) list[worlds - 1].tiles[int(beats)] = "XXXX";
  const atlas: Atlas = {
    title: `Generated atlas ${seed}`,
    weights: Array.from({ length: beats }, () => 1 + int(9)),
    sendAfter: 1 + int(beats - 1),
    worlds: list,
  };
  return parseAtlas(JSON.stringify(atlas)).atlas;
}
