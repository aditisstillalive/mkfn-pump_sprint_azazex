// Signal study (research only, never run by the entry). Replays the kit's dev events coin by coin
// and asks, for each candidate entry signal: if a 1 SOL buy landed 2 slots after the signal and a
// simple exit (take-profit / trailing stop / stop-loss / timer) managed it on the recorded prices,
// what would it have made after curve fees and tx fees? Our own price impact is ignored here (the
// engine port in tools/lab.ts charges it); the point is to rank signal families, per contiguous
// 3-hour block, before any parameter is tuned.
//
//   node tools/study.ts <kit dir> [--late | --shock | --aged] [--data=<kit dir whose dataset to read>]
//
// --data reads another kit's events through this kit's loader: a published final kit's six-hour
// window (8 blocks of 45 minutes) is the out-of-sample check.

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/study.ts <kit dir> [--late | --shock | --aged] [--data=<kit dir>]');
  process.exit(2);
}
const sim = await import(`${kit}/baselines/pilot/momentum/tools/sim.ts`);
const dataKit = process.argv.find((a) => a.startsWith('--data='))?.slice('--data='.length) ?? kit;
const ds = sim.loadDataset(dataKit);

interface Tick {
  slot: number;
  rq: number; // real SOL reserve after the trade
  px: number; // virtual quote / virtual token (lamports per token unit)
  buy: boolean;
  user: string;
  sol: number;
}
interface Coin {
  mint: string;
  created: number;
  ticks: Tick[];
  completeSlot: number | null;
  creator: string;
}

const coins = new Map<string, Coin>();
for (const e of ds.events) {
  if (e.event === 'CreateEvent') {
    coins.set(e.mint, { mint: e.mint, created: e.slot, ticks: [], completeSlot: null, creator: e.creator });
    continue;
  }
  const c = coins.get(e.mint);
  if (c === undefined) continue;
  if (e.event === 'CompleteEvent') {
    c.completeSlot ??= e.slot;
    continue;
  }
  c.ticks.push({
    slot: e.slot,
    rq: Number(e.real_quote_reserves) / 1e9,
    px: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
    buy: e.is_buy,
    user: e.user,
    sol: Number(e.sol_amount) / 1e9,
  });
}
const first = ds.batches[0].slot as number;
const BLOCK = Math.ceil((ds.endSlot - first + 1) / 8);
const blockOf = (slot: number) => Math.min(7, Math.floor((slot - first) / BLOCK));
console.log(`${coins.size} coins, ${ds.events.length} events, slots ${first}..${ds.endSlot}, 8 blocks of ${BLOCK} slots`);

const FEE = 0.0125; // protocol + creator fallback, each way
const TX = 0.000105; // base + priority fee per order, SOL

interface Exit {
  tp: number;
  trail: number;
  stop: number;
  hold: number;
  /** Leave (2 slots later) after one sell takes this share of the reserve before it; 0 = off. */
  shock?: number;
  /** Leave (2 slots later) once the coin's creator sells. */
  creatorOut?: boolean;
  /** Leave once the real reserve reaches this (SOL): the doorstep of completion. */
  rqOut?: number;
}

/** Return in SOL of a 1 SOL buy entering at the first tick at or after `at`, managed by `x`. */
function ride(c: Coin, at: number, x: Exit): number | null {
  let i = c.ticks.findIndex((t) => t.slot >= at);
  if (i < 0) return null;
  if (c.completeSlot !== null && c.completeSlot <= at) return null;
  const entry = c.ticks[i]!.px;
  let peak = entry;
  let leaveAt = Infinity;
  for (; i < c.ticks.length; i++) {
    const t = c.ticks[i]!;
    if (c.completeSlot !== null && t.slot >= c.completeSlot) break;
    const m = t.px / entry;
    if (t.px > peak) peak = t.px;
    if (!t.buy && leaveAt === Infinity) {
      if ((x.shock ?? 0) > 0 && t.sol >= x.shock! * (t.rq + t.sol)) leaveAt = t.slot + 2;
      if (x.creatorOut && t.user === c.creator) leaveAt = t.slot + 2;
    }
    if (t.slot >= leaveAt || m >= x.tp || (x.rqOut !== undefined && t.rq >= x.rqOut) || m <= 1 - x.stop || t.px <= peak * (1 - x.trail) || t.slot - at >= x.hold) {
      return (1 - FEE) * m * (1 - FEE) - 1 - 2 * TX;
    }
  }
  const last = c.ticks[Math.max(0, i - 1)]!.px / entry;
  return (1 - FEE) * last * (1 - FEE) - 1 - 2 * TX;
}

type Signal = (c: Coin) => number | null; // slot the signal fires on, or null

