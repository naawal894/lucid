import { Atlas, Mode, MODES, sha256 } from "./atlas";
import { Case, casesOf, play, Table } from "./rules";
import { Catalogue, search } from "./search";

export type Fraction = { n: bigint; d: bigint };
const gcd = (a: bigint, b: bigint): bigint => {
  if (a < 0n) a = -a;
  while (b) [a, b] = [b, a % b];
  return a;
};
export const frac = (n: bigint | number, d: bigint | number = 1n): Fraction => {
  n = BigInt(n);
  d = BigInt(d);
  if (d === 0n) throw new Error("Zero denominator");
  if (d < 0n) [n, d] = [-n, -d];
  const g = gcd(n, d) || 1n;
  return { n: n / g, d: d / g };
};
export const show = (f: Fraction) => (f.d === 1n ? `${f.n}` : `${f.n}/${f.d}`);
export const parse = (s: string) => {
  const m = /^(-?\d+)(?:\/(\d+))?$/.exec(s);
  if (!m) throw new Error(`Bad fraction ${s}`);
  return frac(BigInt(m[1]), BigInt(m[2] ?? "1"));
};
export const sub = (a: Fraction, b: Fraction) =>
  frac(a.n * b.d - b.n * a.d, a.d * b.d);
export const less = (a: Fraction, b: Fraction) => a.n * b.d < b.n * a.d;

/**
 * Exact matrix game by integer-preserving simplex with Bland's rule.
 * Rows are safe policies, columns are cases. Scores are shifted by one so the
 * game value is positive; the shift is removed at the end.
 */
export function solveGame(S: number[][]) {
  const m = S.length;
  const n = S[0].length;
  const T = S.map((r) => [...r.map((x) => BigInt(x + 1)), 1n]);
  T.push([...Array<bigint>(n).fill(-1n), 0n]);
  const basis = S.map((_, i) => n + i);
  const free = S[0].map((_, j) => j);
  let D = 1n;
  let pivots = 0;
  for (;;) {
    let s = -1;
    for (let j = 0; j < n; j++)
      if (T[m][j] < 0n && (s < 0 || free[j] < free[s])) s = j;
    if (s < 0) break;
    let r = -1;
    for (let i = 0; i < m; i++) {
      if (T[i][s] <= 0n) continue;
      if (r < 0) {
        r = i;
        continue;
      }
      const c = T[i][n] * T[r][s] - T[r][n] * T[i][s];
      if (c < 0n || (c === 0n && basis[i] < basis[r])) r = i;
    }
    const P = T[r][s];
    for (let i = 0; i <= m; i++) {
      if (i === r) continue;
      const k = T[i][s];
      for (let j = 0; j <= n; j++)
        if (j !== s) T[i][j] = (T[i][j] * P - k * T[r][j]) / D;
      T[i][s] = -k;
    }
    T[r][s] = D;
    D = P;
    [basis[r], free[s]] = [free[s], basis[r]];
    pivots++;
  }
  const total = T[m][n];
  const p = S.map(() => frac(0));
  const q = S[0].map(() => frac(0));
  free.forEach((v, j) => {
    if (v >= n) p[v - n] = frac(T[m][j], total);
  });
  basis.forEach((v, i) => {
    if (v < n) q[v] = frac(T[i][n], total);
  });
  return { p, q, value: sub(frac(D, total), frac(1)), pivots };
}
const dot = (p: Fraction[], x: number[]) =>
  p.reduce(
    (s, f, i) => frac(s.n * f.d + f.n * BigInt(x[i]) * s.d, s.d * f.d),
    frac(0),
  );

export type Certificate = {
  format: "lucid-certificate/1";
  revision: string;
  title: string;
  mode: Mode;
  underwater: boolean;
  weights: number[];
  cases: { id: string; world: string; link: string }[];
  entries: {
    tickets: number;
    probability: string;
    scores: number[];
    table: Table;
  }[];
  totalTickets: number;
  expected: Record<string, string>;
  value: string;
  worldDistribution: Record<string, string>;
  upperBound: string;
  tight: string[];
  coverage: { safeVectors: number; method: string };
};

/** Drops vectors that another safe vector matches or beats everywhere. */
export function frontier(vectors: number[][]) {
  return vectors.filter(
    (v, i) =>
      !vectors.some(
        (u, j) =>
          i !== j &&
          u.every((x, k) => x >= v[k]) &&
          (u.some((x, k) => x > v[k]) || j < i),
      ),
  );
}

