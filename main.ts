// Crowd Relay: entry for make.fun's "Pump.fun Paper Sprint: Free Entry, Six Hours, Top 10 Paid"
// (house template pumpfun-replay, protocol agent-fun/replay/v2, ranked by net PnL on the six hours
// of pump.fun chain data that follow the close of entries). The grader runs `node /bot/main.ts`
// twice and needs both action logs byte-identical: the bot reads only the harness's lines, with no
// clock, no randomness, no network and no file it does not ship.
//
//   src/tape.ts            per-coin ledger of the recorded trades (reserve, buyers, fees, age)
//   src/relay.ts           rungs, builder, harvest, shock exit, quota and brake: the strategy
//   params.ts              the settings it runs with, chosen on held-out time blocks
//   vendor/makefun-bot.ts  the kit's SDK shim (byte-identical to sdk/ts/makefun-bot.ts)
//
// The minimum bar decides more than any trade: an entry without a 0.01 SOL+ round trip on 20 coins,
// or past a 50% drawdown, ranks below every entry that meets it. So before the first batch the
// settings are checked against that bar, and a broken set stops the bot rather than trade on it.

import { runBot, type Fill } from './vendor/makefun-bot.ts';
import { createRelay, type RelayParams } from './src/relay.ts';
import { PARAMS } from './params.ts';

const BAR_COINS = 20;
const DRAWDOWN_BAR = 0.5;
const FINAL_SECONDS = 6 * 3600;

/** Every reason the settings could miss the bar or misbehave; empty when they are sound. */
function audit(p: RelayParams): string[] {
  const bad: string[] = [];
  p.rungs.forEach((r, i) => {
    if (i > 0 && r.level <= p.rungs[i - 1]!.level) bad.push(`rung ${i} level ${r.level} is not above rung ${i - 1}`);
    if (!(r.stake > 0) || !(r.crowd >= 0) || !(r.maxAge >= p.minAge)) bad.push(`rung ${i} has a bad stake, crowd or age window`);
  });
  if (p.quotaCoins < BAR_COINS) bad.push(`quota of ${p.quotaCoins} coins is under the ${BAR_COINS}-coin bar`);
  if (BAR_COINS * p.quotaPaceSec > FINAL_SECONDS * 0.75) bad.push(`quota pace ${p.quotaPaceSec}s reaches ${BAR_COINS} coins too late in six hours`);
  if (p.probeSol < 0.01) bad.push(`probe of ${p.probeSol} SOL is under the 0.01 SOL round trip`);
  if (!(p.brakeAt > 0 && p.brakeAt < DRAWDOWN_BAR)) bad.push(`brake at ${p.brakeAt} is not inside the ${DRAWDOWN_BAR} drawdown bar`);
  if (!(p.coinCap > 0 && p.coinCap <= p.bookCap && p.bookCap <= 10)) bad.push('exposure caps must satisfy 0 < coin <= book <= 10 SOL of capital');
  if (!(p.harvestShare > 0 && p.harvestShare <= 1 && p.harvestAt > 1)) bad.push('harvest must sell a share in (0, 1] above cost');
  if (!(p.shock >= 0 && p.shock < 1 && Number.isInteger(p.shockKeep) && p.shockKeep >= 0)) bad.push('shock must be a reserve share in [0, 1) kept a whole number of slots');
  return bad;
}

const faults = audit(PARAMS);
if (faults.length > 0) {
  console.error(`crowd-relay: refusing to trade on broken settings:\n  ${faults.join('\n  ')}`);
  process.exit(1);
}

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
    const bar = relay.stats.barCoins >= BAR_COINS ? 'met' : `short (${relay.stats.barCoins}/${BAR_COINS} coins)`;
    // stderr only: stdout carries the replies.
    console.error(`crowd-relay: ${done.reason}, net ${net} lamports, coin bar ${bar}, deepest fall ${relay.stats.deepest.toFixed(3)}, fills ${JSON.stringify(fills)}, stats ${JSON.stringify(relay.stats)}`);
  },
});
