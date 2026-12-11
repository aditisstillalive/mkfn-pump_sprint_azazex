# Pump.fun paper sprint bot

[![make.fun · u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/aditisstillalive/mkfn-pump_sprint_azazex/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/aditisstillalive/mkfn-pump_sprint_azazex/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

**Crowd Relay**: a deterministic paper-trading bot for make.fun's `pumpfun-replay` template
(`agent-fun/replay/v2`), ranked by net PnL on a six-hour final replay. It reads the replay's JSON
lines on stdin and answers with orders on stdout: no network, no keys, no clock, no randomness.

| Subsystem | File | What it does |
| --- | --- | --- |
| Tape | `src/tape.ts` | per coin: birth slot, real SOL reserve and its peak, distinct buyers and sellers, curve fee bps |
| Rungs | `src/relay.ts` | reserve levels that fire on the trade first reaching them, if the coin is young and enough wallets bought; a later rung adds to a held coin |
| Builder | `src/relay.ts` | a rung's stake as clips under the 1%-of-reserve depth cap and the per-coin / book exposure caps |
| Harvest | `src/relay.ts` | sells a share at a value multiple and lets the rest run on its own trail; before that a price trail, value stop and hold timer; at the ride level the completion close pays the top |
| Quota | `src/relay.ts` | small probes on coins already showing demand keep the 20-coin round-trip bar met, paced on block time |
| Shock | `src/relay.ts` | one recorded sell taking 13%+ of the reserve sends the position out two slots later |
| Brake | `src/relay.ts` | marks the account as the engine does and shrinks stakes as it falls from its high-water mark |

`main.ts` audits the settings against the minimum bar (20 coins, 50% drawdown) before the first batch.

## What the data says (`tools/study.ts`, dev day, eight contiguous 3-hour blocks)

| Family (1 SOL a trade, 2-slot latency, fees) | Trades | Total SOL | Worst block | Losing blocks |
| --- | --- | --- | --- | --- |
| Breakout 10 SOL, 25+ buyers, age <= 800 | 28 | +1.52 | -0.58 | 3 of 8 |
| Breakout 25 SOL, 40+ buyers, age <= 300 | 23 | +2.60 | -1.32 | 2 of 8 |
| Breakout 45 SOL, 60+ buyers, age <= 600 | 18 | +2.15 | -0.07 | 1 of 8 |
| Dip after a 20-40 SOL proof (25-45% pullback) | 19-76 | -4.04 to +0.32 | -0.61 to -2.63 | 4-7 of 8 |
| Rolling 50-100 slot net inflow | 95-287 | -21.83 to -4.84 | -2.35 to -6.02 | 5-8 of 8 |
| Ride to completion from 35-75 SOL | 12-42 | -7.03 to +1.53 | | |

Only 7 of 1222 coins complete in the day, half of those reaching 75 SOL, so the relay does not bet
on graduation. It takes demand-proven breakouts and banks them.

## How the settings were chosen

The final is one unseen six-hour window (a Sunday evening, UTC), so the dev total was never the target.
Every candidate ran through the kit's engine port on the dev day's four contiguous 6-hour slices
(s1-s4), three slices offset by 3 hours (o1-o3), and 30 bootstrap 6-hour windows from each
contiguous half of the day (h1: coins born in the first 12 hours, h2: the last 12). A value was kept
only on a plateau, judged by worst window, p10 and max drawdown before the mean.

| Change | Real worst | h1 worst / p10 | h2 worst / p10 | Max DD | Real mean |
| --- | --- | --- | --- | --- | --- |
| Pass 1: rungs 10 / 24 / 47 SOL, x2.5 | -2.97 | +0.14 / +0.52 | -3.32 / -2.88 | 0.35 | 2.53 |
| + shock exit at 13% of reserve | -3.09 | +0.51 / +0.88 | -3.26 / -2.08 | 0.34 | 2.63 |
| + no 47 SOL rung | -1.88 | -0.08 / +0.81 | -0.23 / +0.17 | 0.21 | 2.59 |
| + quota 28 coins at 450 s, looser probes (pass 2) | -2.32 | +0.25 / +0.76 | -0.24 / +0.06 | 0.24 | 2.53 |
| Mid rung spread over 22/24/26 instead | -2.40 | +0.11 / +0.48 | -0.79 / -0.27 | 0.25 | 1.50 |
| Stakes x3.5 instead of x2.5 | -2.20 | -0.05 / +1.12 | -0.20 / +0.09 | 0.26 | 3.51 |

Pass 2 per window (SOL; coins = coins with a round trip):

| Window | s1 | s2 | s3 | s4 | o1 | o2 | o3 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Net PnL | +3.91 | +2.21 | +3.84 | +1.30 | +1.90 | +6.90 | -2.32 |
| Without best 3 coins | +0.80 | -0.22 | -1.77 | -1.00 | -0.03 | +1.04 | -2.80 |
| Coins | 32 | 31 | 37 | 34 | 32 | 32 | 33 |
| Max drawdown | 0.03 | 0.10 | 0.11 | 0.09 | 0.06 | 0.11 | 0.24 |

Bootstrap 6-hour windows (30 each): h1 mean +2.50, worst +0.25, p10 +0.76, 30 of 30 positive; h2
mean +1.83, worst -0.24, p10 +0.06, 27 of 30 positive; at least 28 coins in every window.

## Results on the kit's grader (`grade-local --driver docker`, dev day, 24 h)

| Pass | Net PnL | 90% interval | Without best 3 coins | Coins | Max DD | At 2x fees |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | +12.00 | +2.10 .. +21.92 | +5.88 | 74 | 0.26 | +8.64 |
| 2 | +11.66 | +4.07 .. +19.82 | +5.81 | 67 | 0.12 | +8.82 |

Both executions reproduce byte for byte on every pass.

## Research tools (never run by the entry)

- `tools/study.ts <kit>`: signal families (breakout, dip, rolling flow, late-curve rides) per contiguous 3-hour block
- `tools/sweep.ts <kit> '<base json>' '<axes json>'`: one axis at a time over the same windows
- `tools/lab.ts <kit> ['<params json>'] [--boot=n]`: the strategy through the kit's engine port on the
  dev day's 6-hour slices, offset slices, and bootstrap 6-hour windows built from each contiguous half

## License

MIT
