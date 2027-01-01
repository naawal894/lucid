import { Atlas, Mode, Seat, World } from "./atlas";
import { Frame, history, score, Table } from "./rules";

export type Phase = "Asleep" | "Dreaming" | "Awake" | "Published";
export type Role = Seat | "keeper";
export type DiveState = {
  phase: Phase;
  version: number;
  kind: "rehearsal" | "official";
  world: string;
  channel: Mode;
  trace: Frame[];
  pending: Partial<Frame>;
};
export type Decision =
  | {
      action: "open";
      world: string;
      channel: Mode;
      kind: "rehearsal" | "official";
      version: number;
    }
  | { action: "choose"; seat: Seat; beat: number; bit: 0 | 1 }
  | { action: "publish"; version: number };
export class Refusal extends Error {
  constructor(
    readonly status: 400 | 403 | 409,
    message: string,
  ) {
    super(message);
  }
}
export const asleep = (): DiveState => ({
  phase: "Asleep",
  version: 0,
  kind: "rehearsal",
  world: "",
  channel: "silent",
  trace: [],
  pending: {},
});

/** Pure transition. Throws Refusal and never mutates its input. */
export function decide(
  atlas: Atlas,
  before: DiveState,
  d: Decision,
  actor: Role,
  table?: Table,
): DiveState {
  if (actor !== (d.action === "choose" ? d.seat : "keeper"))
    throw new Refusal(403, "This session may not act for that seat");
  const s = structuredClone(before);
  if (d.action === "open") {
    if (s.phase !== "Asleep" || d.version !== 0)
      throw new Refusal(409, "This dive is already open");
    if (!atlas.worlds.some((w) => w.id === d.world))
      throw new Refusal(400, "Unknown world");
    Object.assign(s, {
      phase: "Dreaming",
      world: d.world,
      channel: d.channel,
      kind: d.kind,
    });
  } else if (d.action === "choose") {
    if (s.phase !== "Dreaming" || d.beat !== s.trace.length + 1)
      throw new Refusal(409, `Beat ${d.beat} is not open`);
    if (s.pending[d.seat] !== undefined)
      throw new Refusal(409, `Your choice for beat ${d.beat} is sealed`);
    if (table) {
      const w = atlas.worlds.find((x) => x.id === s.world)!;
      const { key } = history(atlas, w, w.link, d.seat, s.trace, s.channel);
      if (table[key] !== d.bit)
        throw new Refusal(
          409,
          `The pinned instruction for ${key} is ${table[key]}`,
        );
    }
    s.pending[d.seat] = d.bit;
    if (s.pending.iris !== undefined && s.pending.echo !== undefined) {
      s.trace.push({ iris: s.pending.iris, echo: s.pending.echo });
      s.pending = {};
      if (s.trace.length === atlas.weights.length) s.phase = "Awake";
    }
  } else {
    if (d.version !== s.version)
      throw new Refusal(409, "The journal has moved on");
    if (s.phase !== "Awake")
      throw new Refusal(409, `Cannot publish while ${s.phase}`);
    s.phase = "Published";
  }
  s.version++;
  return s;
}

/** The projection contract. project() can only emit these fields. */
const guide = [
  "role",
  "dive",
  "atlas",
  "title",
  "phase",
  "kind",
  "channel",
  "beat",
  "beats",
  "beatRef",
  "prefix",
  "own",
  "message",
  "history",
  "status",
  "instruction",
];
const full = [
  "role",
  "dive",
  "atlas",
  "title",
  "phase",
  "kind",
  "channel",
  "beat",
  "beats",
  "version",
  "world",
  "place",
  "link",
  "trace",
  "histories",
  "result",
  "draw",
  "parent",
];
const idle = ["role", "dive", "phase"];
export const CONTRACT: Record<
  "keeper" | "guide" | "audience",
  Record<Phase, string[]>
> = {
  keeper: {
    Asleep: [...idle, "version"],
    Dreaming: [...full, "pending"],
    Awake: full,
    Published: full,
  },
  guide: { Asleep: idle, Dreaming: guide, Awake: guide, Published: full },
  audience: { Asleep: [], Dreaming: [], Awake: [], Published: full },
};
const pick = (o: Record<string, unknown>, fields: string[]) =>
  Object.fromEntries(
    fields.filter((f) => o[f] !== undefined).map((f) => [f, o[f]]),
  );

export type Context = {
  dive: string;
  revision: string;
  atlas: Atlas;
  parent?: string | null;
  draw?: unknown;
  table?: Table;
};
/** original=true replays the private view even after publication. */
export function project(
  ctx: Context,
  s: DiveState,
  role: Role,
  original = false,
): Record<string, unknown> {
  const { atlas } = ctx;
  const base = { role, dive: ctx.dive, phase: s.phase };
  if (s.phase === "Asleep")
    return pick(
      { ...base, version: s.version },
      CONTRACT[role === "keeper" ? "keeper" : "guide"].Asleep,
    );
  const w: World = atlas.worlds.find((x) => x.id === s.world)!;
  const beats = atlas.weights.length;
  const common = {
    ...base,
    atlas: ctx.revision,
    title: atlas.title,
    kind: s.kind,
    channel: s.channel,
    beat: Math.min(s.trace.length + 1, beats),
    beats,
  };
  if (role === "keeper" || (s.phase === "Published" && !original)) {
    const histories = s.trace.map((_, t) => ({
      iris: history(atlas, w, w.link, "iris", s.trace.slice(0, t), s.channel)
        .key,
      echo: history(atlas, w, w.link, "echo", s.trace.slice(0, t), s.channel)
        .key,
    }));
    return pick(
      {
        ...common,
        version: s.version,
        world: w.id,
        place: w.place,
        link: w.link,
        trace: s.trace,
        histories,
        pending: s.pending,
        result: score(atlas.weights, w.tiles, s.trace),
        draw: ctx.draw ?? undefined,
        parent: ctx.parent ?? undefined,
      },
      CONTRACT[role === "keeper" ? "keeper" : "guide"][s.phase],
    );
  }
  const dreaming = s.phase === "Dreaming";
  const seen = dreaming ? s.trace : s.trace.slice(0, beats - 1);
  const h = history(atlas, w, w.link, role, seen, s.channel);
  const sealed = s.pending[role] !== undefined;
  return pick(
    {
      ...common,
      phase: dreaming ? "Dreaming" : "Awake",
      beatRef: dreaming ? `${ctx.dive}:beat-${s.trace.length + 1}` : undefined,
      prefix: h.prefix,
      own:
        s.trace.map((f) => f[role]).join("") +
        (sealed ? String(s.pending[role]) : ""),
      message: h.message,
      history: h.key,
      status: dreaming ? (sealed ? "sealed" : "open") : "resolved",
      instruction:
        ctx.table && dreaming
          ? { history: h.key, bit: ctx.table[h.key] }
          : undefined,
    },
    CONTRACT.guide.Dreaming,
  );
}
