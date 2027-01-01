import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  HttpException,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from "@nestjs/common";
import { IsIn, Matches } from "class-validator";
import { randomUUID } from "node:crypto";
import { AtlasService } from "./atlas";
import { KeeperOnly, SessionGuard } from "./auth";
import { db } from "./database";
import { Atlas, Mode } from "./domain/atlas";
import { certify } from "./domain/guarantee";
import { canonicalTable, casesOf } from "./domain/rules";
import * as S from "./domain/search";

export const SEARCH_ORDER = "first-beat shards by canonical table/1";
const MAX_ACTIVE = Number(process.env.MAX_JOBS || 20);
class JobInput {
  @Matches(/^[a-f0-9]{64}$/) atlas!: string;
  @IsIn(["silent", "iris", "echo"]) channel!: Mode;
}
const columns = `id, revision, channel, search_order, status, fence, holder,
  lease_until, result, (checkpoint->>'shard')::int AS shard, (checkpoint->>'shards')::int AS shards`;

@Controller("api/jobs")
@UseGuards(SessionGuard)
@KeeperOnly()
export class JobController {
  constructor(private readonly atlases: AtlasService) {}
  @Post() async create(@Body() b: JobInput) {
    await this.atlases.get(b.atlas);
    return db.transaction(async (m) => {
      await m.query("SELECT pg_advisory_xact_lock(7014)");
      const [{ n }] = await m.query(
        "SELECT count(*)::int n FROM job WHERE status IN ('queued','running')",
      );
      if (n >= MAX_ACTIVE)
        throw new HttpException(`At most ${MAX_ACTIVE} active jobs`, 429);
      const id = randomUUID();
      await m.query(
        "INSERT INTO job (id, revision, channel, search_order, status) VALUES ($1,$2,$3,$4,'queued')",
        [id, b.atlas, b.channel, SEARCH_ORDER],
      );
      return { id, status: "queued" };
    });
  }
  @Get() list() {
    return db.query(
      `SELECT ${columns} FROM job ORDER BY created_at DESC LIMIT 50`,
    );
  }
  @Get(":id") async one(@Param("id", ParseUUIDPipe) id: string) {
    const [j] = await db.query(`SELECT ${columns} FROM job WHERE id=$1`, [id]);
    if (!j) throw new NotFoundException();
    return j;
  }
  @Post(":id/:verb")
  @HttpCode(200)
  async control(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("verb") verb: string,
  ) {
    const [to, from] =
      (
        {
          pause: ["paused", ["queued", "running"]],
          resume: ["queued", ["paused"]],
          cancel: ["cancelled", ["queued", "running", "paused"]],
        } as Record<string, [string, string[]]>
      )[verb] ?? [];
    if (!to) throw new NotFoundException();
    const [rows] = await db.query(
      "UPDATE job SET status=$2, holder=NULL, lease_until=NULL WHERE id=$1 AND status = ANY($3) RETURNING id",
      [id, to, from],
    );
    if (!rows.length)
      throw new ConflictException(`Cannot ${verb} this job now`);
    return this.one(id);
  }
}

type Checkpoint = {
  shard: number;
  shards: number;
  found: Record<string, S.Node["table"]>;
};
export type Lease = {
  id: string;
  fence: number;
  revision: string;
  channel: Mode;
  checkpoint: Checkpoint | null;
};
export async function claim(
  holder: string,
  seconds = 10,
): Promise<Lease | null> {
  const [rows] = await db.query(
    `UPDATE job SET status='running', fence=fence+1, holder=$1,
       lease_until=clock_timestamp() + make_interval(secs => $2)
     WHERE id = (SELECT id FROM job WHERE status='queued'
         OR (status='running' AND lease_until < clock_timestamp())
       ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING id, fence, revision, channel, checkpoint`,
    [holder, seconds],
  );
  return rows[0] ?? null;
}
/** The database, not the worker, decides whether a fencing token is current. */
export async function saveCheckpoint(
  l: Pick<Lease, "id" | "fence">,
  c: Checkpoint,
  result: object | null = null,
  seconds = 10,
) {
  const [rows] = await db.query(
    `UPDATE job SET checkpoint=$3, result=$4,
       status = CASE WHEN $4::jsonb IS NULL THEN 'running' ELSE 'done' END,
       lease_until = clock_timestamp() + make_interval(secs => $5)
     WHERE id=$1 AND fence=$2 AND status='running' RETURNING id`,
    [l.id, l.fence, c, result, seconds],
  );
  return rows.length === 1;
}
export async function runJob(
  lease: Lease,
  between: (shard: number) => Promise<void> = async () => {},
) {
  const [row] = await db.query(
    "SELECT canonical FROM atlas WHERE revision=$1",
    [lease.revision],
  );
  const atlas: Atlas = JSON.parse(row.canonical);
  const cases = casesOf(atlas);
  const counts = S.newCounts();
  const first = [
    ...S.advance(atlas, lease.channel, cases, [S.root(cases)], counts).values(),
  ].sort((a, b) =>
    canonicalTable(a.table) < canonicalTable(b.table) ? -1 : 1,
  );
  const found = new Map(Object.entries(lease.checkpoint?.found ?? {}));
  for (let i = lease.checkpoint?.shard ?? 0; i < first.length; i++) {
    let layer: Iterable<S.Node> = [first[i]];
    for (let t = 1; t < atlas.weights.length; t++) {
      layer = [
        ...S.advance(atlas, lease.channel, cases, layer, counts).values(),
      ];
      await new Promise((r) => setImmediate(r));
    }
    for (const n of layer) {
      const k = n.pay.join(",");
      const old = found.get(k);
      if (!old || canonicalTable(n.table) < canonicalTable(old))
        found.set(k, n.table);
    }
    const ok = await saveCheckpoint(lease, {
      shard: i + 1,
      shards: first.length,
      found: Object.fromEntries(found),
    });
    if (!ok) return "superseded";
    await between(i + 1);
  }
  const nodes = [...found].map(([k, table]) => ({
    table,
    pay: k.split(",").map(Number),
    traces: [],
    miss: [],
  }));
  const cat = S.rank(atlas, lease.channel, cases, nodes, counts);
  const cert = certify(atlas, lease.revision, cat);
  const ok = await saveCheckpoint(
    lease,
    {
      shard: first.length,
      shards: first.length,
      found: Object.fromEntries(found),
    },
    {
      safeVectors: cat.count,
      pureFloor: cat.best?.floor ?? null,
      table: cat.best?.table ?? null,
      value: cert?.value ?? "No safe policy",
    },
  );
  return ok ? "done" : "superseded";
}
