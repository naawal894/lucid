const PHASES = ["Asleep", "Dreaming", "Awake", "Published"];
/** Orders two views of one dive using only facts the viewer may know. */
export function progress(view) {
  if (view.version !== undefined) return view.version;
  return (
    PHASES.indexOf(view.phase) * 100 +
    (view.beat ?? 0) * 2 +
    (view.status === "sealed" ? 1 : 0)
  );
}
/** Keeps the newest view, so late or repeated events cannot move it back. */
export const newest = (current, next) =>
  current && progress(next) < progress(current) ? current : next;
