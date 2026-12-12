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
| Shock | `src/relay.ts` | one recorded sell taking 13%+ of the reserve marks the coin for 4 slots: the position goes out, queued clips are dropped and no rung opens there |
| Brake | `src/relay.ts` | marks the account as the engine does and shrinks stakes as it falls from its high-water mark |

`main.ts` audits the settings against the minimum bar (20 coins, 50% drawdown) before the first batch.

Order of work in a batch: exits and harvests are sent first, builder clips and probes after, so buys
never take the batch's 16-order budget from a sell. A leg whose first clip has not gone out still
holds one of the 5 position slots. With `harvestShare` 1 a harvest is a full exit: a clip that fills
after it goes straight out. A rung that fires while the coin's probe is selling waits for the probe
to close instead of being used up. Prices read the engine's mark (it carries our own trades) only
when it is at least as fresh as the curve's last recorded trade.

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
| Pass 3: review fixes (sells first, slot count, full-exit harvest, kept shock mark, deferred rungs) | -1.56 | -0.07 / +0.60 | +0.50 / +1.19 | 0.17 | 2.83 |

Pass 3 per window (SOL; coins = coins with a round trip):

| Window | s1 | s2 | s3 | s4 | o1 | o2 | o3 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Net PnL | +3.62 | +2.21 | +4.68 | +1.91 | +2.01 | +6.98 | -1.56 |
| Without best 3 coins | +0.51 | -0.22 | -0.93 | -0.42 | +0.05 | +1.11 | -2.06 |
| Coins | 31 | 31 | 36 | 32 | 32 | 32 | 32 |
| Max drawdown | 0.03 | 0.10 | 0.10 | 0.06 | 0.06 | 0.11 | 0.17 |

Bootstrap 6-hour windows (30 each): h1 mean +2.39, worst -0.07, p10 +0.60, 29 of 30 positive; h2
mean +2.54, worst +0.50, p10 +1.19, 30 of 30 positive; at least 28 coins in every window.

The mid rung (24 SOL, stake 1, so 2.5 SOL) is the largest single bet, on a narrow peak. With the
pass 3 code, on the dev day (20 bootstrap windows a half):

| Mid rung | Real mean / worst | h1 worst / p10 | h2 worst / p10 | Max DD |
| --- | --- | --- | --- | --- |
| 22 SOL, stake 1 | 1.37 / -1.57 | +0.25 / +0.67 | -2.21 / -0.21 | 0.24 |
| **24 SOL, stake 1** | **2.83 / -1.56** | **+0.57 / +0.81** | **+0.52 / +1.19** | 0.17 |
| 26 SOL, stake 1 | 2.19 / -2.02 | -0.62 / -0.00 | -0.28 / +0.44 | 0.21 |
| Band 22 / 24 / 26, a third each | 1.85 / -1.76 | +0.27 / +0.46 | -0.41 / +0.11 | 0.19 |
| 24 SOL, stake 0.75 | 2.24 / -1.32 | +0.37 / +0.68 | +0.38 / +0.97 | 0.14 |
| 24 SOL, stake 0.5 | 1.60 / -0.98 | +0.26 / +0.50 | +0.17 / +0.57 | 0.11 |

It stays at 24 x 1 only if it also holds on an unseen contiguous window (the sibling bounty's final
day, once its dataset is published); otherwise the stake comes down or the rung becomes the band.

## Out of sample: the sibling bounty's final window (pass 4)

The sibling bounty (same dataset, rules and engine) published its final kit
(`GET /c/<slug>/kit?phase=final`): one real six-hour window, 2026-12-11 18:25Z to 2026-12-12 00:26Z,
36,294 events, that none of the tuning had seen. `tools/lab.ts --final=<final kit>` runs it whole
through the engine port. On that window only 506 of 2,513 entries finished positive; rank 1 made
+3.74 SOL, rank 10 +1.87, rank 50 +0.41.

The pass 3 settings lost -2.65 SOL there (max DD 0.29): four 24 SOL mid-rung buys dumped through
the value stop. No mid-rung level held, and a tighter stop did not help (the dumps gap through it):

