import { actions, store } from "./store";
const { dispatch, getState } = store;

export class ApiError extends Error {
  constructor(status, message) {
    super(Array.isArray(message) ? message.join("; ") : message);
    this.status = status;
  }
}
async function raw(url, data, token) {
  const res = await fetch(url, {
    method: data === undefined ? "GET" : "POST",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(data === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok)
    throw new ApiError(res.status, body.message ?? `Error ${res.status}`);
  return body;
}
let renewing = null;
/** The renewal cookie is HttpOnly; the access token lives only in memory. */
export function renew() {
  renewing ??= raw("/session/renew", {})
    .then((s) => {
      const before = getState().session.role;
      if (before && before !== s.role) location.reload();
      dispatch(actions.session.signedIn(s));
      return true;
    })
    .catch((e) => {
      if (e.status === 401)
        dispatch(
          getState().session.role
            ? actions.session.expired()
            : actions.session.signedOut(),
        );
      else if (getState().session.status === "starting")
        dispatch(actions.session.signedOut());
      return false;
    })
    .finally(() => (renewing = null));
  return renewing;
}
export async function api(url, data) {
  try {
    return await raw(url, data, getState().session.token);
  } catch (e) {
    if (e.status !== 401 || !(await renew())) throw e;
    return raw(url, data, getState().session.token);
  }
}
export async function signIn(name, password) {
  dispatch(actions.session.signedIn(await raw("/login", { name, password })));
}
export async function signOut() {
  await raw("/session/end", {}).catch(() => {});
  dispatch(actions.session.signedOut());
}

/** Resumable snapshot stream over fetch, so the token stays in a header. */
export function follow(dive, onView, onLink) {
  let stop = false;
  let cursor = "";
  let abort;
  (async () => {
    while (!stop) {
      try {
        abort = new AbortController();
        const res = await fetch(`/api/dive/${dive}/feed`, {
          headers: {
            Authorization: `Bearer ${getState().session.token}`,
            "Last-Event-ID": cursor,
          },
          signal: abort.signal,
        });
        if (res.status === 401) {
          if (!(await renew())) return;
          continue;
        }
        if (!res.ok) throw new ApiError(res.status, "Stream refused");
        onLink("live");
        const reader = res.body
          .pipeThrough(new TextDecoderStream())
          .getReader();
        let text = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          text += value;
          let end;
          while ((end = text.indexOf("\n\n")) >= 0) {
            const event = Object.fromEntries(
              text
                .slice(0, end)
                .split("\n")
                .map((l) => l.split(/: (.*)/s).slice(0, 2)),
            );
            text = text.slice(end + 2);
            if (event.event === "expired") await renew();
            if (event.event === "projection") {
              cursor = event.id;
              onView(JSON.parse(event.data));
            }
          }
        }
      } catch {
        if (stop) return;
      }
      if (stop) return;
      onLink("offline");
      await new Promise((r) => setTimeout(r, 1000));
    }
  })();
  return () => {
    stop = true;
    abort?.abort();
  };
}
