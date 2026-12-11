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
| Brake | `src/relay.ts` | marks the account as the engine does and shrinks stakes as it falls from its high-water mark |

Pass 1 on the kit's `grade-local --driver docker` (dev day, 24 h): +12.00 SOL, 90% interval +2.10 to
+21.92, 74 coins with a round trip, max drawdown 0.26, both executions byte-identical.

## Research tools (never run by the entry)

- `tools/study.ts <kit>`: signal families (breakout, dip, rolling flow, late-curve rides) per contiguous 3-hour block
- `tools/lab.ts <kit> ['<params json>'] [--boot=n]`: the strategy through the kit's engine port on the
  dev day's 6-hour slices, offset slices, and bootstrap 6-hour windows built from each contiguous half

## License

MIT
