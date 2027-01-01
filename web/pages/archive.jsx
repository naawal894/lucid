import React, { useEffect, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import { actions } from "../store";
import * as offline from "../offline";
import {
  Cues,
  Download,
  Field,
  messageText,
  modeName,
  Pick,
  Status,
  Trace,
  useLoad,
} from "../parts";

export default function ArchivePage() {
  const { id } = useParams();
  return id ? <Record key={id} id={id} /> : <Index />;
}
function Index() {
  const list = useLoad(() => api("/api/dives"), []);
  const shown = list.data?.filter((d) => d.phase === "Published");
  return (
    <>
      <h1>Archive</h1>
      <Status of={list} />
      {shown && !shown.length && <p>No dive has been published yet.</p>}
      <ul className="list">
        {shown?.map((d) => (
          <li key={d.id}>
            <Link to={`/archive/${d.id}`}>{d.id}</Link> {d.title}, world{" "}
            {d.world}, {d.kind}
          </li>
        ))}
      </ul>
    </>
  );
}
function Record({ id }) {
  const role = useSelector((s) => s.session.role);
  const record = useLoad(
    () =>
      Promise.all([
        api(`/api/dive/${id}`),
        api(`/api/dive/${id}/events`),
        api(`/api/dive/${id}/draw`),
      ]),
    [id],
  );
  if (!record.data) return <Status of={record} />;
  const [view, events, draw] = record.data;
  return (
    <>
      <p className="crumb">
        <Link to="/archive">Archive</Link> / {id}
      </p>
      <h1>{view.place}</h1>
      <p>
        {view.title}, world {view.world}. {modeName[view.channel]}, line{" "}
        {view.link}. {view.kind === "official" ? "Official dive" : "Rehearsal"}.
        {view.parent && (
          <>
            {" "}
            Follows <Link to={`/archive/${view.parent}`}>{view.parent}</Link>.
          </>
        )}
      </p>
      <Replay view={view} />
      {draw.draw && <Draw d={draw} view={view} />}
      <Interpretations id={id} view={view} role={role} />
      <Notes id={id} view={view} role={role} />
      <h2>Journal</h2>
      <ol className="list">
        {events.map((e) => (
          <li key={e.version}>
            {e.actor} {e.command.action}
            {e.command.beat ? ` beat ${e.command.beat}, ${e.command.bit}` : ""}
          </li>
        ))}
      </ol>
      <Download name={id} data={{ view, events, draw }}>
        Download the record
      </Download>
    </>
  );
}
function Replay({ view }) {
  const d = useDispatch();
  const { frame, playing } = useSelector((s) => s.replay);
  const last = view.trace.length;
  const set = (x) => d(actions.replay.set(x));
  useEffect(() => {
    set({ frame: 1, playing: false, sequence: 0 });
  }, [view.dive]);
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => d(actions.replay.tick(last)), 1200);
    return () => clearInterval(t);
  }, [playing, last]);
  const h = view.histories[Math.min(frame, last) - 1];
  return (
    <section>
      <h2>Replay</h2>
      <div className="row" role="group" aria-label="Replay controls">
        <button
          disabled={frame <= 1}
          onClick={() => set({ frame: frame - 1, playing: false })}
        >
          Previous beat
        </button>
        <button
          onClick={() =>
            set(
              playing
                ? { playing: false }
                : { playing: true, frame: frame >= last ? 1 : frame },
            )
          }
        >
          {playing ? "Pause" : "Play"}
        </button>
        <button
          disabled={frame >= last}
          onClick={() => set({ frame: frame + 1, playing: false })}
        >
          Next beat
        </button>
        <span role="status">
          Beat {frame} of {last}
        </span>
      </div>
      <div className="two">
        {["iris", "echo"].map((seat) => {
          const [, prefix, , message] = h[seat].split("/");
          return (
            <div key={seat} className={`console ${seat}`}>
              <h3>{seat === "iris" ? "Iris knew" : "Echo knew"}</h3>
              <Cues seat={seat} bits={prefix} />
              <p>
                <code>{h[seat]}</code> {messageText(message)}
              </p>
            </div>
          );
        })}
      </div>
      <Trace result={view.result} trace={view.trace} upTo={frame} />
    </section>
  );
}
function Draw({ d, view }) {
  return (
    <section>
      <h2>The draw</h2>
      <p>
        Ticket {d.draw.ticket} of {d.draw.totalTickets} fell in [
        {d.draw.interval.from}, {d.draw.interval.to}), which is entry{" "}
        {d.draw.entry + 1}. Source: {d.draw.source}.
      </p>
      <p>
        This world’s expected score was {d.expected}; it scored{" "}
        {view.result.final}. The guarantee of {d.guarantee} is an average over
        the draw, fixed before anyone knew the ticket. One performance can land
        below it.
      </p>
      <ul className="list">
        {d.realisedScores.map((r) => (
          <li key={r.score}>
            Score {r.score}: {r.tickets} tickets, probability {r.probability}
          </li>
        ))}
      </ul>
    </section>
  );
}
function Interpretations({ id, view, role }) {
  const d = useDispatch();
  const seq = useSelector((s) => s.replay.sequence);
  const r = useLoad(
    () =>
      Promise.all([
        api(`/api/dive/${id}/interpretation?seq=0`),
        api(`/api/dive/${id}/interpretation?seq=${seq}`),
      ]),
    [id, seq],
  );
  const calculating = r.data?.[1].projections.versions.some(
    (v) => v.state === "calculating",
  );
  useEffect(() => {
    if (!calculating) return;
    const t = setTimeout(r.reload, 700);
    return () => clearTimeout(t);
  }, [calculating, r.data]);
  const length = r.data?.[1].archiveLength ?? 0;
  return (
    <section>
      <h2>As played, and as corrected</h2>
      <p>
        Choices, cues and the message never change. A correction only changes
        what those same choices would have earned.
      </p>
      <Pick
        label="Archive sequence"
        value={seq}
        onChange={(v) => d(actions.replay.set({ sequence: Number(v) }))}
        options={Array.from({ length: length + 1 }, (_, i) => [
          i,
          i ? `After correction ${i}` : "0, original atlas",
        ])}
      />
      <Status of={r} />
      {r.data && (
        <div className="two">
          {[
            ["As played", r.data[0]],
            [seq ? `After correction ${seq}` : "Selected: original", r.data[1]],
          ].map(([t, x], i) => (
            <div key={i} className="panel" data-testid={`interpretation-${i}`}>
              <h3>{t}</h3>
              <p>
                {x.fractured
                  ? `Fractured. ${x.reason}`
                  : `Intact, ${x.final} points`}
              </p>
              <Trace result={x} trace={view.trace} sources />
              <p>
                Stored through journal version {x.projections.contiguousVersion}{" "}
                of {x.projections.journalVersion}.
              </p>
            </div>
          ))}
        </div>
      )}
      {role === "keeper" && <Correct view={view} done={r.reload} />}
    </section>
  );
}
function Correct({ view, done }) {
  const [f, set] = useState({ from: 1, to: 2, tiles: "", reason: "" });
  const [said, say] = useState("");
  const on = (k) => (e) => set({ ...f, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault();
    try {
      const r = await api(`/api/atlases/${view.atlas}/archive/corrections`, {
        key: crypto.randomUUID(),
        world: view.world,
        from: Number(f.from),
        to: Number(f.to),
        tiles: f.tiles.trim().split(/[\s,]+/),
        reason: f.reason,
      });
      say(`Accepted as archive sequence ${r.sequence}.`);
      done();
    } catch (x) {
      say(`Not accepted: ${x.message}`);
    }
  };
  return (
    <details>
      <summary>Add a correction for world {view.world}</summary>
      <form className="stack" onSubmit={submit}>
        <div className="row">
          <Field label="First beat">
            <input
              type="number"
              min="1"
              max="3"
              value={f.from}
              onChange={on("from")}
            />
          </Field>
          <Field label="End beat (not included)">
            <input
              type="number"
              min="2"
              max="4"
              value={f.to}
              onChange={on("to")}
            />
          </Field>
        </div>
        <Field label="One tile per beat, separated by spaces">
          <input
            value={f.tiles}
            onChange={on("tiles")}
            required
            placeholder="+--+ -++-"
          />
        </Field>
        <Field label="Reason">
          <input
            value={f.reason}
            onChange={on("reason")}
            required
            maxLength={300}
          />
        </Field>
        <button className="main">Append correction</button>
        <p role="status">{said}</p>
      </form>
    </details>
  );
}
function Notes({ id, view, role }) {
  const [text, T] = useState("");
  const [beat, B] = useState(1);
  const [queued, Q] = useState([]);
  const [said, say] = useState("");
  const notes = useLoad(() => api(`/api/dive/${id}/notes`), [id]);
  const sync = async () => {
    try {
      await offline.sendNotes(role, id);
      notes.reload();
      say("");
    } catch (e) {
      say(
        e.status
          ? `Not accepted: ${e.message}`
          : "Saved on this device. It will be sent when you reconnect.",
      );
    }
    Q(await offline.queuedNotes(role, id));
  };
  useEffect(() => {
    void sync();
    window.addEventListener("online", sync);
    return () => window.removeEventListener("online", sync);
  }, [id]);
  const write = async (op) => {
    await offline.queueNote(role, id, { tag: crypto.randomUUID(), ...op });
    await sync();
  };
  return (
    <section>
      <h2>Notes</h2>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void write({ op: "add", beat: Number(beat), text: text.trim() });
          T("");
        }}
      >
        <Pick
          label="Beat"
          value={beat}
          onChange={B}
          options={view.trace.map((_, i) => [i + 1, i + 1])}
        />
        <Field label="Note">
          <input
            value={text}
            maxLength={90}
            onChange={(e) => T(e.target.value)}
          />
        </Field>
        <button disabled={!text.trim()}>Add note</button>
      </form>
      <p role="status">{said}</p>
      <ul className="list" data-testid="notes">
        {notes.data?.visible.map((n) => (
          <li key={n.beat + n.text}>
            Beat {n.beat}: {n.text} ({n.authors.join(", ")}){" "}
            <button
              className="quiet"
              aria-label={`Remove note ${n.text}`}
              onClick={() => write({ op: "remove", seen: n.tags })}
            >
              Remove
            </button>
          </li>
        ))}
        {queued.map((q) => (
          <li key={q.id}>
            Waiting to send: {q.op.op === "add" ? q.op.text : "a removal"}
          </li>
        ))}
      </ul>
    </section>
  );
}
