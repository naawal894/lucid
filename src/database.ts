import { DataSource, MigrationInterface, QueryRunner } from "typeorm";

export class Initial1767225600000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`
CREATE TABLE atlas (
  revision char(64) PRIMARY KEY, title text NOT NULL, canonical text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE atlas_source (
  bytes_sha char(64) PRIMARY KEY, revision char(64) NOT NULL REFERENCES atlas,
  bytes bytea NOT NULL);
CREATE TABLE certificate (
  id char(64) PRIMARY KEY, revision char(64) NOT NULL REFERENCES atlas,
  mode text NOT NULL CHECK (mode IN ('silent','iris','echo')),
  underwater boolean NOT NULL, body jsonb NOT NULL,
  UNIQUE (revision, mode, underwater));
CREATE TABLE dive (
  id varchar(40) PRIMARY KEY CHECK (id ~ '^[a-z0-9-]{1,40}$'),
  revision char(64) NOT NULL REFERENCES atlas,
  world char(1) NOT NULL, channel text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('rehearsal','official')),
  phase text NOT NULL CHECK (phase IN ('Dreaming','Awake','Published')),
  version integer NOT NULL CHECK (version >= 1),
  certificate char(64) REFERENCES certificate, draw jsonb,
  parent varchar(40) REFERENCES dive,
  waiting_since timestamptz,
  CHECK ((kind = 'official') = (certificate IS NOT NULL AND draw IS NOT NULL)));
CREATE TABLE decision (
  dive varchar(40) NOT NULL REFERENCES dive, version integer NOT NULL,
  actor text NOT NULL, key varchar(80) NOT NULL, command jsonb NOT NULL,
  snapshot jsonb NOT NULL, at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (dive, version));
CREATE TABLE choice (
  dive varchar(40) NOT NULL REFERENCES dive,
  beat integer NOT NULL CHECK (beat BETWEEN 1 AND 3),
  seat text NOT NULL CHECK (seat IN ('iris','echo')),
  bit smallint NOT NULL CHECK (bit IN (0,1)), version integer NOT NULL,
  PRIMARY KEY (dive, beat, seat),
  FOREIGN KEY (dive, version) REFERENCES decision (dive, version));
CREATE TABLE receipt (
  dive varchar(40) NOT NULL REFERENCES dive, actor text NOT NULL,
  key varchar(80) NOT NULL, meaning text NOT NULL, response jsonb NOT NULL,
  PRIMARY KEY (dive, actor, key));
CREATE TABLE correction (
  revision char(64) NOT NULL REFERENCES atlas, seq integer NOT NULL CHECK (seq > 0),
  world char(1) NOT NULL, "from" integer NOT NULL, "to" integer NOT NULL,
  tiles jsonb NOT NULL, author text NOT NULL, reason text NOT NULL,
  key varchar(80) NOT NULL, at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (revision, seq), UNIQUE (revision, key), CHECK ("from" >= 1 AND "from" < "to"));
CREATE TABLE outbox (
  id bigserial PRIMARY KEY, dive varchar(40) NOT NULL REFERENCES dive,
  version integer NOT NULL, interpretation integer NOT NULL, type text NOT NULL,
  trace text, sent boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (dive, interpretation, version, type));
CREATE INDEX outbox_unsent ON outbox (id) WHERE NOT sent;
CREATE TABLE projection (
  dive varchar(40) NOT NULL REFERENCES dive, interpretation integer NOT NULL,
  version integer NOT NULL, type text NOT NULL, body jsonb NOT NULL,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (dive, interpretation, version, type));
CREATE TABLE quarantine (
  message text PRIMARY KEY, body jsonb NOT NULL, error text NOT NULL,
  at timestamptz NOT NULL DEFAULT now());
CREATE TABLE note_op (
  uid varchar(64) PRIMARY KEY, dive varchar(40) NOT NULL REFERENCES dive,
  author text NOT NULL, body jsonb NOT NULL);
CREATE INDEX note_dive ON note_op (dive);
CREATE TABLE job (
  id uuid PRIMARY KEY, revision char(64) NOT NULL REFERENCES atlas,
  channel text NOT NULL, search_order text NOT NULL,
  status text NOT NULL CHECK (status IN ('queued','running','paused','cancelled','done','failed')),
  fence integer NOT NULL DEFAULT 0, holder text, lease_until timestamptz,
  checkpoint jsonb, result jsonb, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE session (
  id uuid PRIMARY KEY, actor text NOT NULL, secret_sha char(64) NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL, revoked boolean NOT NULL DEFAULT false);
CREATE FUNCTION refuse_change() RETURNS trigger LANGUAGE plpgsql AS
  $$ BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END $$;
CREATE TRIGGER decision_immutable BEFORE UPDATE OR DELETE ON decision FOR EACH ROW EXECUTE FUNCTION refuse_change();
CREATE TRIGGER choice_immutable BEFORE UPDATE OR DELETE ON choice FOR EACH ROW EXECUTE FUNCTION refuse_change();
CREATE TRIGGER correction_immutable BEFORE UPDATE OR DELETE ON correction FOR EACH ROW EXECUTE FUNCTION refuse_change();
CREATE TRIGGER atlas_immutable BEFORE UPDATE OR DELETE ON atlas FOR EACH ROW EXECUTE FUNCTION refuse_change();`);
  }
  async down(q: QueryRunner) {
    await q.query(`DROP TABLE session, job, note_op, quarantine, projection,
      outbox, correction, receipt, choice, decision, dive, certificate,
      atlas_source, atlas; DROP FUNCTION refuse_change;`);
  }
}
/** Serves "latest correction covering this world" without a sort. */
export class CorrectionLookup1767229200000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(
      `CREATE INDEX correction_lookup ON correction (revision, world, seq DESC)`,
    );
  }
  async down(q: QueryRunner) {
    await q.query(`DROP INDEX correction_lookup`);
  }
}
export const db = new DataSource({
  type: "postgres",
  url: process.env.DATABASE_URL,
  migrations: [Initial1767225600000, CorrectionLookup1767229200000],
  migrationsTransactionMode: "each",
  poolSize: Number(process.env.DB_POOL || 12),
});
/** One process migrates at a time; the others wait and find nothing to do. */
export async function connect() {
  await db.initialize();
  const q = db.createQueryRunner();
  await q.query("SELECT pg_advisory_lock(7013)");
  try {
    await db.runMigrations();
  } finally {
    await q.query("SELECT pg_advisory_unlock(7013)");
    await q.release();
  }
}
