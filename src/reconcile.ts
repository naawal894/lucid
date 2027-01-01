import "reflect-metadata";
import { connect, db } from "./database";
/** Requeues every projection that was requested but is not durable. */
async function main() {
  await connect();
  const [rows] = await db.query(`
    UPDATE outbox o SET sent=false WHERE sent AND NOT EXISTS (
      SELECT 1 FROM projection p WHERE p.dive=o.dive AND p.version=o.version
      AND p.interpretation=o.interpretation AND p.type=o.type) RETURNING o.id`);
  console.log(JSON.stringify({ requeued: rows.length }));
  await db.destroy();
}
void main();