/** Breakout: first trade lifting the reserve to `rq`, with `buyers`+ distinct buyers, at most `maxAge` slots old. */
const breakout = (rq: number, buyers: number, maxAge: number): Signal => (c) => {
  const seen = new Set<string>();
  for (const t of c.ticks) {
    if (t.buy) seen.add(t.user);
    if (t.rq >= rq) return t.slot - c.created <= maxAge && t.slot - c.created >= 3 && seen.size >= buyers ? t.slot : null;
  }
  return null;
};

/** Dip: after the reserve proved `proof` SOL with `buyers`+ buyers, price falls `dip` below its peak, then a buy prints. */
const dip = (proof: number, buyers: number, d: number, maxAge: number): Signal => (c) => {
  const seen = new Set<string>();
  let proven = false;
  let peak = 0;
  let dipped = false;
  for (const t of c.ticks) {
    if (t.buy) seen.add(t.user);
    if (t.slot - c.created > maxAge) return null;
    if (!proven && t.rq >= proof && seen.size >= buyers) proven = true;
    if (t.px > peak) peak = t.px;
    if (!proven) continue;
    if (t.px <= peak * (1 - d)) dipped = true;
    else if (dipped && t.buy) return t.slot;
  }
  return null;
};

/**
 * Aged dip: a coin at least `minAge` slots old whose reserve has peaked at `proof`+ SOL with
 * `buyers`+ distinct buyers, then given back `d` of that peak reserve but still holds `floor` SOL;
 * the first buy after that is the entry (the pullback on a proven, mature curve).
 */
const agedDip = (proof: number, buyers: number, minAge: number, d: number, floor: number): Signal => (c) => {
  const seen = new Set<string>();
  let peakRq = 0;
  let dipped = false;
  for (const t of c.ticks) {
    if (t.buy) seen.add(t.user);
    if (t.rq > peakRq) peakRq = t.rq;
    if (peakRq < proof || seen.size < buyers || t.slot - c.created < minAge) continue;
    if (t.rq < floor) return null;
    if (t.rq <= peakRq * (1 - d)) dipped = true;
    else if (dipped && t.buy) return t.slot;
  }
  return null;
};

/** Flow: within the last `win` slots, net SOL inflow at least `net` and `k`+ distinct buyers, reserve at least `rq`. */
const flow = (win: number, net: number, k: number, rq: number, maxAge: number): Signal => (c) => {
  let lo = 0;
  let inflow = 0;
  const users = new Map<string, number>();
  for (let i = 0; i < c.ticks.length; i++) {
    const t = c.ticks[i]!;
    if (t.slot - c.created > maxAge) return null;
    inflow += t.buy ? t.sol : -t.sol;
    if (t.buy) users.set(t.user, (users.get(t.user) ?? 0) + 1);
    while (c.ticks[lo]!.slot < t.slot - win) {
      const o = c.ticks[lo]!;
      inflow -= o.buy ? o.sol : -o.sol;
      if (o.buy) {
        const n = users.get(o.user)! - 1;
        if (n === 0) users.delete(o.user);
        else users.set(o.user, n);
      }
      lo++;
    }
    if (t.slot - c.created >= 3 && inflow >= net && users.size >= k && t.rq >= rq) return t.slot;
  }
  return null;
};

const late = process.argv.includes('--late');
const aged = process.argv.includes('--aged');
const families: [string, Signal][] = aged
  ? [
      ['brk 10/25/800', breakout(10, 25, 800)],
      ['brk 24/40/300', breakout(24, 40, 300)],
      ['aged p30 b40 a1500 d25', agedDip(30, 40, 1500, 0.25, 15)],
      ['aged p40 b50 a1500 d25', agedDip(40, 50, 1500, 0.25, 20)],
      ['aged p40 b50 a3000 d35', agedDip(40, 50, 3000, 0.35, 20)],
      ['aged p50 b60 a1500 d20', agedDip(50, 60, 1500, 0.2, 30)],
      ['aged p50 b60 a3000 d30', agedDip(50, 60, 3000, 0.3, 25)],
      ['aged p60 b70 a1500 d20', agedDip(60, 70, 1500, 0.2, 40)],
      ['aged p60 b70 a4500 d30', agedDip(60, 70, 4500, 0.3, 35)],
    ]
  : late
  ? [
      ['brk 35/40/any', breakout(35, 40, 1e9)],
      ['brk 45/50/any', breakout(45, 50, 1e9)],
      ['brk 45/60/600', breakout(45, 60, 600)],
      ['brk 55/60/any', breakout(55, 60, 1e9)],
      ['brk 55/80/2000', breakout(55, 80, 2000)],
      ['brk 65/70/any', breakout(65, 70, 1e9)],
      ['brk 65/90/3000', breakout(65, 90, 3000)],
      ['brk 75/80/any', breakout(75, 80, 1e9)],
    ]
  : [
  ['brk 10/25/800', breakout(10, 25, 800)],
  ['brk 25/40/300', breakout(25, 40, 300)],
  ['brk 45/60/600', breakout(45, 60, 600)],
  ['dip p20 b30 d25', dip(20, 30, 0.25, 3000)],
  ['dip p20 b30 d35', dip(20, 30, 0.35, 3000)],
  ['dip p30 b40 d30', dip(30, 40, 0.3, 3000)],
  ['dip p40 b50 d30', dip(40, 50, 0.3, 4000)],
  ['dip p40 b50 d45', dip(40, 50, 0.45, 4000)],
  ['dip p60 b70 d30', dip(60, 70, 0.3, 6000)],
  ['flow w50 n5 k10', flow(50, 5, 10, 8, 1500)],
  ['flow w50 n10 k15', flow(50, 10, 15, 15, 1500)],
  ['flow w100 n15 k25', flow(100, 15, 25, 20, 3000)],
    ];
