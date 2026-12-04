// Undervisited Radar: Rank the Next Roblox Breakout
//
// Offline forecaster. Reads one snapshot JSON ({"snapshot_date", "games"})
// from /input/<id>.in (or a path given on the command line) and writes
// {"ranked": [...]} with at most 10 eligible game ids (visits < 25,000) to
// /output/<id>.out. No network, no randomness, deterministic output.
//
// Method, fitted on the kit's 12 public practice snapshots:
//  1. Platform drift from the established games (25,000+ visits) detects
//     the week kind. A clearly negative drift means a week where nothing
//     broke out, so the answer is an empty list (any pick scores zero).
//  2. One-day spikes are removed before any trend is measured: a jump over
//     3x both the previous day and the median of the previous five days is
//     replaced by the running baseline. Real breakouts never jump more
//     than ~2.4x day over day; spikes fade within days.
//  3. Two rankers are combined by within-snapshot percentile rank:
//     (a) a structural projector: the log-linear slope of despiked daily
//         visits over the full 14 days (the strongest single predictor of
//         realised 30-day growth), damped, projected as a 30-day geometric
//         sum from the recent daily level, giving a projected coverage of
//         the 100,000-visit bar; favourites share and session length nudge
//         the slope, and new launches get an assumed slope from quality.
//     (b) a logistic model on [slope, log level, log need, favourites
//         ratio, session length, monotonicity, log age, log history
//         length, is-new flag, spiked flag], fitted on the practice data.
//     Combined rank = 0.7 * structural percentile + 0.3 * logistic
//     percentile. The list length adapts to the drift: at most 3 picks in
//     a slow week, 6 in a middling one, 10 in a viral one, and only games
//     with projected coverage >= 0.9 are picked at all.

import * as fs from "node:fs";
import * as path from "node:path";

type Game = {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min?: number;
  days_since_release?: number;
  daily_visits: number[];
};

// ---- small numeric helpers -------------------------------------------------

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function logSlope(d: number[], window: number): number | null {
  const pts: [number, number][] = [];
  const tail = d.slice(-window);
  for (let i = 0; i < tail.length; i++) {
    if (tail[i] > 0) pts.push([i, Math.log(tail[i] + 1)]);
  }
  if (pts.length < 3) return null;
  const n = pts.length;
  let mx = 0;
  let my = 0;
  for (const [x, y] of pts) {
    mx += x;
    my += y;
  }
  mx /= n;
  my /= n;
  let den = 0;
  let num = 0;
  for (const [x, y] of pts) {
    den += (x - mx) * (x - mx);
    num += (x - mx) * (y - my);
  }
  if (den === 0) return 0;
  return num / den;
}

// Replace one-day spike jumps (>3x previous despiked day AND >3x the
// median of the previous five despiked nonzero days) with the running
// baseline. Returns the despiked series.
function despike(d: number[]): number[] {
  const out: number[] = [];
  for (const x of d) {
    if (out.length > 0) {
      const prev = out.slice(-5).filter((v) => v > 0);
      const base = median(prev);
      const pd = out[out.length - 1];
      if (base > 0 && pd > 0 && x > 3 * pd && x > 3 * base) {
        out.push(base);
        continue;
      }
    }
    out.push(x);
  }
  return out;
}

// Log-slope of the established games' total daily visits: the platform
// drift that reveals the week kind.
function platformDrift(games: Game[]): number {
  const est = games.filter((g) => g.visits >= 25000);
  if (est.length === 0) return 0;
  const n = est[0].daily_visits.length;
  const totals: number[] = [];
  for (let i = 0; i < n; i++) {
    let t = 0;
    for (const g of est) t += g.daily_visits[i] ?? 0;
    totals.push(t);
  }
  const s = logSlope(totals, totals.length);
  return s === null ? 0 : s;
}

// ---- per-game scoring ------------------------------------------------------

// Logistic weights fitted on the 12 practice snapshots (69 breakouts).
// Features: [slope14, log(base), log(need), favr, sess/10, inc,
//            log(days), log(k), is_new, spiked]
const LOG_W = [
  0.347558, 0.204849, -0.201862, 0.116268, 0.082712, 0.152181, -0.06953,
  -0.027672, 0.005713, -0.061966,
];
const LOG_B0 = -3.750742;
const LOG_MU = [
  0.009029, 4.558446, 3.48733, 0.052476, 1.389669, 0.446983, 3.572307,
  2.353119, 0.095443, 0.103611,
];
const LOG_SD = [
  0.070546, 1.513637, 1.540897, 0.029843, 0.774708, 0.218985, 1.581564,
  0.621904, 0.293826, 0.304756,
];

function logisticProb(f: number[]): number {
  let z = LOG_B0;
  for (let j = 0; j < f.length; j++) {
    z += LOG_W[j] * ((f[j] - LOG_MU[j]) / LOG_SD[j]);
  }
  if (z > 30) return 1;
  if (z < -30) return 0;
  return 1 / (1 + Math.exp(-z));
}

type Scored = {
  id: string;
  cov: number;
  prob: number;
};

