import React, { useEffect, useState } from "react";
export const words = {
  iris: ["shade", "light"],
  echo: ["quiet", "sound"],
  act: ["hold", "release"],
};
export const MODES = ["silent", "iris", "echo"];
export const modeName = {
  silent: "Silent line",
  iris: "Iris sends",
  echo: "Echo sends",
};
export function useLoad(fn, deps) {
  const [s, set] = useState({ loading: true });
  const [n, again] = useState(0);
  useEffect(() => {
    let live = true;
    set((x) => ({ ...x, loading: true, error: null }));
    Promise.resolve()
      .then(fn)
      .then(
        (data) => live && set({ data }),
        (e) => live && set({ error: e.message }),
      );
    return () => (live = false);
  }, [...deps, n]);
  return { ...s, reload: () => again((x) => x + 1) };
}
export const Status = ({ of }) =>
  of.error ? (
    <p role="alert">{of.error}</p>
  ) : of.loading && !of.data ? (
    <p role="status">Loading…</p>
  ) : null;
export const Field = ({ label, children }) => (
  <label className="field">
    <span>{label}</span>
    {children}
  </label>
);
export const Pick = ({ label, value, onChange, options }) => (
  <Field label={label}>
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map(([v, t]) => (
        <option key={v} value={v}>
          {t}
        </option>
      ))}
    </select>
  </Field>
);
export function Download({ name, data, children }) {
  const save = () => {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = `${name}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <button type="button" className="quiet" onClick={save}>
      {children ?? "Download JSON"}
    </button>
  );
}
export function Cues({ seat, bits }) {
  return (
    <ol className={`cues ${seat}`} aria-label={`${seat} cues`}>
      {[...bits].map((b, i) => (
        <li key={i} data-on={b === "1"}>
          <small>Beat {i + 1}</small>
          {words[seat][b]} <span className="bit">{b}</span>
        </li>
      ))}
    </ol>
  );
}
export const messageText = (v) =>
  ({
    _: "No message has reached this seat.",
    "?": "A message was sent, but the line was underwater. Its content is lost, and the sender has not been told.",
  })[v] ?? `The other guide chose ${v} (${words.act[v]}) on the sending beat.`;
export function Trace({ result, trace, histories, upTo = 99, sources }) {
  return (
    <div className="scroll" tabIndex={0} role="region" aria-label="Score trace">
      <table>
        <thead>
          <tr>
            <th>Beat</th>
            <th>Iris</th>
            <th>Echo</th>
            <th>Tile entry</th>
            <th>Points</th>
            <th>Total</th>
            <th>State</th>
            {sources && <th>Tile source</th>}
            {histories && <th>Local histories</th>}
          </tr>
        </thead>
        <tbody>
          {result.rows.slice(0, upTo).map((r, i) => (
            <tr key={i}>
              <td>{r.beat}</td>
              <td>
                {trace[i].iris} {words.act[trace[i].iris]}
              </td>
              <td>
                {trace[i].echo} {words.act[trace[i].echo]}
              </td>
              <td>
                <code>
                  {r.fullTile ? `${r.fullTile} ` : ""}[{r.position}] = {r.tile}
                </code>
              </td>
              <td>{r.points}</td>
              <td>{r.accumulated}</td>
              <td>{r.fractured ? `Fractured. ${r.reason}` : "Intact"}</td>
              {sources && (
                <td>
                  {r.source.sequence
                    ? `Correction ${r.source.sequence}, [${r.source.from}, ${r.source.to})`
                    : "Original atlas"}
                </td>
              )}
              {histories && (
                <td>
                  <code>
                    {histories[i].iris}
                    <br />
                    {histories[i].echo}
                  </code>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
