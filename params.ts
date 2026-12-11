// The settings the entry runs with (main.ts), kept apart so the lab (tools/lab.ts) can load them
// without starting the bot. Chosen on contiguous held-out blocks by worst window, p10 and drawdown.

import { BASE_PARAMS, type RelayParams } from './src/relay.ts';

export const PARAMS: RelayParams = {
  ...BASE_PARAMS,
  rungs: [
    { level: 10, crowd: 25, maxAge: 800, stake: 0.5 },
    { level: 24, crowd: 40, maxAge: 300, stake: 1 },
    { level: 47, crowd: 60, maxAge: 650, stake: 1.5 },
  ],
  stakeScale: 2.5,
  coinCap: 3.5,
  bookCap: 6,
};
