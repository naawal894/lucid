/*
 * Runs against the Docker stack. Confirms that Prometheus scrapes every
 * instance, Grafana has the dashboard, traces arrive, and a stopped API
 * replica fires LucidInstanceDown and then clears.
 */
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const prom = "http://127.0.0.1:9090";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const get = async (url, headers) => {
  const r = await fetch(url, { headers });
  if (!r.ok) throw Error(`${r.status} from ${url}`);
  return r.json();
};
async function until(name, fn, seconds = 90) {
  const begun = Date.now();
  let last;
  while (Date.now() - begun < seconds * 1000) {
    try {
      const v = await fn();
      if (v)
        return {
          name,
          pass: true,
          seconds: Math.round((Date.now() - begun) / 1000),
          detail: v,
        };
    } catch (e) {
      last = e.message;
    }
    await wait(1000);
  }
  return { name, pass: false, detail: last ?? "condition not reached" };
}
const firing = async () =>
  (await get(`${prom}/api/v1/alerts`)).data.alerts
    .filter(
      (a) => a.state === "firing" && a.labels.alertname === "LucidInstanceDown",
    )
    .map((a) => a.labels.instance);
(async () => {
  const auth = {
    Authorization:
      "Basic " +
      Buffer.from(`admin:${process.env.GRAFANA_PASSWORD}`).toString("base64"),
  };
  const checks = [];
  checks.push(
    await until("Prometheus scrapes two replicas and two workers", async () => {
      const t = (await get(`${prom}/api/v1/targets`)).data.activeTargets;
      return (
        t.length === 4 &&
        t.every((x) => x.health === "up") &&
        t.map((x) => x.labels.instance).sort()
      );
    }),
  );
  checks.push(
    await until("Grafana serves the provisioned dashboard", async () => {
      const d = await get(
        "http://127.0.0.1:3100/api/dashboards/uid/lucid",
        auth,
      );
      return `${d.dashboard.title}, ${d.dashboard.panels.length} panels`;
    }),
  );
  checks.push(
    await until("Traces arrive from the API and the workers", async () => {
      const s = (await get("http://127.0.0.1:16686/api/services")).data ?? [];
      return s.includes("lucid-api") && s.includes("lucid-worker") && s;
    }),
  );
  execFileSync("docker", ["compose", "stop", "east"]);
  checks.push(
    await until(
      "Stopping east fires LucidInstanceDown",
      async () => (await firing()).includes("east:3000") && "east:3000",
    ),
  );
  checks.push(
    await until(
      "The theatre still answers through west",
      async () => (await get("http://127.0.0.1:8080/ready")).node,
    ),
  );
  execFileSync("docker", ["compose", "start", "east"]);
  checks.push(
    await until(
      "The alert clears after recovery",
      async () => !(await firing()).length && "no alert firing",
    ),
  );
  const report = {
    ranAt: new Date().toISOString(),
    pass: checks.every((c) => c.pass),
    checks,
  };
  fs.mkdirSync("evidence", { recursive: true });
  fs.writeFileSync(
    "evidence/monitoring-drill.json",
    JSON.stringify(report, null, 1) + "\n",
  );
  console.log(JSON.stringify(report, null, 1));
  process.exitCode = report.pass ? 0 : 1;
})();
