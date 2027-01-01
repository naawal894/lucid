import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Injectable,
  NotFoundException,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { IsIn, IsObject, IsString, MaxLength } from "class-validator";
import { readFileSync } from "node:fs";
import { KeeperOnly, SessionGuard } from "./auth";
import { db } from "./database";
import {
  Atlas,
  AtlasError,
  MAX_ATLAS_BYTES,
  Mode,
  MODES,
  parseAtlas,
} from "./domain/atlas";
import { correctedAtlas, Correction } from "./domain/corrections";
import { Certificate, certificateId } from "./domain/guarantee";
import { evaluate } from "./domain/rules";
import { distinguish, search } from "./domain/search";
import { Solver } from "./solver";

export const mode = (v = "silent"): Mode => {
  if (!MODES.includes(v as Mode))
    throw new BadRequestException("Channel is silent, iris or echo");
  return v as Mode;
};
export const whole = (v: unknown, name: string, min = 0, max = 1e9) => {
  const n = typeof v === "string" && /^\d{1,9}$/.test(v) ? Number(v) : v;
  if (!Number.isInteger(n) || (n as number) < min || (n as number) > max)
    throw new BadRequestException(
      `${name} is an integer from ${min} to ${max}`,
    );
  return n as number;
};
export class AtlasUpload {
  @IsString() @MaxLength(MAX_ATLAS_BYTES) source!: string;
}
export class PolicyCheck {
  @IsIn(MODES) channel!: Mode;
  @IsObject() policy!: Record<string, number>;
}
export const corrections = (revision: string, upTo = 2147483647) =>
  db.query(
    `SELECT seq, world, "from", "to", tiles, author, reason, at FROM correction
     WHERE revision = $1 AND seq <= $2 ORDER BY seq`,
    [revision, upTo],
  ) as Promise<(Correction & { at: string })[]>;

@Injectable()
export class AtlasService {
  private memory = new Map<string, Atlas>();
  defaultRevision = "";
  constructor(readonly solver: Solver) {}
  async store(source: Buffer | string) {
    let r;
    try {
      r = parseAtlas(source);
    } catch (e) {
      if (e instanceof AtlasError) throw new BadRequestException(e.message);
      throw e;
    }
    await db.transaction(async (m) => {
      await m.query(
        "INSERT INTO atlas (revision, title, canonical) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
        [r.revision, r.atlas.title, r.canonical],
      );
      await m.query(
        "INSERT INTO atlas_source VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
        [r.bytesSha, r.revision, Buffer.from(source as string)],
      );
    });
    return { revision: r.revision, bytesSha: r.bytesSha, atlas: r.atlas };
  }
  async onApplicationBootstrap() {
    const files = [
      process.env.ATLAS_FILE || "data/lantern.json",
      "data/lantern.json",
      "data/tidal.json",
    ];
    for (const f of files) {
      const { revision } = await this.store(readFileSync(f));
      this.defaultRevision ||= revision;
    }
  }
  async get(revision: string): Promise<Atlas> {
    const known = this.memory.get(revision);
    if (known) return known;
    const [row] = await db.query(
      "SELECT canonical FROM atlas WHERE revision = $1",
      [revision],
    );
    if (!row) throw new NotFoundException("Unknown atlas revision");
    const atlas = JSON.parse(row.canonical);
    if (this.memory.size > 200) this.memory.clear();
    this.memory.set(revision, atlas);
    return atlas;
  }
  /** seq > 0 yields the atlas as corrected up to that archive sequence. */
  async at(revision: string, seq: number) {
    const atlas = await this.get(revision);
    if (!seq) return { atlas, revision };
    const r = parseAtlas(
      JSON.stringify(
        correctedAtlas(atlas, await corrections(revision, seq), seq),
      ),
    );
    return { atlas: r.atlas, revision: r.revision };
  }
  async certificate(
    revision: string,
    channel: Mode,
  ): Promise<{ id: string; body: Certificate } | null> {
    const find = async () =>
      (
        await db.query(
          "SELECT id, body FROM certificate WHERE revision=$1 AND mode=$2 AND NOT underwater",
          [revision, channel],
        )
      )[0];
    const old = await find();
    if (old) return old;
    const atlas = await this.get(revision);
    const { certificate } = await this.solver.run({
      kind: "search",
      atlas,
      revision,
      mode: channel,
    });
    if (!certificate) return null;
    await db.query(
      "INSERT INTO certificate VALUES ($1,$2,$3,false,$4) ON CONFLICT DO NOTHING",
      [certificateId(certificate), revision, channel, certificate],
    );
    return find();
  }
}

@Controller("api")
@UseGuards(SessionGuard)
export class AtlasController {
  constructor(private readonly atlases: AtlasService) {}
  @Get("atlas")
  async one(@Query("revision") r?: string) {
    return this.atlases.get(r || this.atlases.defaultRevision);
  }
  @Get("atlases")
  async list() {
    return {
      default: this.atlases.defaultRevision,
      items: await db.query(
        "SELECT revision, title, created_at FROM atlas ORDER BY created_at DESC LIMIT 200",
      ),
    };
  }
  @Post("atlases")
  @KeeperOnly()
  upload(@Body() b: AtlasUpload) {
    return this.atlases.store(b.source);
  }
  @Get("atlases/:rev/source")
  @Header("Content-Type", "application/octet-stream")
  async source(@Param("rev") rev: string) {
    const [row] = await db.query(
      "SELECT bytes FROM atlas_source WHERE revision=$1 ORDER BY bytes_sha LIMIT 1",
      [rev],
    );
    if (!row) throw new NotFoundException();
    return row.bytes.toString("utf8");
  }
  /** Replays one policy in every world, so each score has a supporting run. */
  @Post("atlases/:rev/check")
  async check(@Param("rev") rev: string, @Body() b: PolicyCheck) {
    return evaluate(await this.atlases.get(rev), b.policy, b.channel);
  }
  @Get("atlases/:rev/:kind")
  async analyse(
    @Param("rev") rev: string,
    @Param("kind") kind: string,
    @Query() q: Record<string, string>,
  ) {
    const { atlas, revision } = await this.atlases.at(
      rev,
      whole(q.seq ?? 0, "seq"),
    );
    const m = mode(q.mode);
    if (kind === "distinguish") {
      const { best } = search(atlas, m);
      if (!best) return { status: "No safe policy" };
      try {
        return distinguish(atlas, m, best.table, q.a, q.b);
      } catch (e) {
        throw new BadRequestException((e as Error).message);
      }
    }
    if (!["compare", "search", "map", "independent", "conflict"].includes(kind))
      throw new NotFoundException();
    return this.atlases.solver.run({
      kind: kind as "compare",
      atlas,
      revision,
      mode: m,
      underwater: q.underwater === "1",
      beat: whole(q.beat ?? 1, "beat", 1, atlas.weights.length),
    });
  }
}
