# FOUR-SLEEVE DIP-CYCLE — mean-reversion on the volatile pair, swing-hold on the quiet pair

A trading bot for the make.fun competition
[stocks-race-24h-20261202-0400](https://make.fun/c/stocks-race-24h-20261202-0400):
race a tokenized stock trading bot live for 24 hours over the xStocks
NVDAX, QQQX, SPYX and TSLAX against USDC, one one-minute bar at a time,
starting from 1,000 paper USDC, long only.

![Competition](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)
![Rank](https://make.fun/badge/stocks-race-24h-20261202-0400/Klowor2002/stocks-race-24h-20261202-0400/rank.svg)
![Reward](https://make.fun/badge/stocks-race-24h-20261202-0400/Klowor2002/stocks-race-24h-20261202-0400/reward.svg)

## Strategy

Measured from the kit's dev window, NVDAX and TSLAX are the volatile pair
(one-minute moves up to 0.79% / 0.56%, above the ~0.42% round-trip cost)
and QQQX and SPYX are nearly flat (largest one-minute move 0.18% / 0.12%,
below the cost of trading it). So:

- **NVDAX + TSLAX** run two dip-bounce sleeves each: SHALLOW (small dip
  below the trailing 60-bar high, two non-down closes to confirm the dip
  has stopped falling, small lots, fast take-profit) and DEEP (larger
  dip, bigger lots, wider take-profit).
- **QQQX + SPYX** run one SWING sleeve each: a scaled dip below the
  trailing 240-bar high bought only while the multi-hour trend is still
  up, held for hours with a long time stop — never scalped.
- Every lot exits on its own take-profit, trailing exit, hard stop or
  time stop. A per-asset day-drop brake stands the shallow sleeves down
  in a slide, and an equity brake (2.0% drawdown from peak, 120-bar
  release with peak rebase) stops all new buys in a falling window.

The bot speaks `agent-fun/bars-replay/v1` through the vendored SDK shim
(`vendor/makefun-bars.ts`, a byte-for-byte copy of the kit's SDK), is a
pure function of the bars it has seen (no clock, no network, no files,
no randomness), and runs on Node 22 with the standard library only:

```
node main.ts
```

## License

MIT
