import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  Injectable,
  NotFoundException,
  Param,
  PipeTransform,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from "class-validator";
import { Request, Response } from "express";
import { randomInt } from "node:crypto";
import { EntityManager } from "typeorm";
import { AtlasService, corrections, mode, whole } from "./atlas";
import { Actor, sessionAlive, SessionGuard } from "./auth";
import { immutable } from "./cache";
import { db } from "./database";
import { Mode, Seat, sha256 } from "./domain/atlas";
import {
  asleep,
  Context,
  CONTRACT,
  decide,
  Decision,
  DiveState,
  project,
  Refusal,
  Role,
} from "./domain/dive";
import {
  Certificate,
  frac,
  intervals,
  scoreDistribution,
  show,
} from "./domain/guarantee";
import { evaluate } from "./domain/rules";
import { metrics, traced, traceparent } from "./telemetry";

export class DiveName implements PipeTransform {
  transform(v: string) {
    if (!/^[a-z0-9-]{1,40}$/.test(v))
      throw new BadRequestException(
        "A dive name has 1 to 40 lowercase letters, digits or hyphens",
      );
    return v;
  }
}
export class Command {
  @Matches(/^[A-Za-z0-9_-]{1,80}$/) key!: string;
  @IsIn(["open", "choose", "publish"]) action!: string;
  @IsOptional() @IsInt() @Min(0) version?: number;
  @IsOptional() @Matches(/^[A-Z]$/) world?: string;
  @IsOptional() @IsIn(["silent", "iris", "echo"]) channel?: Mode;
  @IsOptional() @Matches(/^[a-f0-9]{64}$/) atlas?: string;
  @IsOptional() @IsIn(["rehearsal", "official"]) kind?:
    "rehearsal" | "official";
  @IsOptional() @IsInt() @Min(0) testTicket?: number;
  @IsOptional() @Matches(/^[a-z0-9-]{1,40}$/) parent?: string;
  @IsOptional() @IsIn(["iris", "echo"]) seat?: Seat;
  @IsOptional() @IsInt() @Min(1) @Max(3) beat?: number;
  @IsOptional() @IsIn([0, 1]) bit?: 0 | 1;
}
const FIELDS: Record<string, [string[], string[]]> = {
  open: [
    ["version", "world"],
    ["channel", "atlas", "kind", "testTicket", "parent"],
  ],
  choose: [["seat", "beat", "bit"], []],
  publish: [["version"], []],
};
function shape(c: Command) {
  const [need, may] = FIELDS[c.action];
  const given = Object.keys(c).filter(
    (k) =>
      !["key", "action"].includes(k) && c[k as keyof Command] !== undefined,
  );
  for (const k of need)
    if (!given.includes(k))
      throw new BadRequestException(`${c.action} requires ${k}`);
  for (const k of given)
    if (![...need, ...may].includes(k))
      throw new BadRequestException(`${c.action} does not accept ${k}`);
}
class Check {
  @IsIn(["silent", "iris", "echo"]) channel!: Mode;
  @IsObject() policy!: Record<string, number>;
}
class Mix {
  @IsIn(["silent", "iris", "echo"]) channel!: Mode;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(64) entries!: {
    weight: number;
    policy: Record<string, number>;
  }[];
}
type Head = {
  id: string;
  revision: string;
  version: number;
  phase: string;
  kind: string;
  parent: string | null;
  draw: Draw | null;
  certificate: string | null;
};
type Draw = {
  certificate: string;
  totalTickets: number;
  ticket: number;
  entry: number;
  interval: { from: number; to: number };
  source: "live: crypto.randomInt" | "TEST MODE: recorded index";
  worldBoundBeforeDraw: string;
};

@Injectable()
export class DiveService {
  constructor(readonly atlases: AtlasService) {}

