/** Observed-remove set. State is two grow-only sets merged by union. */
export type NoteOp =
  | { op: "add"; tag: string; beat: number; text: string; author: string }
  | { op: "remove"; tag: string; seen: string[]; author: string };
export function visibleNotes(ops: NoteOp[]) {
  const removed = new Set<string>();
  const adds = new Map<string, Extract<NoteOp, { op: "add" }>>();
  for (const o of ops)
    if (o.op === "add") adds.set(o.tag, o);
    else o.seen.forEach((t) => removed.add(t));
  const groups = new Map<
    string,
    { beat: number; text: string; tags: string[]; authors: string[] }
  >();
  for (const a of [...adds.values()].sort((x, y) => (x.tag < y.tag ? -1 : 1))) {
    if (removed.has(a.tag)) continue;
    const id = `${a.beat}\u0000${a.text}`;
    const g = groups.get(id) ?? {
      beat: a.beat,
      text: a.text,
      tags: [],
      authors: [],
    };
    g.tags.push(a.tag);
    if (!g.authors.includes(a.author)) g.authors.push(a.author);
    groups.set(id, g);
  }
  return [...groups.values()].sort(
    (x, y) => x.beat - y.beat || (x.text < y.text ? -1 : 1),
  );
}
