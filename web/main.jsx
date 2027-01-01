import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Provider, useDispatch, useSelector } from "react-redux";
import {
  BrowserRouter,
  Navigate,
  NavLink,
  Route,
  Routes,
} from "react-router-dom";
import { api, renew, signIn, signOut } from "./api";
import { Field, Pick } from "./parts";
import { actions, store } from "./store";
import ArchivePage from "./pages/archive";
import AtlasPage from "./pages/atlas";
import CertificatesPage from "./pages/certificates";
import LabPage from "./pages/lab";
import TheatrePage from "./pages/theatre";
import "./style.css";

function SignIn({ expired }) {
  const known = useSelector((s) => s.session.role);
  const [role, R] = useState(known ?? "keeper");
  const [password, P] = useState("");
  const [error, E] = useState("");
  return (
    <form
      className="stack signin"
      onSubmit={(e) => {
        e.preventDefault();
        signIn(role, password).catch((x) => E(x.message));
      }}
    >
      <h1>Lucid</h1>
      <p>
        {expired
          ? `Your session ended. Sign in again as ${known}; drafts on this device are kept and will be checked before sending.`
          : "Two guides, one memory. Choose your seat."}
      </p>
      {!expired && (
        <Pick
          label="Seat"
          value={role}
          onChange={R}
          options={[
            ["keeper", "Keeper"],
            ["iris", "Iris, who sees light"],
            ["echo", "Echo, who hears sound"],
          ]}
        />
      )}
      <Field label="Passphrase">
        <input
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => P(e.target.value)}
          required
          minLength={8}
        />
      </Field>
      <button className="main">Sign in</button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
function App() {
  const d = useDispatch();
  const { role, status } = useSelector((s) => s.session);
  useEffect(() => void renew(), []);
  useEffect(() => {
    if (status === "in")
      api("/api/atlases").then(
        (a) => d(actions.atlas.listed(a)),
        () => {},
      );
  }, [status]);
  if (status === "starting")
    return (
      <main>
        <p role="status">Loading…</p>
      </main>
    );
  if (status !== "in")
    return (
      <main>
        <SignIn expired={status === "expired"} />
      </main>
    );
  return (
    <>
      <a className="skip" href="#content">
        Skip to content
      </a>
      <header>
        <nav aria-label="Main">
          {[
            ["theatre", "Theatre"],
            ["atlas", "Atlas"],
            ["lab", "Policy lab"],
            ["certificates", "Certificates"],
            ["archive", "Archive"],
          ].map(([to, t]) => (
            <NavLink key={to} to={`/${to}`}>
              {t}
            </NavLink>
          ))}
        </nav>
        <p className={`who ${role}`}>
          Signed in as {role}{" "}
          <button className="quiet" onClick={signOut}>
            Sign out
          </button>
        </p>
      </header>
      <main id="content" tabIndex={-1}>
        <Routes>
          <Route path="/theatre/:id?" element={<TheatrePage />} />
          <Route path="/atlas" element={<AtlasPage />} />
          <Route path="/lab" element={<LabPage />} />
          <Route path="/certificates" element={<CertificatesPage />} />
          <Route path="/archive/:id?" element={<ArchivePage />} />
          <Route path="*" element={<Navigate to="/theatre" replace />} />
        </Routes>
      </main>
    </>
  );
}
createRoot(document.getElementById("root")).render(
  <Provider store={store}>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </Provider>,
);