  async head(id: string, m: EntityManager = db.manager): Promise<Head | null> {
    const [h] = await m.query(
      "SELECT id, revision, version, phase, kind, parent, draw, certificate FROM dive WHERE id=$1",
      [id],
    );
    return h ?? null;
  }
  async snapshot(id: string, version: number): Promise<DiveState> {
    if (version === 0) return asleep();
    return immutable(`lucid:snap:${id}:${version}`, async () => {
      const [r] = await db.query(
        "SELECT snapshot FROM decision WHERE dive=$1 AND version=$2",
        [id, version],
      );
      if (!r) throw new BadRequestException("Unknown version");
      return r.snapshot;
    });
  }
  private async cert(h: Head): Promise<Certificate | null> {
    if (!h.certificate) return null;
    return immutable(`lucid:cert:${h.certificate}`, async () => {
      const [r] = await db.query("SELECT body FROM certificate WHERE id=$1", [
        h.certificate,
      ]);
      return r.body;
    });
  }
  async context(h: Head): Promise<Context> {
    const atlas = await this.atlases.get(h.revision);
    const cert = await this.cert(h);
    const ctx: Context = {
      dive: h.id,
      revision: h.revision,
      atlas,
      parent: h.parent,
    };
    if (cert && h.draw) {
      const table = cert.entries[h.draw.entry].table;
      ctx.table = table;
      ctx.draw = {
        ...h.draw,
        guarantee: cert.value,
        allocation: intervals(cert),
        assignment: table,
      };
    }
    return ctx;
  }
  /**
   * Guides address the past by beat, never by journal version, because a
   * version number would reveal whether the partner has submitted.
   */
  async view(
    id: string,
    role: Role,
    q: { at?: string; beat?: string; original?: string; as?: string },
  ) {
    const h = await this.head(id);
    if (!h) return project({ dive: id } as Context, asleep(), role);
    const ctx = await this.context(h);
    if (role === "keeper" || h.phase === "Published") {
      if (q.as !== undefined && !["iris", "echo"].includes(q.as))
        throw new BadRequestException("as is iris or echo");
    } else if (q.at !== undefined || q.as !== undefined)
      throw new ForbiddenException("Guides address earlier views by beat");
    const seen = (q.as as Seat | undefined) ?? role;
    let s = await this.snapshot(
      id,
      q.at === undefined ? h.version : whole(q.at, "at", 0, h.version),
    );
    if (q.beat !== undefined) {
      const open = Math.min(s.trace.length + 1, ctx.atlas.weights.length);
      const beat = whole(q.beat, "beat", 1, open);
      s = {
        ...s,
        phase: "Dreaming",
        trace: s.trace.slice(0, beat - 1),
        pending: {},
      };
      return project(ctx, s, seen, true);
    }
    const original = q.original === "1" || q.as !== undefined;
    return project(ctx, s, seen, original);
  }

