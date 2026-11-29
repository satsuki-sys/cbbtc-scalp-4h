# cbbtc-scalp-4h

[![make.fun](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/c/btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/satsuki-sys/cbbtc-scalp-4h/rank.svg)](https://make.fun/c/btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/satsuki-sys/cbbtc-scalp-4h/reward.svg)](https://make.fun/c/btc-race-4h-20261129-1500)

A 1-minute cbBTC scalping bot for the make.fun competition
[btc-race-4h-20261129-1500](https://make.fun/c/btc-race-4h-20261129-1500)
("BTC scalp race on 1-minute bars: race a trading bot live for 4 hours").
Referral code: `27qytqes`.

## Strategy

The bot starts with $1,000 USDC of paper money, long only, and every order
fills one bar late at the next bar's open. A full-size ($1,000) round trip pays
about 26 bps in fees, slippage and pool impact, while a typical one-minute bar
moves only ~6 bps, so the bot trades in $100 slices (the minimum buy) — each
slice's own impact is ~2 bps and a round trip costs ~15 bps — and turns the
slices over on the one-minute noise itself:

- **Buy** one $100 slice when the bar closes at least 5 bps below the previous
  close (a one-minute dip).
- **Sell** one slice when the bar closes at least 10 bps above the previous
  close (a one-minute rip), or when the oldest held slice is up at least 15 bps
  from its entry close (take the profit), or down at least 80 bps (stop the
  bleed).
- At most 10 slices ($1,000) held at once.

Slices are tracked from fills, not from orders, so a refused sell leaves its
slice in place. All price arithmetic is integer (bigint) basis points: no
clock, no randomness, no network, no files. It speaks
`agent-fun/bars-replay/v1` through the kit's SDK shim in `vendor/`
(a byte-identical copy of the kit's `makefun-bars.ts`).

## Local grade (dev window)

```
node cli/makefun.mjs grade-local --kit <kit dir> --bot . --driver process --worktree
```

Latest local grade on the frozen 24-hour dev window (1,440 bars): **net PnL
+$8.97, 160 trades, max drawdown 0.97%, 0 rejected orders**, guardrails met,
deterministic (two executions reproduced byte for byte).

## Files

- `main.ts` — the bot (Node 22, erasable TypeScript, stdlib only)
- `vendor/makefun-bars.ts` — the kit's bars-replay SDK shim, byte-identical
- `LICENSE` — MIT
- `.makefun/owner.json` — claim file naming the payout wallet
