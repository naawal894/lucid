/* Minimal API client shared by rehearsals, tests and the workload. */
const { randomUUID } = require("node:crypto");
const base = process.env.BASE_URL || "http://127.0.0.1:8080";
async function raw(url, token, body) {
  const r = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const text = await r.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return {
    status: r.status,
    data,
    node: r.headers.get("x-node"),
    cookie: r.headers.get("set-cookie"),
  };
}
async function call(url, token, body) {
  const r = await raw(url, token, body);
  if (r.status >= 400)
    throw Object.assign(
      Error(`${r.status} ${JSON.stringify(r.data.message ?? r.data)}`),
      { status: r.status },
    );
  return r.data;
}
async function login(name, at = base) {
  const password =
    process.env[`${name.toUpperCase()}_PASSWORD`] || `${name}-local`;
  return (await call(`${at}/login`, null, { name, password })).token;
}
async function logins(at = base) {
  const [keeper, iris, echo] = await Promise.all(
    ["keeper", "iris", "echo"].map((n) => login(n, at)),
  );
  return { keeper, iris, echo };
}
/**
 * Plays a starter command file. Translation: open gains version 0 and an atlas
 * revision, choose gains the open beat, publish gains the journal version.
 */
async function perform(
  commands,
  dive,
  { at = base, tokens, atlas, onStep, open = {} } = {},
) {
  tokens ??= await logins(at);
  const url = `${at}/api/dive/${dive}`;
  const steps = [];
  for (const c of commands) {
    const role = c.seat ?? "keeper";
    const now = await call(url, tokens.keeper);
    const extra =
      c.action === "choose"
        ? { beat: now.trace.length + 1 }
        : c.action === "open"
          ? { version: 0, ...(atlas ? { atlas } : {}), ...open }
          : { version: now.version };
    await call(url, tokens[role], { ...c, ...extra, key: randomUUID() });
    const state = await call(url, tokens.keeper);
    const lens = async (s) =>
      call(`${url}?at=${state.version}&as=${s}`, tokens.keeper);
    const step = {
      version: state.version,
      command: c,
      iris: await lens("iris"),
      echo: await lens("echo"),
      keeper: state,
    };
    steps.push(step);
    await onStep?.(step);
  }
  return {
    steps,
    events: await call(`${url}/events`, tokens.keeper),
    final: steps.at(-1).keeper,
  };
}
module.exports = { raw, call, login, logins, perform, base };
