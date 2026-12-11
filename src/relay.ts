// Crowd Relay: a demand-gated breakout trader for the pump.fun bonding-curve replay
// (agent-fun/replay/v2, ranked by net PnL on an unseen six-hour window).
//
// The bet (tools/study.ts on the dev day, per contiguous 3-hour block): a young curve whose real SOL
// reserve reaches a level quickly, bought by many distinct wallets on the way, runs on for a minute
// or two more often than it dumps. Late-curve rides to completion and dip buys were negative in most
// blocks, so the relay takes the next leg of a proven run, banks part of it, and lets the rest ride.
//
//   RUNGS     reserve levels; a rung fires on the trade that first lifts a coin's reserve to it, if
//             the coin is young enough and enough distinct wallets have bought it by then. A rung
//             that fires on a coin already held adds to it (until the coin is harvested).
//   BUILDER   turns a rung's stake into clips, one per batch, each inside the 1%-of-reserve depth
//             cap and the exposure caps; stops when the run stalls or a sell is under way.
//   HARVEST   sells a share of the position at a value multiple; the rest is a runner on a wider
//             trail. Before the harvest: price trail, value stop, hold timer. A curve at the ride
//             level is left to the replay's completion close, which pays the top of the curve.
//   QUOTA     the minimum bar (a 0.01 SOL+ round trip on 20 coins) met with tiny probes on coins
//             that already show demand, paced on block time.
//   BRAKE     marks the account as the engine does and shrinks new stakes as it falls from its
//             high-water mark; at brakeAt no rung opens or adds and queued clips are dropped.
//
// A pure function of the batches: no clock, no randomness, insertion-ordered maps only.

import { BPS, LAMPORTS_PER_SOL, type Batch, type BotState, type Mark, type OrderInput } from '../vendor/makefun-bot.ts';
import { FALLBACK_FEE_BPS, Tape, type CoinTape } from './tape.ts';

const SOL = LAMPORTS_PER_SOL;
const MIN_TRIP = SOL / 100n;
const toLamports = (sol: number): bigint => BigInt(Math.round(sol * 1e9));

export interface Rung {
  /** Real SOL reserve (SOL) whose first crossing fires the rung. */
  level: number;
  /** Distinct buying wallets at that crossing, at least. */
  crowd: number;
  /** Coin age at that crossing (slots), at most. */
  maxAge: number;
  /** SOL the rung puts in before stakeScale and the brake. */
  stake: number;
}

export interface RelayParams {
  rungs: Rung[];
  /** A crossing younger than this (slots) never fires: bundled launches print their run in the create slot. */
  minAge: number;
  /** BUILDER: slots a stake may take to build, and the reserve fall (fraction of the rung level) that aborts it. */
  buildWindow: number;
  buildAbort: number;
  buySlipBps: number;
  /** HARVEST: at harvestAt x cost (value after fees) sell harvestShare of the tokens. */
  harvestAt: number;
  harvestShare: number;
  /** Before the harvest: price trail from the best price since the last rung, value stop, hold timer (slots). */
  trail: number;
  stop: number;
  hold: number;
  /** The runner after the harvest: its own trail and timer. */
  runnerTrail: number;
  runnerHold: number;
  /** At or above this reserve (SOL) the trail and timers stand down: completion pays the top. */
  rideLevel: number;
  /** SHOCK: one recorded sell taking at least this share of the reserve before it sends the whole position out (0 = off). */
  shock: number;
  /** Slots a shock mark lasts: exits and blocks buys on the coin until then. */
  shockKeep: number;
  /** Stake multiplier, and the BRAKE's drawdown budget (fraction of the high-water mark). */
  stakeScale: number;
  brakeAt: number;
  /** Exposure caps (SOL of cost, buys in flight included): one coin, and the whole book. */
  coinCap: number;
  bookCap: number;
  /** QUOTA: coins wanted, block-time seconds per coin, probe size (SOL) and hold (slots). */
  quotaCoins: number;
  quotaPaceSec: number;
  probeSol: number;
  probeHold: number;
  /** Probe only coins this old (slots), with this many buyers and this reserve (SOL). */
  probeAge: number;
  probeCrowd: number;
  probeLevel: number;
}

