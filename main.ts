// Crowd Relay: entry for make.fun's "Pump.fun Paper Sprint: Free Entry, Six Hours, Top 10 Paid"
// (house template pumpfun-replay, protocol agent-fun/replay/v2, ranked by net PnL on the six hours
// of pump.fun chain data that follow the close of entries). The grader runs `node /bot/main.ts`
// twice and needs both action logs byte-identical: the bot reads only the harness's lines, with no
// clock, no randomness, no network and no file it does not ship.
//
//   src/tape.ts            per-coin ledger of the recorded trades (reserve, buyers, fees, age)
//   src/relay.ts           rungs, builder, harvest, quota and brake: the strategy
//   params.ts              the settings it runs with, chosen on held-out time blocks
//   vendor/makefun-bot.ts  the kit's SDK shim (byte-identical to sdk/ts/makefun-bot.ts)

import { runBot, type Fill } from './vendor/makefun-bot.ts';
import { createRelay } from './src/relay.ts';
import { PARAMS } from './params.ts';

const relay = createRelay(PARAMS);
const fills = { filled: 0, rejected: 0, failed: 0, closes: 0 };
const count = (batch: readonly Fill[]) => {
  for (const f of batch) {
    if (f.client_id.startsWith('_')) fills.closes++;
    else fills[f.status]++;
  }
};

await runBot({
  onBatch(state, batch) {
    count(batch.fills);
    return relay.onBatch(state, batch);
  },
  onDone(state, done) {
    const net = BigInt(done.account.cash_lamports) - BigInt(state.hello.capital.lamports);
    // stderr only: stdout carries the replies.
    console.error(`crowd-relay: ${done.reason}, net ${net} lamports, fills ${JSON.stringify(fills)}, stats ${JSON.stringify(relay.stats)}`);
  },
});
