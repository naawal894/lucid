/*
 * Local stack without Docker: PostgreSQL 17, a Redis-compatible server, two
 * API replicas, two workers and a round-robin proxy on port 8080.
 *   npm run local            keep running (data kept in .local)
 * Also used by the tests and the workload through start().
 */
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const root = path.join(__dirname, "..");
const LOCAL = {
  JWT_SECRET: "local-demonstration-key-not-for-deployment",
  KEEPER_PASSWORD: "keeper-local",
  IRIS_PASSWORD: "iris-local",
  ECHO_PASSWORD: "echo-local",
};
// Windows refuses to start programs from very long paths, so binaries and the
// database live in one short folder. Delete it to remove every local trace.
const short = process.env.LUCID_HOME ?? path.join(os.homedir(), "lucid-local");
function run(file, args) {
  return new Promise((ok, no) => {
    const c = spawn(file, args, { stdio: "ignore", windowsHide: true });
    c.once("error", no);
    c.once("exit", (code) =>
      code ? no(Error(`${path.basename(file)} exited ${code}`)) : ok(),
    );
  });
}
function pgHome() {
  const scope = path.join(root, "node_modules", "@embedded-postgres");
  const from = path.join(scope, fs.readdirSync(scope)[0], "native");
  if (process.platform !== "win32") return from;
  const to = path.join(short, "pg17");
  if (!fs.existsSync(path.join(to, "ready"))) {
    fs.cpSync(from, to, { recursive: true });
    fs.writeFileSync(path.join(to, "ready"), "");
  }
  return to;
}
async function postgres(data, port, fresh) {
  const exe = (n) =>
    path.join(pgHome(), "bin", process.platform === "win32" ? `${n}.exe` : n);
  if (fresh) fs.rmSync(data, { recursive: true, force: true });
  if (!fs.existsSync(path.join(data, "PG_VERSION")))
    await run(exe("initdb"), [
      "-D",
      data,
      "-U",
      "lucid",
      "--auth=trust",
      "--encoding=UTF8",
      "--locale=C",
    ]);
  const ctl = (...a) => run(exe("pg_ctl"), ["-D", data, "-w", ...a]);
  await ctl(
    "-l",
    path.join(data, "server.log"),
    "-o",
    `-p ${port} -c listen_addresses=127.0.0.1 -c max_connections=120`,
    "start",
  );
  const { Client } = require("pg");
  const c = new Client({
    host: "127.0.0.1",
    port,
    user: "lucid",
    database: "postgres",
  });
  await c.connect();
  if (
    !(await c.query("SELECT 1 FROM pg_database WHERE datname='lucid'")).rowCount
  )
    await c.query("CREATE DATABASE lucid");
  await c.end();
  return { stop: () => ctl("-m", "fast", "stop") };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function start(o = {}) {
  const base = o.base ?? 8080;
  const dir = o.dir ?? path.join(root, ".local");
  fs.mkdirSync(dir, { recursive: true });
  const children = {};
  const children_env = {};
  let pg, redis;
  const env = { ...process.env, ...LOCAL, FAULTS: "yes", ...o.env };
  if (!env.DATABASE_URL) {
    pg = await postgres(path.join(short, `data-${base}`), base + 50, o.fresh);
    env.DATABASE_URL = `postgres://lucid:local@127.0.0.1:${base + 50}/lucid`;
  }
  if (!env.REDIS_URL) {
    // A short folder avoids the Windows path limit during extraction.
    process.env.REDISMS_DOWNLOAD_DIR ??= path.join(short, "redis");
    const { RedisMemoryServer } = require("redis-memory-server");
    redis = new RedisMemoryServer({ instance: { port: base + 60 } });
    env.REDIS_URL = `redis://127.0.0.1:${await redis.getPort()}`;
  }
  const launch = (name, file, extra) => {
    const out = fs.openSync(path.join(dir, name + ".log"), "a");
    children_env[name] = [file, extra];
    const c = spawn(
      process.execPath,
      [path.join(o.dist ?? path.join(root, "dist"), file)],
      {
        cwd: root,
        env: {
          ...env,
          NODE_NAME: name,
          TRACE_FILE: path.join(dir, "traces.jsonl"),
          ...extra,
        },
        stdio: ["ignore", out, out],
      },
    );
    children[name] = c;
    return c;
  };
  const ready = async (url, tries = 150) => {
    for (let i = 0; i < tries; i++) {
      if (
        await fetch(url).then(
          (r) => r.ok,
          () => false,
        )
      )
        return;
      await wait(200);
    }
    throw Error("Not ready: " + url);
  };
  const ports = { east: base + 1, west: base + 2 };
  launch("east", "main.js", { PORT: ports.east });
  launch("west", "main.js", { PORT: ports.west });
  launch("loom-1", "worker.js", { METRICS_PORT: base + 11 });
  launch("loom-2", "worker.js", { METRICS_PORT: base + 12 });
  await Promise.all([
    ...Object.values(ports).map((p) => ready(`http://127.0.0.1:${p}/ready`)),
    ready(`http://127.0.0.1:${base + 11}/`),
    ready(`http://127.0.0.1:${base + 12}/`),
  ]);
  let turn = 0;
  const order = () => {
    const p = Object.values(ports);
    return turn++ % 2 ? p.reverse() : p;
  };
  const proxy = http.createServer((req, res) => {
    if (req.url === "/metrics") return res.writeHead(404).end();
    const parts = [];
    req.on("data", (d) => parts.push(d));
    req.on("end", () => {
      const body = Buffer.concat(parts);
      const attempt = ([port, ...rest]) => {
        const up = http.request(
          {
            host: "127.0.0.1",
            port,
            path: req.url,
            method: req.method,
            headers: req.headers,
          },
          (r) => {
            res.writeHead(r.statusCode, r.headers);
            r.pipe(res);
            r.on("error", () => res.destroy());
          },
        );
        up.on("error", (e) => {
          // Like nginx: only retry when the request was never delivered, or is a read.
          if (
            rest.length &&
            !res.headersSent &&
            (e.code === "ECONNREFUSED" || req.method === "GET")
          )
            attempt(rest);
          else if (!res.headersSent)
            res.writeHead(502).end('{"message":"Upstream unavailable"}');
          else res.destroy();
        });
        res.on("close", () => up.destroy());
        up.end(body);
      };
      attempt(order());
    });
  });
  await new Promise((r) => proxy.listen(base, "127.0.0.1", r));
  const kill = (name) =>
    new Promise((r) => {
      const c = children[name];
      if (!c || c.exitCode !== null || c.signalCode) return r();
      c.once("exit", r);
      c.kill("SIGKILL");
    });
  return {
    url: `http://127.0.0.1:${base}`,
    east: `http://127.0.0.1:${ports.east}`,
    west: `http://127.0.0.1:${ports.west}`,
    workers: [`http://127.0.0.1:${base + 11}`, `http://127.0.0.1:${base + 12}`],
    env,
    dir,
    kill,
    children,
    async restart(name) {
      await kill(name);
      const [file, extra] = children_env[name];
      launch(name, file, extra);
      await ready(
        extra.PORT
          ? `http://127.0.0.1:${extra.PORT}/ready`
          : `http://127.0.0.1:${extra.METRICS_PORT}/`,
      );
    },
    async stop() {
      proxy.closeAllConnections();
      proxy.close();
      await Promise.all(Object.keys(children).map(kill));
      await redis?.stop();
      await pg?.stop();
    },
  };
}
module.exports = { start, wait, LOCAL };
if (require.main === module)
  start({ base: Number(process.env.PORT || 8080) })
    .then((s) => {
      console.log(
        `Lucid is ready at ${s.url}\nAccounts: keeper / keeper-local, iris / iris-local, echo / echo-local\nCtrl+C stops it.`,
      );
      const end = () => s.stop().then(() => process.exit(0));
      process.on("SIGINT", end);
      process.on("SIGTERM", end);
    })
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
