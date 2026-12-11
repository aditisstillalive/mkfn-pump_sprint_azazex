// The settings the entry runs with (main.ts), kept apart so the lab (tools/lab.ts) can load them
// without starting the bot. Chosen on the dev day's contiguous 6-hour slices and on bootstrap
// 6-hour windows from each contiguous half (tools/sweep.ts), by worst window, p10 and max drawdown.

import { BASE_PARAMS, type RelayParams } from './src/relay.ts';

export const PARAMS: RelayParams = {
  ...BASE_PARAMS,
  // RUNGS: an early rung at 10 SOL (25+ wallets within 800 slots of launch) and a mid rung at 24 SOL
  // (40+ wallets within 300). A late rung at 47 SOL carried the worst windows (h2 worst -3.3 SOL,
  // drawdown 0.34) for no gain in the mean, so there is none. Spreading the mid stake over
  // 22/24/26 or 23/25 lost on every measure: a 22 SOL crossing fires early and takes the coin.
  rungs: [
    { level: 10, crowd: 25, maxAge: 800, stake: 0.5 },
    { level: 24, crowd: 40, maxAge: 300, stake: 1 },
  ],
  // SHOCK: a recorded sell of 13%+ of the reserve sends the position out (plateau 10-16%).
  shock: 0.13,
  // SIZE: every stake x2.5, at most 3.5 SOL of cost in a coin and 6 SOL in the book; the BRAKE
  // shrinks stakes as the account falls and stops them at a 35% fall (guardrail: 50%).
  stakeScale: 2.5,
  coinCap: 3.5,
  bookCap: 6,
  // QUOTA: 28 coins at one per 450 s of block time, probing coins with 6+ buyers and 3+ SOL, so a
  // thin window still clears the 20-coin bar (28+ in every bootstrap window).
  quotaCoins: 28,
  quotaPaceSec: 450,
  probeCrowd: 6,
  probeLevel: 3,
};
