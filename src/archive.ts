import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
} from "class-validator";
import { AtlasService, corrections, whole } from "./atlas";
import { Actor, KeeperOnly, SessionGuard } from "./auth";
import { db } from "./database";
import { Role } from "./domain/dive";
import { checkCorrection, reinterpret } from "./domain/corrections";
import { NoteOp, visibleNotes } from "./domain/notes";
import { DiveName, DiveService } from "./dive";
import { traceparent } from "./telemetry";

class CorrectionInput {
  @Matches(/^[A-Za-z0-9_-]{1,80}$/) key!: string;
  @Matches(/^[A-Z]$/) world!: string;
  @IsInt() from!: number;
  @IsInt() to!: number;
  @IsArray() @ArrayMaxSize(3) @IsString({ each: true }) tiles!: string[];
  @IsString() @Length(1, 300) reason!: string;
}
class NoteInput {
  @IsIn(["add", "remove"]) op!: "add" | "remove";
  @Matches(/^[A-Za-z0-9_-]{1,64}$/) tag!: string;
  @IsOptional() @IsInt() @Min(1) @Max(3) beat?: number;
  @IsOptional() @IsString() @Length(1, 90) text?: string;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(256)
  @Matches(/^[A-Za-z0-9_-]{1,64}$/, { each: true })
  seen?: string[];
}

