// Lab (research only, never run by the entry): runs src/relay.ts through the kit's own engine port
// (baselines/pilot/momentum/tools/sim.ts) on windows shaped like the six-hour final.
//
//   real   the dev day's four contiguous 6-hour slices (s1..s4) and three slices offset by 3 hours
//          (o1..o3). A slice keeps only the coins created inside it, as a live window does.
//   boot   synthetic 6-hour windows from one contiguous half of the day (h1: coins born in the first
//          12 hours, h2: the last 12): half of that half's coins, without replacement, each launched
//          at a seeded random slot of the window with its own event stream intact.
//
// Settings are judged on the worst window, the p10 and the max drawdown, never on the mean alone.
//
//   node tools/lab.ts <kit dir> ['<params json>'] [--boot=30] [--part=h1|h2|both] [--final=<final kit dir>] [--trips=<window>]

import { BASE_PARAMS, createRelay, type RelayParams } from '../src/relay.ts';

const SLUG = 'u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c';
const SIX_HOURS = 54_000; // slots (0.4 s each)

export interface Window {
  name: string;
  ds: any;
}

function slice(ds: any, name: string, lo: number, hi: number): Window {
  const born = new Set<string>();
  const batches: any[] = [];
  for (const b of ds.batches) {
    if (b.slot < lo || b.slot >= hi) continue;
    const events = b.events.filter((e: any) => {
      if (e.event === 'CreateEvent') born.add(e.mint);
      return born.has(e.mint);
    });
    if (events.length > 0) batches.push({ slot: b.slot, events });
  }
  return { name, ds: { ...ds, batches, events: batches.flatMap((b: any) => b.events), endSlot: hi - 1 } };
}

export function realWindows(ds: any): Window[] {
  const first = ds.batches[0].slot as number;
  const span = Math.ceil((ds.endSlot - first + 1) / 4);
  const out: Window[] = [];
  for (let i = 0; i < 4; i++) out.push(slice(ds, `s${i + 1}`, first + i * span, Math.min(first + (i + 1) * span, ds.endSlot + 1)));
  for (let i = 0; i < 3; i++) out.push(slice(ds, `o${i + 1}`, first + i * span + span / 2, first + (i + 1) * span + span / 2));
  return out;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function bootWindows(ds: any, n: number, part: 'h1' | 'h2', seed: number): Window[] {
  const first = ds.batches[0].slot as number;
  const mid = first + Math.floor((ds.endSlot - first + 1) / 2);
  const streams = new Map<string, any[]>();
  const bornAt = new Map<string, number>();
  for (const e of ds.events) {
    if (e.event === 'CreateEvent') {
      const inPart = part === 'h1' ? e.slot < mid : e.slot >= mid;
      if (!inPart) continue;
      bornAt.set(e.mint, e.slot);
      streams.set(e.mint, []);
    }
    streams.get(e.mint)?.push(e);
  }
  const mints = [...streams.keys()];
  const rand = mulberry32(seed * 7919 + (part === 'h1' ? 1 : 2));
  const out: Window[] = [];
  for (let w = 0; w < n; w++) {
    const pool = [...mints];
    const take = Math.floor(pool.length / 2);
    const events: any[] = [];
    for (let k = 0; k < take; k++) {
      const i = Math.floor(rand() * pool.length);
      const mint = pool[i]!;
      pool[i] = pool[pool.length - 1]!;
      pool.pop();
      const launch = first + Math.floor(rand() * SIX_HOURS);
      const shift = launch - bornAt.get(mint)!;
      for (const e of streams.get(mint)!) {
        const slot = e.slot + shift;
        if (slot >= first + SIX_HOURS) break;
        events.push({ ...e, slot, block_time: e.block_time === null ? null : e.block_time + Math.round(shift * 0.4) });
      }
    }
    events.sort((a, b) => a.slot - b.slot || a.chain_seq - b.chain_seq);
    const batches: any[] = [];
    for (const e of events) {
      const tail = batches[batches.length - 1];
      if (tail !== undefined && tail.slot === e.slot) tail.events.push(e);
      else batches.push({ slot: e.slot, events: [e] });
    }
    out.push({ name: `${part}b${w + 1}`, ds: { ...ds, events, batches, endSlot: first + SIX_HOURS - 1 } });
  }
  return out;
}

export interface Row {
  name: string;
  net: number;
  exTop3: number;
  coins: number;
  dd: number;
  stats: ReturnType<typeof createRelay>['stats'];
  trips: any[];
}

/**
 * finalKit: a published final kit (GET /c/<slug>/kit?phase=final) whose dataset is one real six-hour
 * window none of the tuning saw; it runs whole, as the window `final`, through this kit's engine port.
 */
export async function loadLab(kit: string, boot: number, part: string, finalKit?: string) {
  const sim = await import(`${kit}/baselines/pilot/momentum/tools/sim.ts`);
  const ds = sim.loadDataset(kit);
  const hello = sim.makeHello(sim.phaseSeed(SLUG, 'dev', ds.sha256));
  const wins = [...realWindows(ds)];
  if (finalKit !== undefined) wins.push({ name: 'final', ds: sim.loadDataset(finalKit) });
  if (boot > 0) {
    if (part === 'h1' || part === 'both') wins.push(...bootWindows(ds, boot, 'h1', 1));
    if (part === 'h2' || part === 'both') wins.push(...bootWindows(ds, boot, 'h2', 1));
  }
  return { sim, ds, hello, wins };
}

export function run(lab: Awaited<ReturnType<typeof loadLab>>, params: RelayParams, only?: (w: Window) => boolean): Row[] {
  return lab.wins.filter((w) => only?.(w) ?? true).map((w) => {
    const relay = createRelay(params);
    const r = lab.sim.simulate(w.ds, lab.hello, relay);
    const per = [...r.perMint.values()].map((v: bigint) => Number(v) / 1e9).sort((a, b) => b - a);
    const net = Number(r.netPnl) / 1e9;
    const coins = new Set(r.trips.map((t: any) => t.mint)).size;
    return { name: w.name, net, exTop3: net - per.slice(0, 3).reduce((a, b) => a + Math.max(0, b), 0), coins, dd: r.maxDrawdown, stats: relay.stats, trips: r.trips };
  });
}

const q = (xs: number[], f: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * f))]!;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);

