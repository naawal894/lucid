import React from "react";
import { useSelector } from "react-redux";
import { api } from "../api";
import { Download, modeName, Status, useLoad } from "../parts";
import { ModePicker } from "./lab";

const decimal = (s) => {
  if (!s) return "";
  const [n, d = 1] = s.split("/").map(Number);
  return d === 1 ? "" : ` (about ${(n / d).toFixed(3)})`;
};
export default function CertificatesPage() {
  const revision = useSelector((s) => s.atlas.revision);
  const { mode, underwater } = useSelector((s) => s.lab);
  const all = useLoad(
    () =>
      revision &&
      api(`/api/atlases/${revision}/compare?underwater=${underwater ? 1 : 0}`),
    [revision, underwater],
  );
  const hats = useLoad(
    () => revision && api(`/api/atlases/${revision}/independent?mode=${mode}`),
    [revision, mode],
  );
  const c = all.data?.modes.find((m) => m.mode === mode)?.certificate;
  return (
    <>
      <h1>Certificates</h1>
      <ModePicker />
      <Status of={all} />
      {all.data && (
        <>
          <p>
            {all.data.recommended ? (
              <>
                Recommended: <strong>{modeName[all.data.recommended]}</strong>
                .{" "}
              </>
            ) : (
              "No mode has a safe policy. "
            )}
            {all.data.keeper.blocked.length
              ? `World ${all.data.keeper.blocked.join(", ")} has no intact path even for the keeper.`
              : `A keeper who knew the world could guarantee ${all.data.keeper.floor}.`}
          </p>
          <div
            className="scroll"
            tabIndex={0}
            role="region"
            aria-label="Guarantees by mode"
          >
            <table>
              <thead>
                <tr>
                  <th>Line</th>
                  <th>Safe vectors</th>
                  <th>Best single policy</th>
                  <th>Best shared lottery</th>
                  <th>Gain over silence</th>
                </tr>
              </thead>
              <tbody>
                {all.data.modes.map((m) => (
                  <tr key={m.mode} data-testid={`mode-${m.mode}`}>
                    <th scope="row">{modeName[m.mode]}</th>
                    <td>{m.safeVectors}</td>
                    <td>{m.pureFloor ?? "No safe policy"}</td>
                    <td>{m.value ? m.value + decimal(m.value) : "None"}</td>
                    <td>{m.gainOverSilence ?? "Not comparable"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {c && (
        <>
          <h2>Why {c.value} is exact</h2>
          <p>
            The lottery below gives every world at least {c.value} on average.
            If instead the world were drawn with the weights in the last column,
            no safe policy could average more than {c.upperBound}. The two
            bounds meet, so nothing better exists.
          </p>
          <div
            className="scroll"
            tabIndex={0}
            role="region"
            aria-label="Lottery certificate"
          >
            <table>
              <thead>
                <tr>
                  <th>World</th>
                  {c.entries.map((e, i) => (
                    <th key={i}>
                      Entry {i + 1}: {e.tickets} of {c.totalTickets}
                    </th>
                  ))}
                  <th>Expected</th>
                  <th>World weight</th>
                </tr>
              </thead>
              <tbody>
                {c.cases.map((w, j) => (
                  <tr key={w.id}>
                    <th scope="row">{w.id}</th>
                    {c.entries.map((e, i) => (
                      <td key={i}>{e.scores[j]}</td>
                    ))}
                    <td>
                      {c.expected[w.id]}
                      {c.tight.includes(w.id) ? ", at the floor" : ""}
                    </td>
                    <td>{c.worldDistribution[w.id]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Download
            name={`certificate-${mode}${underwater ? "-underwater" : ""}`}
            data={c}
          >
            Download certificate
          </Download>
          <p>
            Check it outside this service:{" "}
            <code className="wrap">
              node checker/verify-certificate.cjs atlas.json certificate.json
            </code>
          </p>
        </>
      )}
      {Array.isArray(hats.data) && (
        <>
          <h2>If each guide drew separately</h2>
          <ul className="list">
            {hats.data.map((h) => (
              <li key={h.case}>
                {h.case}: a shared draw averages {h.shared}. Separate draws
                average {h.eligiblePoints} and fail with probability{" "}
                {h.failureProbability}
                {h.example ? ` (${h.example})` : ""}.
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