  async apply(id: string, c: Command, actor: Role) {
    shape(c);
    if (actor !== (c.action === "choose" ? c.seat : "keeper"))
      throw new ForbiddenException("This session may not act for that seat");
    const { key, ...rest } = c;
    const meaning = JSON.stringify(rest, Object.keys(rest).sort());
    const revision = c.atlas ?? this.atlases.defaultRevision;
    let certificate: { id: string; body: Certificate } | null = null;
    if (c.action === "open") {
      await this.atlases.get(revision);
      if (c.kind === "official") {
        certificate = await this.atlases.certificate(
          revision,
          c.channel ?? "silent",
        );
        if (!certificate)
          throw new ConflictException(
            "No safe policy: an official dive is impossible",
          );
        if (c.testTicket !== undefined)
          whole(
            c.testTicket,
            "testTicket",
            0,
            certificate.body.totalTickets - 1,
          );
      } else if (c.testTicket !== undefined)
        throw new BadRequestException("testTicket applies to official dives");
    }
    const result = await traced("dive.transaction", { action: c.action }, () =>
      db.transaction(async (m) => {
        const stop = metrics.lock.startTimer();
        // Lock order: dive, then atlas. The name is locked before a row exists.
        await m.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('dive:' || $1, 0))",
          [id],
        );
        stop();
        const [old] = await m.query(
          "SELECT meaning, response FROM receipt WHERE dive=$1 AND actor=$2 AND key=$3",
          [id, actor, key],
        );
        if (old) {
          if (old.meaning !== meaning)
            throw new ConflictException(
              "This key already names another command",
            );
          return { response: old.response, replayed: true };
        }
        const h = await this.head(id, m);
        const before: DiveState = h
          ? (
              await m.query(
                "SELECT snapshot FROM decision WHERE dive=$1 AND version=$2",
                [id, h.version],
              )
            )[0].snapshot
          : asleep();
        if (!h && c.action !== "open")
          throw new ConflictException("This dive is asleep");
        const atlas = await this.atlases.get(h?.revision ?? revision);
        const decision = {
          ...rest,
          channel: c.channel ?? "silent",
          kind: c.kind ?? "rehearsal",
        } as Decision;
        let table;
        if (h?.kind === "official" && c.action === "choose")
          table = (await this.context(h)).table;
        let after: DiveState;
        try {
          after = decide(atlas, before, decision, actor, table);
        } catch (e) {
          if (e instanceof Refusal)
            throw new HttpException(e.message, e.status);
          throw e;
        }
        let draw: Draw | null = null;
        if (c.action === "open") {
          if (c.parent && (await this.head(c.parent, m))?.phase !== "Published")
            throw new BadRequestException("parent must be a published dive");
          if (certificate) {
            const bound = new Date().toISOString();
            const total = certificate.body.totalTickets;
            const ticket = c.testTicket ?? randomInt(0, total);
            const { entry, from, to } = intervals(certificate.body).find(
              (r) => ticket >= r.from && ticket < r.to,
            )!;
            draw = {
              certificate: certificate.id,
              totalTickets: total,
              ticket,
              entry,
              interval: { from, to },
              source:
                c.testTicket === undefined
                  ? "live: crypto.randomInt"
                  : "TEST MODE: recorded index",
              worldBoundBeforeDraw: sha256(`${id}|${after.world}|${bound}`),
            };
          }
          await m.query(
            `INSERT INTO dive (id, revision, world, channel, kind, phase, version, certificate, draw, parent)
             VALUES ($1,$2,$3,$4,$5,$6,1,$7,$8,$9)`,
            [
              id,
              revision,
              after.world,
              after.channel,
              after.kind,
              after.phase,
              certificate?.id ?? null,
              draw,
              c.parent ?? null,
            ],
          );
        } else
          await m.query(
            `UPDATE dive SET phase=$2, version=$3,
             waiting_since = CASE WHEN $4 THEN clock_timestamp() END WHERE id=$1`,
            [
              id,
              after.phase,
              after.version,
              Object.keys(after.pending).length === 1,
            ],
          );
        await m.query(
          "INSERT INTO decision (dive, version, actor, key, command, snapshot) VALUES ($1,$2,$3,$4,$5,$6)",
          [id, after.version, actor, key, rest, after],
        );
        if (c.action === "choose")
          await m.query("INSERT INTO choice VALUES ($1,$2,$3,$4,$5)", [
            id,
            c.beat,
            c.seat,
            c.bit,
            after.version,
          ]);
        // A guide's receipt is the same whether it arrived first or second.
        const response =
          c.action === "choose"
            ? {
                dive: id,
                action: "choose",
                seat: c.seat,
                beat: c.beat,
                bit: c.bit,
                status: "sealed",
              }
            : {
                dive: id,
                action: c.action,
                version: after.version,
                phase: after.phase,
                ...(draw ? { draw } : {}),
              };
        await m.query("INSERT INTO receipt VALUES ($1,$2,$3,$4,$5)", [
          id,
          actor,
          key,
          meaning,
          response,
        ]);
        const trace = traceparent();
        await m.query(
          "INSERT INTO outbox (dive, version, interpretation, type, trace) VALUES ($1,$2,0,'score',$3)",
          [id, after.version, trace],
        );
        if (c.action === "publish") {
          await m.query(
            "SELECT pg_advisory_xact_lock_shared(hashtextextended('atlas:' || $1, 0))",
            [h!.revision],
          );
          await m.query(
            `INSERT INTO outbox (dive, version, interpretation, type, trace)
             SELECT $1, v, c.seq, 'score', $4 FROM correction c, generate_series(1, $2::int) v
             WHERE c.revision = $3 ORDER BY c.seq, v`,
            [id, after.version, h!.revision, trace],
          );
        }
        return { response, replayed: false };
      }),
    );
    if (!result.replayed) metrics.decisions.inc({ action: c.action });
    return result;
  }
  async receipt(id: string, actor: Role, key: string) {
    const [r] = await db.query(
      "SELECT response FROM receipt WHERE dive=$1 AND actor=$2 AND key=$3",
      [id, actor, key],
    );
    return r ? { accepted: true, response: r.response } : { accepted: false };
  }
  /** 404 for an unknown dive, 403 until it is public for this role. */
  async open(id: string, role: Role) {
    const h = await this.head(id);
    if (role !== "keeper" && h?.phase !== "Published")
      throw new ForbiddenException("Available after publication");
    if (!h) throw new NotFoundException("Unknown dive");
    return h;
  }
}