export const BASE_PARAMS: RelayParams = {
  rungs: [
    { level: 10, crowd: 25, maxAge: 800, stake: 0.5 },
    { level: 25, crowd: 40, maxAge: 300, stake: 1 },
  ],
  minAge: 3,
  buildWindow: 40,
  buildAbort: 0.15,
  buySlipBps: 2500,
  harvestAt: 1.6,
  harvestShare: 1,
  trail: 0.4,
  stop: 0.3,
  hold: 200,
  runnerTrail: 0.3,
  runnerHold: 400,
  rideLevel: 75,
  shock: 0,
  shockKeep: 4,
  stakeScale: 1,
  brakeAt: 0.35,
  coinCap: 10,
  bookCap: 10,
  quotaCoins: 24,
  quotaPaceSec: 600,
  probeSol: 0.0105,
  probeHold: 60,
  probeAge: 5,
  probeCrowd: 10,
  probeLevel: 5,
};

/** One position, from its first rung or probe until it holds nothing and has nothing in flight. */
interface Leg {
  probe: boolean;
  /** Lamports the builder still has to put in, and the reserve / slot the stake was asked at. */
  queued: bigint;
  buildLevel: number;
  buildSlot: number;
  /** Slot the timers count from, and the best price since (lamports per token unit). */
  clockSlot: number;
  peakPx: number;
  /** client_id of the harvest sell in flight; the harvest is done once that sell fills. */
  harvestId: string | null;
  harvested: boolean;
  /** Lamports its filled buys paid. */
  cost: bigint;
}

export interface RelayStats {
  rungs: number[];
  adds: number;
  probes: number;
  harvests: number;
  braked: number;
  deepest: number;
  /** Coins whose finished leg bought 0.01 SOL or more (the minimum bar counts 20). */
  barCoins: number;
  exits: Record<string, number>;
}

export interface Relay {
  onBatch(state: BotState, batch: Batch): OrderInput[];
  stats: RelayStats;
}

