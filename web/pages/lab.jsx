import React from "react";
import { useDispatch, useSelector } from "react-redux";
import { api } from "../api";
import { actions } from "../store";
import {
  Download,
  modeName,
  MODES,
  Pick,
  Status,
  Trace,
  useLoad,
} from "../parts";
import { AtlasChoice, useAtlas } from "./atlas";

export function ModePicker() {
  const d = useDispatch();
  const { mode, underwater } = useSelector((s) => s.lab);
  const set = (x) =>
    d(actions.lab.set({ ...x, left: 0, right: 1, selected: null }));
  return (
    <div className="row">
      <AtlasChoice />
      <Pick
        label="Line"
        value={mode}
        onChange={(mode) => set({ mode })}
        options={MODES.map((m) => [m, modeName[m]])}
      />
      <label className="tick">
        <input
          type="checkbox"
          checked={underwater}
          onChange={(e) => set({ underwater: e.target.checked })}
        />
        Council may mark one more clear world as lost
      </label>
    </div>
  );
}
export default function LabPage() {
  const d = useDispatch();
  const { atlas, revision } = useAtlas();
  const { mode, underwater, left, right, selected } = useSelector((s) => s.lab);
  const found = useLoad(
    () =>
      revision &&
      api(
        `/api/atlases/${revision}/search?mode=${mode}&underwater=${underwater ? 1 : 0}`,
      ),
    [revision, mode, underwater],
  );
  const c = found.data?.catalogue;
  const set = (x) => d(actions.lab.set(x));
  return (
    <>
      <h1>Policy laboratory</h1>
      <ModePicker />
      <Status of={found} />
      {c && c.status !== "ok" && (
        <>
          <p role="alert">
            No safe policy. Every table fractures at least one world, so no
            lottery exists. This is different from a safe policy that earns
            zero.
          </p>
          <Download
            name={`refutation-${mode}`}
            data={{ mode, underwater, refutation: found.data.refutation }}
          >
            Download the exclusion tree
          </Download>
        </>
      )}
      {c?.best && (
        <>
          <p>
            {c.count} distinct safe score vectors. The best single policy
            guarantees <strong>{c.best.floor}</strong> (sum {c.best.sum}), with
            the floor in {c.best.worldsAtFloor.join(", ")}. Found in{" "}
            {found.data.milliseconds} ms after {c.counts.visited} steps.
          </p>
          <h2>Policies against worlds</h2>
          <p>Select a score to see the run behind it.</p>
          <div
            className="scroll tall"
            tabIndex={0}
            role="region"
            aria-label="Policy matrix"
          >
            <table>
              <thead>
                <tr>
                  <th>Policy</th>
                  <th>Floor</th>
                  {c.cases.map((w) => (
                    <th key={w}>{w}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {c.policies.slice(0, 60).map((p, i) => (
                  <tr key={i}>
                    <th scope="row">{i + 1}</th>
                    <td>{p.floor}</td>
                    {p.scores.map((n, j) => (
                      <td key={j}>
                        <button
                          className="score"
                          aria-pressed={
                            selected?.[0] === i && selected?.[1] === j
                          }
                          aria-label={`Policy ${i + 1}, world ${c.cases[j]}, score ${n}`}
                          onClick={() => set({ selected: [i, j] })}
                        >
                          {n}
                        </button>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {c.count > 60 && (
            <p>
              Showing the 60 highest floors. The command line lists them all.
            </p>
          )}
          {selected && c.policies[selected[0]] && (
            <Run
              revision={revision}
              mode={mode}
              policy={c.policies[selected[0]]}
              name={selected[0] + 1}
              world={c.cases[selected[1]]}
            />
          )}
          <h2>Compare two policies</h2>
          <div className="two">
            {[
              ["left", left],
              ["right", right],
            ].map(([side, n]) => {
              const p = c.policies[Math.min(n, c.policies.length - 1)];
              return (
                <div
                  key={side}
                  className="panel"
                  data-testid={`policy-${side}`}
                >
                  <Pick
                    label="Policy"
                    value={n}
                    onChange={(v) => set({ [side]: Number(v) })}
                    options={c.policies
                      .slice(0, 60)
                      .map((q, i) => [
                        i,
                        `${i + 1}: floor ${q.floor}, sum ${q.sum}`,
                      ])}
                  />
                  <p>
                    {c.cases.map((w, j) => `${w} ${p.scores[j]}`).join(", ")}
                  </p>
                  <pre tabIndex={0}>
                    {Object.keys(p.table)
                      .sort()
                      .map((k) => `${k}=${p.table[k]}`)
                      .join("\n")}
                  </pre>
                </div>
              );
            })}
          </div>
          <Map revision={revision} mode={mode} worlds={atlas?.worlds ?? []} />
        </>
      )}
    </>
  );
}
function Run({ revision, mode, policy, name, world }) {
  const r = useLoad(
    () =>
      api(`/api/atlases/${revision}/check`, {
        channel: mode,
        policy: policy.table,
      }),
    [revision, mode, policy, world],
  );
  const run = r.data?.runs.find((x) => x.case === world.split("~")[0]);
  return (
    <section aria-live="polite" data-testid="run">
      <h3>
        Policy {name} in world {world}
      </h3>
      <Status of={r} />
      {world.includes("~") ? (
        <p>
          This coordinate is the same world with its line lost. Use the command
          line to replay it.
        </p>
      ) : (
        run && <Trace result={run} trace={run.trace} histories={run.keys} />
      )}
    </section>
  );
}
function Map({ revision, mode, worlds }) {
  const map = useLoad(
    () => api(`/api/atlases/${revision}/map?mode=${mode}`),
    [revision, mode],
  );
  const [pair, setPair] = React.useState(["", ""]);
  const a = pair[0] || worlds[0]?.id;
  const b = pair[1] || worlds[1]?.id;
  const apart = useLoad(
    () =>
      a &&
      b &&
      api(`/api/atlases/${revision}/distinguish?mode=${mode}&a=${a}&b=${b}`),
    [revision, mode, a, b],
  );
  const options = worlds.map((w) => [w.id, `${w.id}, ${w.place}`]);
  const say = (x) => (x ? `beat ${x.beat}` : "never");
  return (
    <>
      <h2>Information map for policy 1</h2>
      <p>
        Each line is a world joining one Iris history to one Echo history. A
        guide chooses once per history, because every world meeting there looks
        the same from that seat.
      </p>
      <div className="row">
        <Pick
          label="First world"
          value={a ?? ""}
          onChange={(v) => setPair([v, b])}
          options={options}
        />
        <Pick
          label="Second world"
          value={b ?? ""}
          onChange={(v) => setPair([a, v])}
          options={options}
        />
      </div>
      {apart.data && (
        <p data-testid="apart">
          First beat at which each guide can tell them apart. Iris:{" "}
          {say(apart.data.iris)}. Echo: {say(apart.data.echo)}.
        </p>
      )}
      <Status of={map} />
      <div className="maps">
        {Array.isArray(map.data) &&
          map.data.map((m) => <Beat key={m.beat} m={m} marked={[a, b]} />)}
      </div>
    </>
  );
}
function Beat({ m, marked }) {
  const left = [...new Set(m.edges.map((e) => e.iris))].sort();
  const right = [...new Set(m.edges.map((e) => e.echo))].sort();
  const y = (list, k) => 24 + list.indexOf(k) * 44;
  const h = 24 + Math.max(left.length, right.length) * 44;
  const seen = {};
  return (
    <figure>
      <figcaption>
        Beat {m.beat}. {m.locallyAdmissible} assignments survive this beat.{" "}
        {m.admissibleButDoomed
          ? "At least one of them cannot survive the rest."
          : "All of them can be completed."}
      </figcaption>
      <svg
        viewBox={`0 0 460 ${h}`}
        role="img"
        aria-label={`Information map for beat ${m.beat}; the table below has the same content`}
      >
        {m.edges.map((e) => {
          const k = e.iris + e.echo;
          const n = (seen[k] = (seen[k] ?? 0) + 1);
          const [y1, y2] = [y(left, e.iris), y(right, e.echo)];
          const bend = (n - 1) * 26;
          const on = marked.includes(e.world);
          return (
            <g key={e.world} className={on ? "edge on" : "edge"}>
              <path d={`M130 ${y1} Q230 ${(y1 + y2) / 2 + bend} 330 ${y2}`} />
              <text
                x={150 + n * 22}
                y={y1 + (y2 - y1) * (0.1 + n * 0.1) + bend / 3 - 4}
              >
                {e.world}
              </text>
            </g>
          );
        })}
        {left.map((k) => (
          <text
            key={k}
            className="iris-ink"
            x="124"
            y={y(left, k) + 4}
            textAnchor="end"
          >
            {k}
          </text>
        ))}
        {right.map((k) => (
          <text key={k} className="echo-ink" x="336" y={y(right, k) + 4}>
            {k}
          </text>
        ))}
      </svg>
      <details>
        <summary>Worlds and allowed pairs</summary>
        <ul className="list">
          {m.edges.map((e) => (
            <li key={e.world}>
              {e.world}: <code>{e.iris}</code> with <code>{e.echo}</code>.
              Intact for {e.allowed.join(", ") || "no pair"}
            </li>
          ))}
        </ul>
      </details>
    </figure>
  );
}
