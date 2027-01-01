import { createClient } from "redis";
import { metrics } from "./telemetry";
export const redis = createClient({
  url: process.env.REDIS_URL,
  disableOfflineQueue: true,
  socket: { reconnectStrategy: (n) => Math.min(n * 200, 2000) },
});
let warned = false;
redis.on("error", () => {
  if (!warned) console.warn('{"event":"cache-offline"}');
  warned = true;
});
redis.on("ready", () => (warned = false));
/**
 * Only immutable values are cached, and every key names the version or
 * interpretation it belongs to. There is nothing to invalidate; entries expire
 * after ten minutes and any Redis failure falls back to PostgreSQL.
 */
export async function immutable<T>(key: string, load: () => Promise<T>) {
  if (redis.isReady) {
    const hit = await redis.get(key).catch(() => null);
    if (hit) {
      metrics.cache.inc({ result: "hit" });
      return JSON.parse(hit) as T;
    }
  }
  metrics.cache.inc({ result: redis.isReady ? "miss" : "fallback" });
  const value = await load();
  if (redis.isReady)
    await redis.set(key, JSON.stringify(value), { EX: 600 }).catch(() => null);
  return value;
}