export function createRelay(p: RelayParams = BASE_PARAMS): Relay {
  const tape = new Tape();
  const legs = new Map<string, Leg>();
  /** Coins whose finished leg bought 0.01 SOL or more: the quota's count. */
  const tripped = new Set<string>();
  const probed = new Set<string>();
  /** Slot until which a coin counts as shocked. */
  const shockedUntil = new Map<string, number>();
  /** Rungs that fired while the coin's probe was on its way out: they open once the probe closes. */
  const deferred = new Map<string, { rung: number; slot: number }>();
  const stats: RelayStats = { rungs: p.rungs.map(() => 0), adds: 0, probes: 0, harvests: 0, braked: 0, deepest: 0, barCoins: 0, exits: {} };
  const tally = (why: string) => (stats.exits[why] = (stats.exits[why] ?? 0) + 1);
  let highWater = 0n;

  const onBatch = (state: BotState, batch: Batch): OrderInput[] => {
    // Reserves: the post-event curve (state.curves, folded from this batch's events), unless the engine
    // sent a mark at least as fresh. A mark carries our own trades' offset, which the engine values
    // with; a mark older than the curve's last trade is stale and loses to the curve.
    const marks = new Map<string, Mark>();
    for (const m of batch.marks) marks.set(m.mint, m);
    const reservesOf = (mint: string): { vq: bigint; vt: bigint; rq: bigint } | null => {
      const c = state.curves.get(mint);
      const m = marks.get(mint);
      if (m !== undefined && (c === undefined || m.slot >= c.reserves_slot)) {
        return { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves), rq: BigInt(m.real_quote_reserves) };
      }
      return c === undefined ? null : { vq: c.virtual_quote_reserves, vt: c.virtual_token_reserves, rq: c.real_quote_reserves };
    };
    const priceOf = (mint: string): number => {
      const r = reservesOf(mint);
      return r === null || r.vt === 0n ? 0 : Number(r.vq) / Number(r.vt);
    };
    const tx = state.txFeeLamports();
    /** What `tokens` would fetch if sold now: curve output less the coin's curve fees and the sell's tx fee. */
    const valueOf = (mint: string, tokens: bigint): bigint => {
      const r = reservesOf(mint);
      if (r === null || tokens === 0n) return 0n;
      let out = r.vq - (r.vq * r.vt) / (r.vt + tokens);
      if (out > r.rq) out = r.rq;
      const fee = tape.coins.get(mint)?.feeBps ?? FALLBACK_FEE_BPS;
      const net = (out * (BPS - fee)) / BPS - tx;
      return net > 0n ? net : 0n;
    };

    // TAPE and RUNGS: fold the events in and collect the rungs that fire on this batch.
    const fired: { t: CoinTape; rung: number }[] = [];
    for (const e of batch.events) {
      const t = tape.fold(e);
      if (t === null || e.event !== 'TradeEvent') continue;
      if (p.shock > 0 && !e.is_buy) {
        const sold = Number(e.sol_amount) / 1e9;
        // The mark lasts shockKeep slots, so a clip that fills after the shock still goes out.
        if (sold >= p.shock * (t.reserve + sold)) shockedUntil.set(e.mint, e.slot + p.shockKeep);
      }
      while (t.nextRung < p.rungs.length && t.reserve >= p.rungs[t.nextRung]!.level) {
        const r = p.rungs[t.nextRung]!;
        const age = tape.age(t, e.slot);
        if (age >= p.minAge && age <= r.maxAge && t.buyers.size >= r.crowd) fired.push({ t, rung: t.nextRung });
        t.nextRung++;
      }
    }

    // Fills: buy cost, and the harvest's outcome (a harvest that failed or was rejected goes out again).
    for (const f of batch.fills) {
      const leg = legs.get(f.mint);
      if (leg === undefined) continue;
      if (f.side === 'buy' && f.status === 'filled') leg.cost += BigInt(f.quote_lamports);
      if (leg.harvestId !== null && f.client_id === leg.harvestId) {
        leg.harvestId = null;
        if (f.status === 'filled') {
          leg.harvested = true;
          // The runner's clocks start when the harvest fills, not when it was sent.
          leg.clockSlot = batch.slot;
          leg.peakPx = priceOf(f.mint);
        }
      }
    }
    for (const [mint, until] of [...shockedUntil]) if (until < batch.slot) shockedUntil.delete(mint);
    const shocked = (mint: string): boolean => shockedUntil.has(mint);

    const flight = new Map<string, { buy: bigint; sell: boolean }>();
    for (const o of state.pending.values()) {
      const x = flight.get(o.order.mint) ?? { buy: 0n, sell: false };
      if (o.order.side === 'buy') x.buy += BigInt(o.order.quote_lamports);
      else x.sell = true;
      flight.set(o.order.mint, x);
    }
    for (const [mint, leg] of [...legs]) {
      if (state.positions.has(mint) || flight.has(mint) || leg.queued > 0n) continue;
      if (leg.cost >= MIN_TRIP) {
        tripped.add(mint);
        stats.barCoins = tripped.size;
      }
      legs.delete(mint);
    }

    // BRAKE: equity as the engine marks it, its high-water mark and the stake factor now.
    let equity = state.cash;
    for (const [mint, h] of state.positions) equity += valueOf(mint, h.token_amount);
    if (equity > highWater) highWater = equity;
    const drawdown = highWater > 0n ? Number(highWater - equity) / Number(highWater) : 0;
    if (drawdown > stats.deepest) stats.deepest = drawdown;
    const factor = Math.max(0, 1 - drawdown / p.brakeAt) * p.stakeScale;
    if (drawdown >= p.brakeAt) for (const leg of legs.values()) leg.queued = 0n;

    // Exposure: cost held plus buys in flight, per coin and over the book.
    const exposure = new Map<string, bigint>();
    let booked = 0n;
    for (const [mint, h] of state.positions) exposure.set(mint, h.cost_lamports);
    for (const [mint, x] of flight) exposure.set(mint, (exposure.get(mint) ?? 0n) + x.buy);
    for (const v of exposure.values()) booked += v;

    const caps = state.hello.caps;
    let free = state.freeCashLamports();
    // Open slots: the engine counts mints held or with a buy pending; a leg whose first clip has not
    // gone out yet holds a slot too, or a later rung could open a sixth coin.
    let openSlots = caps.max_open_positions - state.committedPositionCount();
    for (const [mint, leg] of legs) if (leg.queued > 0n && !state.positions.has(mint) && !(flight.get(mint)?.buy ?? 0n)) openSlots--;
    const orders: OrderInput[] = [];
    const room = () => orders.length < caps.max_orders_per_batch;
    /** Every open leg will need one sell's tx fee: buys leave that much cash untouched. */
    const sellReserve = () => tx * BigInt(legs.size + 1);
    const sell = (mint: string, tokens: bigint): string | null => {
      if (free < tx || !room()) return null;
      const client_id = state.clientId();
      orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10_000, client_id });
      free -= tx;
      return client_id;
    };
    const multipleOf = (mint: string): number => {
      const h = state.positions.get(mint);
      return h === undefined || h.cost_lamports === 0n ? 1 : Number(valueOf(mint, h.token_amount)) / Number(h.cost_lamports);
    };

    // A rung deferred behind a closing probe opens once the probe's leg is gone, within the build window.
    for (const [mint, d] of [...deferred]) {
      const t = tape.get(mint);
      if (batch.slot - d.slot > p.buildWindow || t.complete) deferred.delete(mint);
      else if (!legs.has(mint)) {
        deferred.delete(mint);
        fired.push({ t, rung: d.rung });
      }
    }

    // RUNGS -> legs: a fired rung opens a leg, or adds to the one already open.
    for (const { t, rung } of fired) {
      const r = p.rungs[rung]!;
      const stake = toLamports(r.stake * factor);
      if (stake < MIN_TRIP) {
        stats.braked++;
        continue;
      }
      // A coin under a shock mark takes no new stake.
      if (shocked(t.mint)) continue;
      const leg = legs.get(t.mint);
      if (leg !== undefined) {
        // A probe on its way out must not use up a real rung: hold the rung until the probe closes.
        if (leg.probe && flight.get(t.mint)?.sell) {
          const prior = deferred.get(t.mint);
          if (prior === undefined || p.rungs[prior.rung]!.stake < r.stake) deferred.set(t.mint, { rung, slot: batch.slot });
          continue;
        }
        // Never add to a coin on its way out, harvested, or already at its harvest level.
        if (flight.get(t.mint)?.sell || leg.harvestId !== null || leg.harvested || multipleOf(t.mint) >= p.harvestAt) continue;
        leg.clockSlot = batch.slot;
        leg.peakPx = priceOf(t.mint);
        stats.rungs[rung]!++;
        if (leg.probe) leg.probe = false;
        else stats.adds++;
        leg.queued += stake;
        leg.buildLevel = t.reserve;
        leg.buildSlot = batch.slot;
        continue;
      }
      if (openSlots <= 0) continue;
      legs.set(t.mint, { probe: false, queued: stake, buildLevel: t.reserve, buildSlot: batch.slot, clockSlot: batch.slot, peakPx: priceOf(t.mint), harvestId: null, harvested: false, cost: 0n });
      openSlots--;
      stats.rungs[rung]!++;
    }

    // Pass 1, HARVEST and exits on every open leg: sells go first, so buys can never take the batch's
    // order budget from them.
    /** With harvestShare 1 the harvest is a full exit: nothing rides after it. */
    const fullExit = p.harvestShare >= 1;
    for (const [mint, leg] of legs) {
      const t = tape.get(mint);
      if (t.complete) {
        leg.queued = 0n;
        continue;
      }
      const px = priceOf(mint);
      if (px > leg.peakPx) leg.peakPx = px;
      // A shock or a harvest stops the build at once, clips not yet sent included.
      if (shocked(mint) || leg.harvested || leg.harvestId !== null) leg.queued = 0n;
      const held = state.positions.get(mint);
      if (held === undefined || flight.get(mint)?.sell) continue;
      if (!room()) break;
      const since = batch.slot - leg.clockSlot;
      const multiple = multipleOf(mint);
      const riding = t.reserve >= p.rideLevel;
      const trail = leg.harvested ? p.runnerTrail : p.trail;
      const hold = leg.harvested ? p.runnerHold : p.hold;
      let why: string | null = null;
      if (leg.probe) why = since >= p.probeHold ? 'probe' : null;
      // A clip that filled after a full harvest (it was in flight beside the harvest sell) goes straight out.
      else if (leg.harvested && fullExit) why = 'late-clip';
      else if (multiple <= 1 - p.stop) why = 'stop';
      else if (!riding && shocked(mint)) why = 'shock';
      else if (!riding && px <= leg.peakPx * (1 - trail)) why = leg.harvested ? 'runner-trail' : 'trail';
      else if (!riding && since >= hold) why = leg.harvested ? 'runner-timer' : 'timer';
      if (why !== null) {
        leg.queued = 0n;
        if (sell(mint, held.token_amount) !== null) tally(why);
        continue;
      }
      if (!leg.probe && !leg.harvested && leg.harvestId === null && multiple >= p.harvestAt) {
        leg.queued = 0n;
        const part = fullExit ? held.token_amount : (held.token_amount * BigInt(Math.round(p.harvestShare * 10_000))) / BPS;
        if (part > 0n) {
          leg.harvestId = sell(mint, part);
          if (leg.harvestId !== null) stats.harvests++;
        }
        continue;
      }
      if (multiple >= p.harvestAt) leg.queued = 0n;
    }

    // Pass 2, BUILDER: one clip per batch per leg under the depth cap while the run holds up.
    for (const [mint, leg] of legs) {
      if (!room()) break;
      if (leg.queued <= 0n) continue;
      const t = tape.get(mint);
      if (batch.slot - leg.buildSlot > p.buildWindow || t.reserve < leg.buildLevel * (1 - p.buildAbort) || flight.get(mint)?.sell || orders.some((o) => o.side === 'sell' && o.mint === mint)) {
        leg.queued = 0n;
        continue;
      }
      let clip = state.maxBuyLamports(mint);
      if (clip > leg.queued) clip = leg.queued;
      const coinRoom = toLamports(p.coinCap) - (exposure.get(mint) ?? 0n);
      const bookRoom = toLamports(p.bookCap) - booked;
      if (clip > coinRoom) clip = coinRoom;
      if (clip > bookRoom) clip = bookRoom;
      if (clip < MIN_TRIP) {
        if (coinRoom < MIN_TRIP || bookRoom < MIN_TRIP) leg.queued = 0n;
        continue;
      }
      if (free < clip + tx + sellReserve()) continue;
      orders.push({ side: 'buy', mint, quote_lamports: clip, max_slippage_bps: p.buySlipBps });
      leg.queued -= clip;
      free -= clip + tx;
      exposure.set(mint, (exposure.get(mint) ?? 0n) + clip);
      booked += clip;
    }

    // QUOTA: one probe when the bar lags its block-time pace; probes never take the last two slots.
    const elapsed = tape.clock.start < 0 ? 0 : tape.clock.now - tape.clock.start;
    const want = Math.min(p.quotaCoins, Math.floor(elapsed / p.quotaPaceSec));
    let probing = 0;
    for (const leg of legs.values()) if (leg.probe) probing++;
    if (tripped.size + probing < want && openSlots > 2 && room()) {
      const amount = toLamports(p.probeSol);
      for (const e of batch.events) {
        if (e.event !== 'TradeEvent' || !e.is_buy || legs.has(e.mint) || probed.has(e.mint) || tripped.has(e.mint)) continue;
        const t = tape.get(e.mint);
        if (t.complete || tape.age(t, e.slot) < p.probeAge || t.born === null) continue;
        if (t.buyers.size < p.probeCrowd || t.reserve < p.probeLevel) continue;
        if (state.maxBuyLamports(e.mint) < amount * 2n || free < amount + tx + sellReserve()) continue;
        orders.push({ side: 'buy', mint: e.mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
        legs.set(e.mint, { probe: true, queued: 0n, buildLevel: t.reserve, buildSlot: batch.slot, clockSlot: batch.slot, peakPx: priceOf(e.mint), harvestId: null, harvested: false, cost: 0n });
        probed.add(e.mint);
        stats.probes++;
        break;
      }
    }
    return orders;
  };

  return { onBatch, stats };
}