export function certify(
  atlas: Atlas,
  revision: string,
  cat: Catalogue,
  underwater = false,
  reverse = false,
): Certificate | null {
  if (!cat.policies.length) return null;
  const cases = casesOf(atlas, underwater);
  const keep = new Set(
    (cat.policies.length <= 4000
      ? frontier(cat.policies.map((p) => p.scores))
      : cat.policies.map((p) => p.scores)
    ).map(String),
  );
  const rows = cat.policies.filter((p) => keep.has(String(p.scores)));
  if (reverse) rows.reverse();
  const S = rows.map((r) => r.scores);
  const { p, q, value } = solveGame(S);
  const used = rows.map((r, i) => ({ r, f: p[i] })).filter((x) => x.f.n > 0n);
  const lcm = used.reduce((l, x) => (l / gcd(l, x.f.d)) * x.f.d, 1n);
  const columns = cases.map((_, c) =>
    dot(
      p,
      S.map((r) => r[c]),
    ),
  );
  const upper = cat.policies
    .map((r) => dot(q, r.scores))
    .reduce((a, b) => (less(a, b) ? b : a));
  const lower = columns.reduce((a, b) => (less(b, a) ? b : a));
  if (show(upper) !== show(value) || show(lower) !== show(value))
    throw new Error("Solver bounds do not coincide");
  return {
    format: "lucid-certificate/1",
    revision,
    title: atlas.title,
    mode: cat.mode,
    underwater,
    weights: atlas.weights,
    cases: cases.map((c) => ({ id: c.id, world: c.world.id, link: c.link })),
    entries: used.map(({ r, f }) => ({
      tickets: Number((f.n * lcm) / f.d),
      probability: show(f),
      scores: r.scores,
      table: r.table,
    })),
    totalTickets: Number(lcm),
    expected: Object.fromEntries(cases.map((c, i) => [c.id, show(columns[i])])),
    value: show(value),
    worldDistribution: Object.fromEntries(
      cases.map((c, i) => [c.id, show(q[i])]),
    ),
    upperBound: show(upper),
    tight: cases
      .filter((_, i) => show(columns[i]) === show(value))
      .map((c) => c.id),
    coverage: {
      safeVectors: cat.count,
      method: "layered exact search; the checker repeats an independent search",
    },
  };
}
export const certificateId = (c: Certificate) => sha256(JSON.stringify(c));

export function analyse(
  atlas: Atlas,
  revision: string,
  mode: Mode,
  underwater = false,
) {
  const started = performance.now();
  const catalogue = search(atlas, mode, casesOf(atlas, underwater));
  const certificate = certify(atlas, revision, catalogue, underwater);
  const second = certify(atlas, revision, catalogue, underwater, true);
  const differs =
    second &&
    JSON.stringify(second.entries) !== JSON.stringify(certificate!.entries);
  return {
    catalogue,
    certificate,
    secondWitness: differs ? second : null,
    milliseconds: Math.round((performance.now() - started) * 100) / 100,
    heapMiB: Math.round(process.memoryUsage().heapUsed / 104857.6) / 10,
  };
}
export function compare(atlas: Atlas, revision: string, underwater = false) {
  const modes = MODES.map((mode) => {
    const a = analyse(atlas, revision, mode, underwater);
    return {
      mode,
      safeVectors: a.catalogue.count,
      pureFloor: a.catalogue.best?.floor ?? null,
      value: a.certificate?.value ?? null,
      certificate: a.certificate,
      counts: a.catalogue.counts,
      milliseconds: a.milliseconds,
      heapMiB: a.heapMiB,
    };
  });
  const base = modes[0].value;
  let pick: (typeof modes)[0] | null = null;
  for (const m of modes)
    if (m.value !== null && (!pick || less(parse(pick.value!), parse(m.value))))
      pick = m;
  return {
    underwater,
    modes: modes.map((m) => ({
      ...m,
      gainOverSilence:
        m.value !== null && base !== null
          ? show(sub(parse(m.value), parse(base)))
          : null,
    })),
    recommended: pick?.mode ?? null,
  };
}

/** What happens if each seat draws its own ticket from the same hat. */
export function independentDraw(atlas: Atlas, cert: Certificate) {
  const cases = casesOf(atlas, cert.underwater);
  const N = BigInt(cert.totalTickets) ** 2n;
  return cases.map((c: Case) => {
    let points = 0n;
    let broken = 0n;
    let example: string | null = null;
    cert.entries.forEach((a, i) =>
      cert.entries.forEach((b, j) => {
        const mixed = Object.fromEntries([
          ...Object.entries(a.table).filter(([k]) => k.startsWith("iris")),
          ...Object.entries(b.table).filter(([k]) => k.startsWith("echo")),
        ]);
        const r = play(atlas, c, mixed, cert.mode);
        const weight = BigInt(a.tickets) * BigInt(b.tickets);
        if (r.need || r.fractured) {
          broken += weight;
          example ??= `iris uses entry ${i + 1}, echo uses entry ${j + 1}: ${r.need ? "history " + r.need + " has no instruction" : r.reason}`;
        } else points += weight * BigInt(r.accumulated);
      }),
    );
    return {
      case: c.id,
      shared: cert.expected[c.id],
      eligiblePoints: show(frac(points, N)),
      failureProbability: show(frac(broken, N)),
      example,
    };
  });
}
export function intervals(cert: Certificate) {
  let from = 0;
  return cert.entries.map((e, entry) => {
    const row = { entry, from, to: from + e.tickets };
    from = row.to;
    return row;
  });
}
/** P(realised score = s) aggregated over every ticket giving s. */
export function scoreDistribution(cert: Certificate, caseId: string) {
  const i = cert.cases.findIndex((c) => c.id === caseId);
  const sums = new Map<number, number>();
  for (const e of cert.entries)
    sums.set(e.scores[i], (sums.get(e.scores[i]) ?? 0) + e.tickets);
  return [...sums]
    .sort((a, b) => a[0] - b[0])
    .map(([score, tickets]) => ({
      score,
      tickets,
      probability: show(frac(tickets, cert.totalTickets)),
    }));
}