| Mid rung on the final window | 22 x 1 | 24 x 1 | 26 x 1 | band 22/24/26 | 24 x 0.75 | 24 x 0.5 | none |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Net PnL | -1.04 | -2.65 | -1.90 | -1.78 | -2.22 | -1.62 | +0.40 |

So the mid stake came down. Worst window over everything (7 dev slices, the final, 30 + 30
bootstraps), with the early rung at stake 1 unless noted:

| Setting | Real worst | Final | h1 worst / p10 | h2 worst / p10 | Max DD | Real mean | Worst of all |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Pass 3: early 0.5, mid 24 x 1 | -1.56 | -2.65 | -0.07 / +0.60 | +0.50 / +1.19 | 0.29 | 2.83 | -2.65 |
| No mid rung | -0.10 | +0.53 | -0.82 / +0.02 | -1.16 / -0.68 | 0.17 | 0.89 | -1.16 |
| **Mid 24 x 0.25 (pass 4)** | **-0.26** | **-0.07** | **-0.31 / +0.13** | **-0.54 / -0.01** | **0.16** | **1.35** | **-0.54** |
| Mid 24 x 0.5 | -0.76 | -1.48 | +0.15 / +0.37 | +0.04 / +0.32 | 0.18 | 1.94 | -1.48 |

Pass 4 per window (SOL):

| Window | s1 | s2 | s3 | s4 | o1 | o2 | o3 | final |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Net PnL | +1.30 | +2.20 | +1.50 | +0.60 | +2.40 | +1.68 | -0.26 | -0.07 |
| Without best 3 coins | +0.15 | -0.24 | -0.35 | -0.96 | -0.15 | +0.11 | -0.92 | -1.07 |
| Coins | 31 | 31 | 36 | 32 | 32 | 32 | 32 | 31 |
| Max drawdown | 0.04 | 0.06 | 0.06 | 0.12 | 0.07 | 0.03 | 0.07 | 0.10 |

The final window picked between options fixed before it was opened (cut the mid stake, or band it),
so it is no longer fully unseen.

Dip buying on proven, aged curves (the idea most of that final's top public titles describe) was
studied too (`tools/study.ts --aged`): a coin 10-30 minutes old whose reserve peaked at 30-60 SOL
with 40-70 buyers, gave back 20-35% of it and drew a buy, exited by take-profit, at an 80 SOL
doorstep, or at completion. On the dev day every variant lost with every exit (-0.9 to -5.1 SOL per
1 SOL stake). On the final window the completion rides made +1.2 to +1.8, nearly all from one coin.
The younger dip family lost on both. It does not beat the relay across the windows, so it is not built.

## Results on the kit's grader (`grade-local --driver docker`, dev day, 24 h)

| Pass | Net PnL | 90% interval | Without best 3 coins | Coins | Max DD | At 2x fees |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | +12.00 | +2.10 .. +21.92 | +5.88 | 74 | 0.26 | +8.64 |
| 2 | +11.66 | +4.07 .. +19.82 | +5.81 | 67 | 0.12 | +8.82 |
| 3 | +12.86 | +5.40 .. +21.18 | +6.91 | 62 | 0.08 | +10.21 |
| 4 | +5.64 | +1.95 .. +9.83 | +2.87 | 62 | 0.09 | +4.10 |

Both executions reproduce byte for byte on every pass.

## Research tools (never run by the entry)

- `tools/study.ts <kit> [--late | --shock | --aged] [--data=<kit>]`: signal families (breakout, dip, aged dip, rolling flow, late-curve rides) per contiguous block; `--data` reads another kit's events, such as a published final
- `tools/sweep.ts <kit> '<base json>' '<axes json>'`: one axis at a time over the same windows
- `tools/lab.ts <kit> ['<params json>'] [--boot=n] [--final=<final kit>]`: the strategy through the kit's engine port on the
  dev day's 6-hour slices, offset slices, bootstrap 6-hour windows built from each contiguous half, and a published final window

## License

MIT