/** One line per group: real windows, then each bootstrap half. */
export function summarize(rows: Row[]) {
  const real = rows.filter((r) => /^[so]\d$/.test(r.name));
  const groups: [string, Row[]][] = [['real', real], ['final', rows.filter((r) => r.name === 'final')], ['h1', rows.filter((r) => r.name.startsWith('h1b'))], ['h2', rows.filter((r) => r.name.startsWith('h2b'))]];
  const out: Record<string, { mean: number; worst: number; p10: number; pos: string; dd: number; minCoins: number }> = {};
  for (const [g, rs] of groups) {
    if (rs.length === 0) continue;
    const nets = rs.map((r) => r.net);
    out[g] = { mean: mean(nets), worst: Math.min(...nets), p10: q(nets, 0.1), pos: `${nets.filter((x) => x > 0).length}/${nets.length}`, dd: Math.max(...rs.map((r) => r.dd)), minCoins: Math.min(...rs.map((r) => r.coins)) };
  }
  return out;
}

export function fmtSummary(s: ReturnType<typeof summarize>): string {
  return Object.entries(s)
    .map(([g, v]) => `${g}: mean ${v.mean.toFixed(2)} worst ${v.worst.toFixed(2)} p10 ${v.p10.toFixed(2)} pos ${v.pos} dd ${v.dd.toFixed(2)} minCoins ${v.minCoins}`)
    .join(' | ');
}

if (import.meta.main) {
  const kit = process.argv[2];
  if (kit === undefined) {
    console.error("usage: node tools/lab.ts <kit dir> ['<params json>'] [--boot=30] [--part=h1|h2|both] [--final=<final kit dir>] [--trips=<window>]");
    process.exit(2);
  }
  const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1];
  const overrides: Partial<RelayParams> = process.argv[3]?.startsWith('{') ? JSON.parse(process.argv[3]) : {};
  const { PARAMS } = await import('../params.ts');
  const lab = await loadLab(kit, Number(arg('boot') ?? 0), arg('part') ?? 'both', arg('final'));
  const rows = run(lab, { ...PARAMS, ...overrides });
  const tripsFor = arg('trips');
  for (const r of rows) {
    if (!/^[so]\d$|^final$/.test(r.name) && !process.argv.includes('--all')) continue;
    console.log(
      `${r.name.padEnd(6)} net ${r.net.toFixed(3).padStart(8)}  ex-top3 ${r.exTop3.toFixed(3).padStart(8)}  coins ${String(r.coins).padStart(3)}  dd ${r.dd.toFixed(3)}  rungs ${r.stats.rungs.join('/')} adds ${r.stats.adds} probes ${r.stats.probes} harvests ${r.stats.harvests} exits ${JSON.stringify(r.stats.exits)}`,
    );
    if (tripsFor === r.name) for (const t of r.trips) console.log('   ', t.mint.slice(0, 8), t.open, t.close - t.open, (Number(t.pnl) / 1e9).toFixed(4));
  }
  console.log(fmtSummary(summarize(rows)));
}
