import { api } from "./api";
/*
 * IndexedDB keeps three things: authorised snapshots, choice drafts and note
 * operations. A draft stores its command key before the first send, so a
 * reload can ask the server whether that exact command was accepted.
 */
const STORES = ["views", "drafts", "notes"];
function database() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open("lucid-v2", 1);
    r.onupgradeneeded = () =>
      STORES.forEach((s) => r.result.createObjectStore(s, { keyPath: "id" }));
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function use(store, fn) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readwrite");
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => {
      db.close();
      resolve(req?.result);
    };
    tx.onabort = () => reject(tx.error);
  });
}
const put = (s, row) => use(s, (o) => o.put(row));
const mine = async (s, role, dive) =>
  (await use(s, (o) => o.getAll())).filter(
    (x) => x.role === role && x.dive === dive,
  );
export const keepView = (role, dive, view) =>
  put("views", { id: `${role}:${dive}`, role, dive, view });
export const lastView = async (role, dive) =>
  (await use("views", (o) => o.get(`${role}:${dive}`)))?.view;
export const drafts = async (role, dive) =>
  (await mine("drafts", role, dive)).sort(
    (a, b) => a.beat - b.beat || a.at - b.at,
  );
export async function draft(role, view, bit) {
  const row = {
    id: crypto.randomUUID(),
    role,
    dive: view.dive,
    beat: view.beat,
    beatRef: view.beatRef,
    bit,
    state: "drafted",
    note: "Saved on this device. Not sent yet.",
    at: Date.now(),
  };
  for (const d of await drafts(role, view.dive))
    if (d.state === "drafted" && d.beat === row.beat)
      await put("drafts", {
        ...d,
        state: "superseded",
        note: "Replaced by a newer draft.",
      });
  await put("drafts", row);
  return row;
}
let syncing = Promise.resolve();
/** Settles each open draft using the receipt first, then the live beat. */
export function settle(role, dive) {
  syncing = syncing.catch(() => {}).then(() => run(role, dive));
  return syncing;
}
async function run(role, dive) {
  const open = (await drafts(role, dive)).filter((d) =>
    ["drafted", "sealed"].includes(d.state),
  );
  if (!open.length) return;
  const mark = (d, state, note) => put("drafts", { ...d, state, note });
  for (const d of open) {
    const view = await api(`/api/dive/${dive}`);
    const past = !view.beatRef || view.beatRef !== d.beatRef;
    if (d.state === "sealed") {
      if (past) await mark(d, "resolved", "Both choices for this beat are in.");
      continue;
    }
    const { accepted } = await api(`/api/dive/${dive}/receipt/${d.id}`);
    if (accepted) {
      await mark(
        d,
        past ? "resolved" : "sealed",
        "The theatre already had this choice; only its reply was lost.",
      );
      continue;
    }
    if (past) {
      await mark(d, "superseded", "This beat has already moved on.");
      continue;
    }
    if (view.status === "sealed") {
      await mark(
        d,
        "superseded",
        `Another window for this seat already sealed ${view.own.at(-1)}.`,
      );
      continue;
    }
    try {
      await api(`/api/dive/${dive}`, {
        key: d.id,
        action: "choose",
        seat: role,
        beat: d.beat,
        bit: d.bit,
      });
      await mark(d, "sealed", "Accepted by the theatre.");
    } catch (e) {
      if (!e.status || e.status === 401 || e.status >= 500) throw e;
      await mark(d, "rejected", e.message);
    }
  }
}
export const queueNote = (role, dive, op) =>
  put("notes", { id: op.tag, role, dive, op });
export const queuedNotes = (role, dive) => mine("notes", role, dive);
export async function sendNotes(role, dive) {
  for (const n of await queuedNotes(role, dive)) {
    await api(`/api/dive/${dive}/notes`, n.op);
    await use("notes", (o) => o.delete(n.id));
  }
}
