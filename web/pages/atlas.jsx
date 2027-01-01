import React, { useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { api } from "../api";
import { actions } from "../store";
import { Field, Status, useLoad } from "../parts";

export function AtlasChoice() {
  const d = useDispatch();
  const { items, revision } = useSelector((s) => s.atlas);
  return (
    <Field label="Atlas">
      <select
        value={revision ?? ""}
        onChange={(e) => d(actions.atlas.chosen(e.target.value))}
      >
        {items.map((a) => (
          <option key={a.revision} value={a.revision}>
            {a.title} ({a.revision.slice(0, 8)})
          </option>
        ))}
      </select>
    </Field>
  );
}
export function useAtlas() {
  const d = useDispatch();
  const { revision, current } = useSelector((s) => s.atlas);
  const load = useLoad(async () => {
    if (revision)
      d(actions.atlas.loaded(await api(`/api/atlas?revision=${revision}`)));
  }, [revision]);
  return { revision, atlas: current, load };
}
export default function AtlasPage() {
  const d = useDispatch();
  const { revision, atlas, load } = useAtlas();
  const role = useSelector((s) => s.session.role);
  const [message, say] = useState("");
  const upload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const r = await api("/api/atlases", { source: await file.text() });
      d(actions.atlas.listed(await api("/api/atlases")));
      d(actions.atlas.chosen(r.revision));
      say(`Accepted ${r.atlas.title}. Revision ${r.revision.slice(0, 12)}.`);
    } catch (x) {
      say(`Not accepted: ${x.message}`);
    }
    e.target.value = "";
  };
  return (
    <>
      <h1>Atlas</h1>
      <AtlasChoice />
      <Status of={load} />
      {atlas && (
        <>
          <p>
            {atlas.weights.length} beats worth {atlas.weights.join(", ")}. The
            sender’s choice on beat {atlas.sendAfter} is the message. Revision{" "}
            <code className="wrap">{revision}</code>
          </p>
          <div
            className="scroll"
            tabIndex={0}
            role="region"
            aria-label="Worlds"
          >
            <table>
              <thead>
                <tr>
                  {[
                    "World",
                    "Place",
                    "Iris sees",
                    "Echo hears",
                    "Line",
                    "Tiles by beat (00 01 10 11)",
                  ].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {atlas.worlds.map((w) => (
                  <tr key={w.id}>
                    <th scope="row">{w.id}</th>
                    <td>{w.place}</td>
                    <td className="iris-ink">{w.iris}</td>
                    <td className="echo-ink">{w.echo}</td>
                    <td>{w.link}</td>
                    <td>
                      <code>{w.tiles.join("  ")}</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <h2>Legend</h2>
      <dl className="legend">
        <dt>Shade, light</dt>
        <dd>0 and 1 in the iris string, one symbol per beat.</dd>
        <dt>Quiet, sound</dt>
        <dd>0 and 1 in the echo string.</dd>
        <dt>Hold, release</dt>
        <dd>Choices 0 and 1. Iris i and Echo e read tile entry 2i + e.</dd>
        <dt>Preserved, missed, fractured</dt>
        <dd>
          + earns the beat’s weight, - earns nothing, X fractures. Two misses in
          a row also fracture.
        </dd>
        <dt>Underwater</dt>
        <dd>A lost link. The receiver sees ? and the sender is not told.</dd>
      </dl>
      {role === "keeper" && (
        <>
          <h2>Add an atlas</h2>
          <Field label="Atlas file (JSON)">
            <input
              type="file"
              accept=".json,application/json"
              onChange={upload}
            />
          </Field>
          <p role="status">{message}</p>
        </>
      )}
    </>
  );
}