@Controller("api")
@UseGuards(SessionGuard)
export class DiveController {
  constructor(private readonly dives: DiveService) {}
  @Get("contract") contract() {
    return CONTRACT;
  }
  @Get("dives") list(@Actor() role: Role) {
    return db.query(
      `SELECT d.id, d.revision, a.title, d.kind, d.phase, d.parent,
        CASE WHEN $1 OR d.phase='Published' THEN d.world END AS world
       FROM dive d JOIN atlas a USING (revision)
       WHERE $1 OR d.phase='Published'
       ORDER BY (SELECT max(at) FROM decision x WHERE x.dive=d.id AND version=1) DESC LIMIT 100`,
      [role === "keeper"],
    );
  }
  @Get("dive/:id") view(
    @Param("id", DiveName) id: string,
    @Actor() role: Role,
    @Query() q: Record<string, string>,
  ) {
    return this.dives.view(id, role, q);
  }
  @Post("dive/:id")
  @HttpCode(200)
  async command(
    @Param("id", DiveName) id: string,
    @Body() c: Command,
    @Actor() role: Role,
  ) {
    return (await this.dives.apply(id, c, role)).response;
  }
  @Get("dive/:id/receipt/:key") receipt(
    @Param("id", DiveName) id: string,
    @Param("key") key: string,
    @Actor() role: Role,
  ) {
    return this.dives.receipt(id, role, key);
  }
  @Get("dive/:id/events") async events(
    @Param("id", DiveName) id: string,
    @Actor() role: Role,
  ) {
    await this.dives.open(id, role);
    return db.query(
      "SELECT version, actor, key, command, at FROM decision WHERE dive=$1 ORDER BY version",
      [id],
    );
  }
  @Get("dive/:id/draw") async draw(
    @Param("id", DiveName) id: string,
    @Actor() role: Role,
  ) {
    const h = await this.dives.open(id, role);
    if (!h.draw) return { kind: h.kind, draw: null };
    const [c] = await db.query(
      "SELECT d.world, c.body FROM dive d JOIN certificate c ON c.id=d.certificate WHERE d.id=$1",
      [id],
    );
    return {
      draw: h.draw,
      allocation: intervals(c.body),
      expected: c.body.expected[c.world],
      guarantee: c.body.value,
      realisedScores: scoreDistribution(c.body, c.world),
      certificate: c.body,
    };
  }
  @Get("dive/:id/plan") async plan(
    @Param("id", DiveName) id: string,
    @Query("channel") channel?: string,
  ) {
    const revision =
      (await this.dives.head(id))?.revision ??
      this.dives.atlases.defaultRevision;
    return this.dives.atlases.solver.run({
      kind: "search",
      atlas: await this.dives.atlases.get(revision),
      revision,
      mode: mode(channel),
    });
  }
  @Post("dive/:id/check")
  @HttpCode(200)
  async check(@Param("id", DiveName) id: string, @Body() b: Check) {
    const h = await this.dives.head(id);
    const atlas = await this.dives.atlases.get(
      h?.revision ?? this.dives.atlases.defaultRevision,
    );
    return evaluate(atlas, b.policy, b.channel);
  }
  @Post("dive/:id/mix")
  @HttpCode(200)
  async mix(@Param("id", DiveName) id: string, @Body() b: Mix) {
    const h = await this.dives.head(id);
    const atlas = await this.dives.atlases.get(
      h?.revision ?? this.dives.atlases.defaultRevision,
    );
    const rows = b.entries.map((e, i) => {
      const n = whole(e?.weight, `entries[${i}].weight`, 1, 1e6);
      if (typeof e.policy !== "object" || e.policy === null)
        throw new BadRequestException(`entries[${i}].policy is a table`);
      const r = evaluate(atlas, e.policy, b.channel);
      if (!r.safe)
        throw new BadRequestException(
          `entries[${i}] is not safe in every world`,
        );
      return { n, scores: r.scores };
    });
    const total = rows.reduce((s, r) => s + r.n, 0);
    const sums = atlas.worlds.map((_, w) =>
      rows.reduce((s, r) => s + r.n * r.scores[w], 0),
    );
    return {
      shares: total,
      pay: sums.map((s) => show(frac(s, total))),
      floor: show(frac(Math.min(...sums), total)),
    };
  }
  /**
   * Snapshot stream. Each event is the whole view this role may currently
   * see, sent only when that view changes. A guide therefore receives nothing
   * when the partner submits. The id is a hash of the view and is the cursor.
   */
  @Get("dive/:id/feed") async feed(
    @Param("id", DiveName) id: string,
    @Actor() role: Role,
    @Req() req: Request & { session: string },
    @Res() res: Response,
  ) {
    let cursor = String(req.headers["last-event-id"] ?? req.query.after ?? "");
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    });
    res.write("retry: 1000\n\n");
    let ticks = 0;
    let busy = false;
    const beat = async () => {
      if (busy) return;
      busy = true;
      try {
        if (ticks % 10 === 0) {
          if (!(await sessionAlive(req.session))) {
            res.write("event: expired\ndata: {}\n\n");
            clearInterval(timer);
            return void res.end();
          }
          res.write(": keep-alive\n\n");
        }
        ticks++;
        const data = JSON.stringify(await this.dives.view(id, role, {}));
        const next = sha256(data).slice(0, 16);
        if (next !== cursor) {
          cursor = next;
          res.write(`id: ${next}\nevent: projection\ndata: ${data}\n\n`);
        }
      } catch {
        res.write(": retrying\n\n");
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(beat, 400);
    res.on("close", () => clearInterval(timer));
    void beat();
  }
}
export { corrections };
