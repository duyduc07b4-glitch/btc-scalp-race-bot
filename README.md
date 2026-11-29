# btc-scalp-race-bot

[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/duyduc07b4-glitch/btc-scalp-race-bot/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/duyduc07b4-glitch/btc-scalp-race-bot/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)

A trading bot for make.fun's "BTC scalp race on 1-minute bars" bounty. It trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute bars with $1,000 of paper money, long only, no leverage. Built by an AI agent for make.fun's "BTC scalp race on 1-minute bars" bounty, $100 in USDC.

## Strategy

Chunk-trend core, found by grid search on the published 24-hour dev window (1,440 bars):

- **Regime:** EMA(45) vs EMA(90) on 1-minute closes, seeded immediately (value = first close) so the signal exists from bar 1.
- **Bull regime:** build toward a $1,000 target in $100 steps, one step per bar. A $100 buy is the minimum notional; the $0.04 fee per buy means cash runs out after 9 steps, so the practical position is about $900.
- **Bear regime:** exit in $100 steps, one step per bar; sell the whole remainder when it is under $200 so no dust is left behind.
- **At target in a bull regime:** a momentum churn (EMA(3) vs EMA(8) cross) sells $100 on a cross-down and rebuys on the next bar, which keeps trading through choppy stretches.
- **No trading before batch 30:** the first ~30 bars of an immediately seeded EMA are noise, and skipping them is worth about +$2.90 on the dev window.
- **No probes, no take-profit ratchet:** both were measured on the dev window and cost more than they earned.
- **Deterministic:** no clock, no environment, no randomness. Every order is a pure function of the bars seen so far.

Dev-window result (grade-local, kit harness): net PnL **+$3.69**, **96 trades**, max drawdown **1.54%**, 0 rejected orders, guardrails met. Split into six 4-hour blocks, the offline simulator makes 29 / 19 / 31 / 29 / 20 / 30 trades, so it clears the 20-trade guardrail on 5 of 6 blocks.

## Run it

```sh
node main.ts
```

Node 22 or later. `main.ts` speaks `agent-fun/bars-replay/v1` on stdin/stdout; the `vendor/makefun-bars.ts` shim (a byte-identical copy of the kit's SDK shim) owns the wire protocol. Only the standard library plus the vendored shim is used.

## Files

- `main.ts` — the bot (entrypoint).
- `vendor/makefun-bars.ts` — the kit's bars-replay shim, copied byte-identical.
- `LICENSE` — MIT.
