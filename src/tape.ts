// TAPE: what the recorded chain events say about each coin, folded in batch by batch.
// Only TradeEvents from the replay feed it; our own fills never move a signal.

import type { ChainEvent } from '../vendor/makefun-bot.ts';

/** hello.fees' fallbacks (protocol 95 + creator 30 bps), until a coin's own trade names its fee. */
export const FALLBACK_FEE_BPS = 125n;

export interface CoinTape {
  mint: string;
  /** Slot of the CreateEvent, null if the coin was first seen through a trade. */
  born: number | null;
  /** Real SOL reserve after the last recorded trade, in SOL. */
  reserve: number;
  /** Highest real SOL reserve recorded so far. */
  peak: number;
  /** Distinct wallets that bought, and distinct wallets that sold. */
  buyers: Set<string>;
  sellers: Set<string>;
  /** Curve fee (protocol + creator bps) of the last trade that named one: what a sell landing now pays. */
  feeBps: bigint;
  /** Index of the next rung whose reserve level this coin has not reached yet. */
  nextRung: number;
  /** A CompleteEvent arrived: the curve is closed to orders. */
  complete: boolean;
}

/** Block-time clock of the replay (seconds), from the first event that carried one. */
export interface Clock {
  start: number;
  now: number;
}

export class Tape {
  readonly coins = new Map<string, CoinTape>();
  readonly clock: Clock = { start: -1, now: 0 };

  get(mint: string): CoinTape {
    let t = this.coins.get(mint);
    if (t === undefined) {
      t = { mint, born: null, reserve: 0, peak: 0, buyers: new Set(), sellers: new Set(), feeBps: FALLBACK_FEE_BPS, nextRung: 0, complete: false };
      this.coins.set(mint, t);
    }
    return t;
  }

  /** Age of a coin in slots at `slot` (Infinity when its creation was never seen). */
  age(t: CoinTape, slot: number): number {
    return t.born === null ? Infinity : slot - t.born;
  }

  /** Fold one event in; returns the coin it touched when it was a trade. */
  fold(e: ChainEvent): CoinTape | null {
    if (e.block_time !== null) {
      if (this.clock.start < 0) this.clock.start = e.block_time;
      this.clock.now = e.block_time;
    }
    const t = this.get(e.mint);
    if (e.event === 'CreateEvent') {
      t.born = e.slot;
      return null;
    }
    if (e.event === 'CompleteEvent') {
      t.complete = true;
      return null;
    }
    if (e.is_buy) t.buyers.add(e.user);
    else t.sellers.add(e.user);
    const bps = BigInt(e.fee_basis_points);
    if (bps > 0n) t.feeBps = bps + BigInt(e.creator_fee_basis_points);
    t.reserve = Number(e.real_quote_reserves) / 1e9;
    if (t.reserve > t.peak) t.peak = t.reserve;
    return t;
  }
}