function forecast(games: Game[]): string[] {
  const drift = platformDrift(games);
  if (drift < -0.008) return []; // a week where nothing broke out

  const scored: Scored[] = [];
  for (const g of games) {
    if (g.visits >= 25000) continue;
    const raw = g.daily_visits ?? [];
    const d = despike(raw);
    const nz = d.filter((x) => x > 0);
    const k = nz.length;
    if (k === 0) continue;
    let base = median(d.slice(-3));
    if (base <= 0) base = median(nz.slice(-3));
    if (base <= 0) continue;

    const favr = g.favorites / Math.max(g.visits, 1);
    const sess = g.avg_session_min ?? 10;
    const days = g.days_since_release ?? 30;
    const spiked = d.some((v, i) => v !== raw[i]) ? 1 : 0;

    // Structural projection.
    let beff: number;
    let slope14: number;
    if (k >= 4) {
      const b6 = logSlope(d, 6) ?? 0;
      const b14 = logSlope(d, 14) ?? 0;
      slope14 = b14;
      const b =
        (b6 + b14) / 2 +
        1.0 * Math.max(0, favr - 0.04) +
        (0.5 * Math.max(0, sess - 12)) / 100;
      beff = Math.max(-0.6, Math.min(b, 0.2));
    } else {
      slope14 = 0.06;
      beff = Math.max(
        -0.6,
        Math.min(
          0.06 +
            1.0 * Math.max(0, favr - 0.04) +
            (0.5 * Math.max(0, sess - 12)) / 100,
          0.2,
        ),
      );
    }
    let m: number;
    if (beff > 0.003) m = ((1 + beff) ** 30 - 1) / (30 * beff);
    else if (beff < -0.003) m = (1 - (1 + beff) ** 30) / (30 * -beff);
    else m = 1;
    m = Math.min(m, 30);
    const cov = (g.visits + 30 * base * m) / 100000;

    // Logistic features.
    let inc = 0;
    if (nz.length >= 2) {
      const seg = nz.slice(-7);
      let up = 0;
      for (let i = 1; i < seg.length; i++) if (seg[i] > seg[i - 1]) up++;
      inc = up / Math.max(seg.length - 1, 1);
    }
    const need = (100000 - g.visits) / (30 * base);
    const feat = [
      slope14,
      Math.log(base),
      Math.log(Math.max(need, 0.05)),
      favr,
      sess / 10,
      inc,
      Math.log(Math.max(days, 1)),
      Math.log(k),
      k < 4 ? 1 : 0,
      spiked,
    ];
    scored.push({ id: g.id, cov, prob: logisticProb(feat) });
  }

  // Within-snapshot percentile ranks (deterministic tie-break by id).
  const byCov = [...scored].sort(
    (a, b) => b.cov - a.cov || (a.id < b.id ? -1 : 1),
  );
  const byProb = [...scored].sort(
    (a, b) => b.prob - a.prob || (a.id < b.id ? -1 : 1),
  );
  const pct = new Map<string, number>();
  const n = Math.max(scored.length - 1, 1);
  byCov.forEach((s, i) =>
    pct.set(s.id, (pct.get(s.id) ?? 0) + (0.7 * (scored.length - 1 - i)) / n),
  );
  byProb.forEach((s, i) =>
    pct.set(s.id, (pct.get(s.id) ?? 0) + (0.3 * (scored.length - 1 - i)) / n),
  );

  const cap = drift < 0.008 ? 3 : drift < 0.018 ? 6 : 10;
  return [...scored]
    .filter((s) => s.cov >= 0.9)
    .sort(
      (a, b) =>
        (pct.get(b.id) ?? 0) - (pct.get(a.id) ?? 0) ||
        b.cov - a.cov ||
        (a.id < b.id ? -1 : 1),
    )
    .slice(0, cap)
    .map((s) => s.id);
}

// ---- file plumbing ---------------------------------------------------------

function resolvePaths(): { input: string; output: string } {
  const a2 = process.argv[2];
  const a3 = process.argv[3];
  if (a2 && a3) return { input: a2, output: a3 };
  // One argument: it may be the input file itself, or a directory to scan.
  if (a2 && fs.existsSync(a2)) {
    if (fs.statSync(a2).isFile()) {
      const id = path.basename(a2).replace(/\.in$/, "");
      return { input: a2, output: path.join(a3 ?? "/output", `${id}.out`) };
    }
    const files = fs
      .readdirSync(a2)
      .filter((f) => f.endsWith(".in"))
      .sort();
    if (files.length > 0) {
      const id = files[0].replace(/\.in$/, "");
      return {
        input: path.join(a2, files[0]),
        output: path.join(a3 ?? "/output", `${id}.out`),
      };
    }
  }
  const inDir = "/input";
  const files = fs
    .readdirSync(inDir)
    .filter((f) => f.endsWith(".in"))
    .sort();
  if (files.length === 0) {
    throw new Error(`no .in file found in ${inDir}`);
  }
  const input = path.join(inDir, files[0]);
  const id = files[0].replace(/\.in$/, "");
  const outDir = a3 ?? "/output";
  return { input, output: path.join(outDir, `${id}.out`) };
}

function main(): void {
  const { input, output } = resolvePaths();
  const snap = JSON.parse(fs.readFileSync(input, "utf8")) as {
    games: Game[];
  };
  const ranked = forecast(snap.games ?? []);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, JSON.stringify({ ranked }) + "\n", "utf8");
}

main();
