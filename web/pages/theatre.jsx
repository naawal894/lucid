import React, { useEffect, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, follow } from "../api";
import { actions } from "../store";
import * as offline from "../offline";
import {
  Cues,
  Field,
  messageText,
  modeName,
  MODES,
  Pick,
  Status,
  Trace,
  useLoad,
  words,
} from "../parts";
import { AtlasChoice, useAtlas } from "./atlas";

export default function TheatrePage() {
  const { id } = useParams();
  return id ? <Dive key={id} id={id} /> : <Lobby />;
}
function Lobby() {
  const go = useNavigate();
  const [name, set] = useState("");
  const role = useSelector((s) => s.session.role);
  const list = useLoad(() => api("/api/dives"), []);
  return (
    <>
      <h1>Theatre</h1>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          go(`/theatre/${name}`);
        }}
      >
        <Field label="Dive name">
          <input
            value={name}
            onChange={(e) => set(e.target.value)}
            pattern="[a-z0-9\-]{1,40}"
            title="1 to 40 lowercase letters, digits or hyphens"
            required
          />
        </Field>
        <button className="main">Enter dive</button>
      </form>
      <h2>{role === "keeper" ? "All dives" : "Published dives"}</h2>
      <Status of={list} />
      {list.data && !list.data.length && (
        <p>None yet. Enter a dive name to begin.</p>
      )}
      <ul className="list">
        {list.data?.map((d) => (
          <li key={d.id}>
            <Link
              to={
                d.phase === "Published"
                  ? `/archive/${d.id}`
                  : `/theatre/${d.id}`
              }
            >
              {d.id}
            </Link>{" "}
            {d.title}, {d.kind}, {d.phase.toLowerCase()}
          </li>
        ))}
      </ul>
    </>
  );
}
const linkText = {
  live: "Live",
  connecting: "Connecting…",
  offline: "Offline. Showing the last view saved on this device.",
};
function Dive({ id }) {
  const d = useDispatch();
  const { role, status } = useSelector((s) => s.session);
  const { view, link } = useSelector((s) => s.theatre);
  useEffect(() => {
    d(actions.theatre.entered(id));
    const refresh = async () =>
      d(actions.theatre.drafts(await offline.drafts(role, id)));
    const sync = async () => {
      await offline.settle(role, id).catch(() => {});
      await refresh();
    };
    offline.lastView(role, id).then((v) => {
      if (v) d(actions.theatre.projected({ view: v, link: "connecting" }));
    });
    void refresh();
    const stop = follow(
      id,
      (v) => {
        d(actions.theatre.projected({ view: v }));
        void offline.keepView(role, id, v).then(sync);
      },
      (l) => {
        d(actions.theatre.link(l));
        if (l === "live") void sync();
      },
    );
    return stop;
  }, [id, role, status === "in"]);
  return (
    <>
      <p className="crumb">
        <Link to="/theatre">Theatre</Link> / {id}
      </p>
      <h1>{view?.title ?? id}</h1>
      <p role="status" className={`link ${link}`}>
        {linkText[link]}
      </p>
      {!view ? null : role === "keeper" ? (
        <Keeper id={id} view={view} />
      ) : view.phase === "Published" ? (
        <p>
          Published. <Link to={`/archive/${id}`}>Open the public record</Link>
        </p>
      ) : (
        <Guide id={id} view={view} role={role} />
      )}
    </>
  );
}
function Guide({ id, view, role }) {
  const d = useDispatch();
  const { drafts, link } = useSelector((s) => s.theatre);
  const [busy, hold] = useState(false);
  if (view.phase === "Asleep")
    return <p>The keeper has not opened this dive. This page will update.</p>;
  const pending = drafts.find(
    (x) => x.beat === view.beat && x.state === "drafted",
  );
  const choose = async (bit) => {
    hold(true);
    await offline.draft(role, view, bit);
    d(actions.theatre.drafts(await offline.drafts(role, id)));
    await offline.settle(role, id).catch(() => {});
    d(actions.theatre.drafts(await offline.drafts(role, id)));
    const next = await api(`/api/dive/${id}`).catch(() => null);
    if (next) d(actions.theatre.projected({ view: next }));
    hold(false);
  };
  const official = view.instruction;
  return (
    <div className={`console ${role}`}>
      <h2>
        {view.phase === "Awake"
          ? "All beats are complete"
          : `Beat ${view.beat} of ${view.beats}`}
      </h2>
      <p>
        {view.kind === "official" ? "Official dive" : "Rehearsal"}.{" "}
        {modeName[view.channel]}.
      </p>
      <h3>{role === "iris" ? "What you see" : "What you hear"}</h3>
      <Cues seat={role} bits={view.prefix} />
      <h3>Your choices</h3>
      <p data-testid="own">
        {view.own
          ? [...view.own]
              .map((b, i) => `Beat ${i + 1}: ${words.act[b]} (${b})`)
              .join(". ")
          : "None yet."}
      </p>
      <h3>Message</h3>
      <p data-testid="message">
        <code>{view.message}</code>{" "}
        {view.message === "_" && view.channel === role
          ? "You are the sender. The theatre never confirms delivery."
          : messageText(view.message)}
      </p>
      {official && (
        <p className="instruction">
          Your instruction for <code>{official.history}</code> is{" "}
          <strong>
            {words.act[official.bit]} ({official.bit})
          </strong>
          .
        </p>
      )}
      {view.phase === "Awake" ? (
        <p>Waiting for the keeper to publish.</p>
      ) : view.status === "sealed" ? (
        <p data-testid="sealed">
          <strong>Your choice is sealed.</strong> The next beat opens when both
          seats have finished.
        </p>
      ) : (
        <div className="choices" role="group" aria-label="Choose for this beat">
          {[0, 1].map((bit) => (
            <button
              key={bit}
              disabled={busy || (official && official.bit !== bit)}
              onClick={() => choose(bit)}
            >
              {bit ? "Release" : "Hold"} <span className="bit">{bit}</span>
            </button>
          ))}
        </div>
      )}
      {link === "offline" && view.status === "open" && (
        <p>
          You can still choose. It is saved as a draft and sent after this page
          reconnects, if beat {view.beat} is still open.
        </p>
      )}
      {pending && (
        <p>
          Draft waiting: {words.act[pending.bit]} ({pending.bit}).
        </p>
      )}
      {drafts.length > 0 && (
        <details>
          <summary>Choices made on this device</summary>
          <ul className="list" data-testid="drafts">
            {drafts.map((x) => (
              <li key={x.id}>
                Beat {x.beat}, {words.act[x.bit]} ({x.bit}):{" "}
                <strong>{x.state}</strong>. {x.note}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
function Keeper({ id, view }) {
  const [error, fail] = useState("");
  const send = async (body) => {
    fail("");
    // The key survives a reload, so a lost reply cannot cause a second draw.
    const slot = `lucid:key:${id}:${body.action}`;
    const key = sessionStorage.getItem(slot) ?? crypto.randomUUID();
    sessionStorage.setItem(slot, key);
    try {
      await api(`/api/dive/${id}`, { key, ...body });
      sessionStorage.removeItem(slot);
    } catch (e) {
      if (e.status) sessionStorage.removeItem(slot);
      fail(e.message);
    }
  };
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {view.phase === "Asleep" ? (
        <Opening send={send} />
      ) : (
        <>
          <p>
            World <strong>{view.world}</strong>, {view.place}. Line {view.link}.{" "}
            {modeName[view.channel]}. {view.kind}. Journal version{" "}
            {view.version}. {view.phase}.
          </p>
          {view.draw && (
            <p>
              Ticket {view.draw.ticket} of {view.draw.totalTickets} (
              {view.draw.source}), entry {view.draw.entry + 1}. Guaranteed value{" "}
              {view.draw.guarantee}.
            </p>
          )}
          {view.pending && Object.keys(view.pending).length > 0 && (
            <p>
              Beat {view.beat}: {Object.keys(view.pending)[0]} has sealed a
              choice. Waiting for the other seat.
            </p>
          )}
          <Trace
            result={view.result}
            trace={view.trace}
            histories={view.histories}
          />
          <p>
            {view.result.fractured
              ? `Fractured: ${view.result.reason}. Accumulated points, for diagnosis only: ${view.result.accumulated}.`
              : `Intact. Score so far: ${view.result.accumulated}.`}
          </p>
          {view.phase === "Awake" && (
            <button
              className="main"
              onClick={() => send({ action: "publish", version: view.version })}
            >
              Publish this dive
            </button>
          )}
          {view.phase === "Published" && (
            <Link to={`/archive/${id}`}>Open the public record</Link>
          )}
          <Lenses id={id} version={view.version} />
        </>
      )}
    </>
  );
}
function Opening({ send }) {
  const { atlas, revision } = useAtlas();
  const [world, W] = useState("");
  const [channel, C] = useState("silent");
  const [kind, K] = useState("rehearsal");
  const [test, T] = useState("");
  if (!atlas) return <p role="status">Loading…</p>;
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        void send({
          action: "open",
          version: 0,
          atlas: revision,
          world: world || atlas.worlds[0].id,
          channel,
          kind,
          ...(kind === "official" && test !== ""
            ? { testTicket: Number(test) }
            : {}),
        });
      }}
    >
      <h2>Open this dive</h2>
      <AtlasChoice />
      <Pick
        label="World"
        value={world || atlas.worlds[0].id}
        onChange={W}
        options={atlas.worlds.map((w) => [w.id, `${w.id}, ${w.place}`])}
      />
      <Pick
        label="Line"
        value={channel}
        onChange={C}
        options={MODES.map((m) => [m, modeName[m]])}
      />
      <Pick
        label="Designation"
        value={kind}
        onChange={K}
        options={[
          ["rehearsal", "Rehearsal: guides choose freely"],
          ["official", "Official: a certified lottery is drawn"],
        ]}
      />
      {kind === "official" && (
        <Field label="Test ticket (leave empty for a live draw)">
          <input
            type="number"
            min="0"
            value={test}
            onChange={(e) => T(e.target.value)}
          />
        </Field>
      )}
      <button className="main">Open dive</button>
    </form>
  );
}
function Lenses({ id, version }) {
  const [at, set] = useState(null);
  const v = Math.min(at ?? version, version);
  const both = useLoad(
    () =>
      Promise.all(
        ["iris", "echo"].map((s) => api(`/api/dive/${id}?at=${v}&as=${s}`)),
      ),
    [id, v],
  );
  return (
    <section>
      <h2>What each guide could see</h2>
      <Field label={`Journal version ${v} of ${version}`}>
        <input
          type="range"
          min="0"
          max={version}
          value={v}
          onChange={(e) => set(Number(e.target.value))}
        />
      </Field>
      <Status of={both} />
      <div className="two">
        {both.data?.map((x, i) => (
          <div key={i} className={`console ${["iris", "echo"][i]}`}>
            <h3>{["Iris", "Echo"][i]}</h3>
            {x.prefix ? (
              <>
                <Cues seat={["iris", "echo"][i]} bits={x.prefix} />
                <p>
                  <code>{x.history}</code> {x.status}. {messageText(x.message)}
                </p>
              </>
            ) : (
              <p>Asleep.</p>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