@Controller("api")
@UseGuards(SessionGuard)
export class ArchiveController {
  constructor(
    private readonly dives: DiveService,
    private readonly atlases: AtlasService,
  ) {}
  @Get("atlases/:rev/archive/corrections")
  @KeeperOnly()
  list(@Param("rev") rev: string) {
    return corrections(rev);
  }
  @Post("atlases/:rev/archive/corrections")
  @KeeperOnly()
  async append(
    @Param("rev") rev: string,
    @Body() b: CorrectionInput,
    @Actor() author: Role,
  ) {
    const atlas = await this.atlases.get(rev);
    const wrong = checkCorrection(atlas, { ...b, author });
    if (wrong) throw new BadRequestException(wrong);
    return db.transaction(async (m) => {
      await m.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('atlas:' || $1, 0))",
        [rev],
      );
      const [old] = await m.query(
        `SELECT seq, world, "from", "to", tiles, reason FROM correction WHERE revision=$1 AND key=$2`,
        [rev, b.key],
      );
      if (old) {
        const same = (
          ["world", "from", "to", "tiles", "reason"] as const
        ).every((k) => JSON.stringify(old[k]) === JSON.stringify(b[k]));
        if (!same) throw new ConflictException("Key names another correction");
        return { sequence: old.seq };
      }
      const [{ seq }] = await m.query(
        `INSERT INTO correction (revision, seq, world, "from", "to", tiles, author, reason, key)
         SELECT $1, coalesce(max(seq),0)+1, $2,$3,$4,$5,$6,$7,$8 FROM correction WHERE revision=$1 RETURNING seq`,
        [
          rev,
          b.world,
          b.from,
          b.to,
          JSON.stringify(b.tiles),
          author,
          b.reason,
          b.key,
        ],
      );
      await m.query(
        `INSERT INTO outbox (dive, version, interpretation, type, trace)
         SELECT d.id, v, $2, 'score', $3 FROM dive d, generate_series(1, d.version) v
         WHERE d.revision=$1 AND d.phase='Published' ORDER BY d.id, v`,
        [rev, seq, traceparent()],
      );
      return { sequence: seq };
    });
  }
  private async source(id: string, role: Role, seqText = "0") {
    const h = await this.dives.open(id, role);
    const seq = whole(seqText, "seq");
    const list = await corrections(h.revision);
    if (seq > list.length)
      throw new BadRequestException(
        `The archive ends at sequence ${list.length}`,
      );
    const s = await this.dives.snapshot(id, h.version);
    return { h, seq, list, s, atlas: await this.atlases.get(h.revision) };
  }
  /** Recorded actions under the archive as it stood at seq. */
  @Get("dive/:id/interpretation") async interpretation(
    @Param("id", DiveName) id: string,
    @Actor() role: Role,
    @Query("seq") q?: string,
  ) {
    const { h, seq, list, s, atlas } = await this.source(id, role, q);
    const done = await db.query(
      "SELECT version FROM projection WHERE dive=$1 AND interpretation=$2 AND type='score' ORDER BY version",
      [id, seq],
    );
    const have = new Set(done.map((r: { version: number }) => r.version));
    let contiguous = 0;
    while (have.has(contiguous + 1)) contiguous++;
    const asked = await db.query(
      "SELECT version FROM outbox WHERE dive=$1 AND interpretation=$2",
      [id, seq],
    );
    const due = new Set(asked.map((r: { version: number }) => r.version));
    return {
      dive: id,
      archiveLength: list.length,
      ...reinterpret(atlas, list, s.world, s.trace, seq),
      projections: {
        contiguousVersion: contiguous,
        journalVersion: h.version,
        versions: Array.from({ length: h.version }, (_, i) => ({
          version: i + 1,
          state: have.has(i + 1)
            ? "complete"
            : due.has(i + 1)
              ? "calculating"
              : "missing",
        })),
      },
    };
  }
  /** The evidence query: dive, resolved beat and archive sequence. */
  @Get("dive/:id/frame") async frame(
    @Param("id", DiveName) id: string,
    @Actor() role: Role,
    @Query("beat") beat: string,
    @Query("seq") q?: string,
  ) {
    const { seq, list, s, atlas } = await this.source(id, role, q);
    const b = whole(beat, "beat", 1, s.trace.length);
    const row = reinterpret(atlas, list, s.world, s.trace, seq).rows[b - 1];
    return {
      dive: id,
      beat: b,
      sequence: seq,
      pair: s.trace[b - 1],
      effectiveTile: row.fullTile,
      tile: row.tile,
      source: row.source,
      cumulativeScore: row.accumulated,
      fractured: row.fractured,
      reason: row.reason,
    };
  }
  /** Only contiguous completed versions of one interpretation are served. */
  @Get("dive/:id/bulletins") async bulletins(
    @Param("id", DiveName) id: string,
    @Actor() role: Role,
    @Query("seq") q = "0",
  ) {
    await this.dives.open(id, role);
    const rows = await db.query(
      "SELECT version, body FROM projection WHERE dive=$1 AND interpretation=$2 AND type='score' ORDER BY version",
      [id, whole(q, "seq")],
    );
    return rows.filter(
      (r: { version: number }, i: number) => r.version === i + 1,
    );
  }
  @Get("dive/:id/notes") async notes(
    @Param("id", DiveName) id: string,
    @Actor() role: Role,
  ) {
    await this.dives.open(id, role);
    const rows = await db.query(
      "SELECT body FROM note_op WHERE dive=$1 ORDER BY uid",
      [id],
    );
    const ops = rows.map((r: { body: NoteOp }) => r.body);
    return { operations: ops, visible: visibleNotes(ops) };
  }
  @Post("dive/:id/notes")
  @HttpCode(200)
  async note(
    @Param("id", DiveName) id: string,
    @Actor() author: Role,
    @Body() b: NoteInput,
  ) {
    const h = await this.dives.head(id);
    if (h?.phase !== "Published")
      throw new ConflictException("Notes open after publication");
    let op: NoteOp;
    if (b.op === "add") {
      const text = b.text?.trim();
      if (!text || !b.beat || b.seen)
        throw new BadRequestException("add requires beat and nonblank text");
      const beats = (await this.atlases.get(h.revision)).weights.length;
      whole(b.beat, "beat", 1, beats);
      op = { op: "add", tag: b.tag, beat: b.beat, text, author };
    } else {
      if (!b.seen?.length || b.text || b.beat)
        throw new BadRequestException("remove requires the observed add tags");
      op = {
        op: "remove",
        tag: b.tag,
        seen: [...new Set(b.seen)].sort(),
        author,
      };
    }
    const uid = b.tag;
    await db.query(
      "INSERT INTO note_op VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
      [uid, id, author, op],
    );
    const [kept] = await db.query(
      "SELECT dive, body FROM note_op WHERE uid=$1",
      [uid],
    );
    const sort = (o: object) => JSON.stringify(Object.entries(o).sort());
    if (kept.dive !== id || sort(kept.body) !== sort(op))
      throw new ConflictException("That tag names another operation");
    return this.notes(id, author);
  }
}
