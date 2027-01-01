import { configureStore, createSlice } from "@reduxjs/toolkit";
import { newest } from "./progress";

const session = createSlice({
  name: "session",
  initialState: { role: null, token: null, status: "starting" },
  reducers: {
    signedIn: (s, { payload }) => ({ ...payload, status: "in" }),
    signedOut: () => ({ role: null, token: null, status: "out" }),
    expired: (s) => ({ ...s, token: null, status: "expired" }),
  },
});
const atlas = createSlice({
  name: "atlas",
  initialState: { items: [], revision: null, current: null },
  reducers: {
    listed: (s, { payload }) => {
      s.items = payload.items;
      s.revision ??= payload.default;
    },
    chosen: (s, { payload }) => {
      s.revision = payload;
      s.current = null;
    },
    loaded: (s, { payload }) => {
      s.current = payload;
    },
  },
});
/** Live view of one dive. It only ever holds what the server projected. */
const theatre = createSlice({
  name: "theatre",
  initialState: { dive: null, view: null, link: "idle", drafts: [] },
  reducers: {
    entered: (s, { payload }) => ({
      dive: payload,
      view: null,
      link: "connecting",
      drafts: [],
    }),
    projected: (s, { payload }) => {
      if (payload.view.dive !== s.dive) return;
      s.view = newest(s.view, payload.view);
      s.link = payload.link ?? "live";
    },
    link: (s, { payload }) => {
      s.link = payload;
    },
    drafts: (s, { payload }) => {
      s.drafts = payload;
    },
  },
});
const lab = createSlice({
  name: "lab",
  initialState: {
    mode: "silent",
    underwater: false,
    left: 0,
    right: 1,
    selected: null,
  },
  reducers: {
    set: (s, { payload }) => ({ ...s, ...payload }),
  },
});
const replay = createSlice({
  name: "replay",
  initialState: { frame: 1, playing: false, sequence: 0 },
  reducers: {
    set: (s, { payload }) => ({ ...s, ...payload }),
    tick: (s, { payload: last }) => {
      if (s.frame >= last) s.playing = false;
      else s.frame++;
    },
  },
});
export const actions = {
  session: session.actions,
  atlas: atlas.actions,
  theatre: theatre.actions,
  lab: lab.actions,
  replay: replay.actions,
};
export const store = configureStore({
  reducer: {
    session: session.reducer,
    atlas: atlas.reducer,
    theatre: theatre.reducer,
    lab: lab.reducer,
    replay: replay.reducer,
  },
});