// Completion base rates: of the coins that reach each reserve level, how many complete.
if (late) {
  for (const lvl of [20, 35, 45, 55, 65, 75]) {
    let reach = 0;
    let done = 0;
    for (const c of coins.values()) {
      const hit = c.ticks.find((t) => t.rq >= lvl && t.slot - c.created >= 3);
      if (hit === undefined) continue;
      reach++;
      if (c.completeSlot !== null) done++;
    }
    console.log(`reach ${lvl} SOL: ${reach} coins, completed ${done} (${((done / Math.max(1, reach)) * 100).toFixed(0)}%)`);
  }
}
const exits: [string, Exit][] = aged
  ? [
      ['tp1.6 tr40 st30 h200', { tp: 1.6, trail: 0.4, stop: 0.3, hold: 200 }],
      ['doorstep 80 st25', { tp: 99, trail: 0.99, stop: 0.25, hold: 1e9, rqOut: 80 }],
      ['doorstep 80 st20 tr35 h3000', { tp: 99, trail: 0.35, stop: 0.2, hold: 3000, rqOut: 80 }],
      ['to completion st30', { tp: 99, trail: 0.99, stop: 0.3, hold: 1e9 }],
    ]
  : late
  ? [
      ['ride st20 tr99', { tp: 99, trail: 0.99, stop: 0.2, hold: 1e9 }],
      ['ride st30 tr40', { tp: 99, trail: 0.4, stop: 0.3, hold: 1e9 }],
      ['ride st15 tr25 h1500', { tp: 99, trail: 0.25, stop: 0.15, hold: 1500 }],
    ]
  : process.argv.includes('--shock')
  ? [
      ['tp1.6 tr40 st30 h200', { tp: 1.6, trail: 0.4, stop: 0.3, hold: 200 }],
      ['  + shock 10%', { tp: 1.6, trail: 0.4, stop: 0.3, hold: 200, shock: 0.1 }],
      ['  + shock 16%', { tp: 1.6, trail: 0.4, stop: 0.3, hold: 200, shock: 0.16 }],
      ['  + shock 25%', { tp: 1.6, trail: 0.4, stop: 0.3, hold: 200, shock: 0.25 }],
      ['  + creator out', { tp: 1.6, trail: 0.4, stop: 0.3, hold: 200, creatorOut: true }],
    ]
  : [
  ['tp1.5 tr40 st30 h200', { tp: 1.5, trail: 0.4, stop: 0.3, hold: 200 }],
  ['tp2 tr35 st25 h400', { tp: 2, trail: 0.35, stop: 0.25, hold: 400 }],
  ['tp1.3 tr25 st20 h150', { tp: 1.3, trail: 0.25, stop: 0.2, hold: 150 }],
];

for (const [xn, x] of exits) {
  console.log(`\nexit ${xn}   (per 3h block: sum SOL from 1 SOL stakes / trades)`);
  for (const [name, sig] of families) {
    const sums = new Array(8).fill(0);
    const ns = new Array(8).fill(0);
    let wins = 0;
    let all = 0;
    for (const c of coins.values()) {
      const s = sig(c);
      if (s === null) continue;
      const r = ride(c, s + 2, x);
      if (r === null) continue;
      const b = blockOf(s);
      sums[b] += r;
      ns[b]++;
      all++;
      if (r > 0) wins++;
    }
    const tot = sums.reduce((a, b) => a + b, 0);
    const worst = Math.min(...sums);
    console.log(
      `${name.padEnd(18)} n ${String(all).padStart(4)} win ${((wins / Math.max(1, all)) * 100).toFixed(0).padStart(3)}% total ${tot.toFixed(2).padStart(7)} worst-blk ${worst.toFixed(2).padStart(6)} neg-blks ${sums.filter((v) => v < 0).length} | ${sums.map((v, i) => `${v.toFixed(1)}/${ns[i]}`).join(' ')}`,
    );
  }
}
