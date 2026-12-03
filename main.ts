// FOUR-SLEEVE DIP-CYCLE — mean-reversion on the volatile pair, swing-hold
// on the quiet pair. A bot for the make.fun stocks-race-24h-20261202-0400
// competition (protocol agent-fun/bars-replay/v1: a hello, then one batch
// of one-minute bars per minute, one reply of orders per batch).
//
// Design, measured from this kit's own dev window (1,440 bars per asset,
// Dec 1 04:00Z - Dec 2 04:00Z) before any code was written:
//   NVDAX  +0.15% on the window, range 5.81%, max 1-minute move 0.79%
//   TSLAX  +1.33%, range 3.43%, max 1-minute move 0.56%
//   QQQX   +0.51%, range 1.84%, max 1-minute move 0.18%, 987 flat bars
//   SPYX   +0.22%, range 0.87%, max 1-minute move 0.12%, 749 flat bars
// A full round trip costs about 42 bps (10 bps fee + 5 bps slippage per
// side, plus price impact), so a one-minute scalp on QQQX or SPYX can
// never pay for itself: their largest single-minute move is below the
// cost of trading it. The volatile pair (NVDAX, TSLAX) carries two
// dip-bounce sleeves each; the quiet pair is traded only as a slow
// swing: a dip against a still-rising multi-hour trend, held for hours,
// never scalped. Momentum on one-minute bars is the house bot's design
// and, in our own earlier races, EMA-cross momentum on one-minute bars
// whipsawed badly; this bot is pure mean-reversion plus that one swing
// sleeve, which is a genuinely different signal, horizon and sizing.
//
// Measured stand-downs (grade-local on this dev window, see the build
// report): NVDAX lost money under every long design tried — dip sleeves
// (-9.28 over 30 trades), patient wider-stop sleeves, a 240-bar swing
// sleeve (-4.04) and even buy-and-hold (-0.56) — because its late-window
// slide (-2.38% over its worst 6 hours) turns every dip into a falling
// knife. SPYX lost under every swing parameterisation tried too: its
// whole-day range is 0.87%, so a 0.6% take-profit is barely reachable
// and the ~42 bps round trip eats the rest. Both are therefore stood
// down (maxLots 0) and the capital concentrates where the measured
// expectancy is positive: TSLAX dip-bounce and the QQQX swing. The
// sleeves below describe the design; the CONFIG table is the truth.
//
// Sleeves, per asset:
//   SHALLOW (volatile pair only): the close sits a small dip below the
//     trailing 60-bar high and the last two closes stopped falling (a
//     stabilisation check: one flat tick inside a slide is a pause, not
//     a bottom, so two non-down closes are required). Small lots, fast
//     take-profit, many cycles.
//   DEEP (volatile pair only): the close sits a larger dip below the
//     same trailing high, with only one non-down close required — at
//     that depth the bot buys late in the flush, not the first tick of
//     it. Bigger lots, wider take-profit.
//   SWING (quiet pair only): the close sits a scaled dip below the
//     trailing 240-bar high while the price is still above where it was
//     240 bars ago (the multi-hour trend is up), with the same two-tick
//     stabilisation. One lot at a time per asset, long time stop: the
//     sleeve is a hold that buys weakness, not a scalp.
// Every lot exits on its own rule, checked every bar: take-profit,
// a trailing exit once the lot is in profit (arm, then give-back),
// a hard stop below the entry close, or a time stop. Lots are tracked
// individually by the client_id of their buy order, and a lot's sell
// order carries its full filled quantity, so several lots of one asset
// can ride different exits while the account holds one position in it.
//
// Brakes, because the race window is unseen and may fall all day:
//   - Per-asset day-drop brake: once an asset has fallen too far from
//     its own day high, its SHALLOW / SWING sleeve stands down; only a
//     DEEP entry may still fire on the volatile pair.
//   - Equity brake: when equity falls 2.0% below its peak, all new buys
//     stop. The brake releases after 120 bars and the peak is rebased
//     to the equity at release, so a long slide cannot keep the bot
//     buying all the way down, and a recovered bot can trade again.
//   - No new entries in the last part of the window (per-sleeve cutoffs
//     matched to their time stops), so the forced end-of-window flatten
//     never decides a fresh trade.
//
// The bot is a pure function of the hello and the batches it has seen:
// float64 closes, no wall clock, no network, no file reads, and no
// randomness at all (so nothing needs seeding from hello.seed). The two
// graded executions therefore produce byte-identical action logs.

import { runBars, type Bar, type Batch, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

/**
 * Per-asset sleeve parameters. Sizes are USDC quote units (6 decimals).
 * Revision note: TSLAX lots bought after bar ~730 with the original
 * 600-bar time stop were still open when the late-window slide arrived
 * and gave back about $4.98 over three lots; the time stop is 420 bars
 * and the last entry bar 780, so a TSLAX lot must prove itself well
 * before the window's final stretch.
 */
interface SleeveConfig {
  /** Trailing-high lookback for the dip sleeves, in bars. */
  lookback: number;
  /** Shallow / swing dip: fraction below the trailing high. */
  shallowDip: number;
  /** Deep dip: fraction below the trailing high (volatile pair only). */
  deepDip: number;
  shallowSize: bigint;
  deepSize: bigint;
  shallowTp: number;
  deepTp: number;
  /** Trailing exit: arm once the lot gains this much, sell on this give-back from its peak. */
  trailArm: number;
  trailGive: number;
  /** Hard stop: fraction below the entry close. */
  stop: number;
  /** Time stop for shallow / swing lots, in bars. */
  shallowTimeStop: number;
  /** Time stop for deep lots, in bars. */
  deepTimeStop: number;
  /** Max lots (open + pending) per asset. */
  maxLots: number;
  /** Minimum bars between two entries on the same asset. */
  spacing: number;
  /** Day-drop from the asset's own day high that stands the shallow sleeve down. */
  dayDropBrake: number;
  /** True when this asset runs the swing sleeve instead of shallow+deep. */
  swing: boolean;
  /** Last batch seq a shallow / swing entry may fire on. */
  shallowLastBar: number;
  /** Last batch seq a deep entry may fire on. */
  deepLastBar: number;
}

const CONFIG: Record<string, SleeveConfig> = {
  NVDAX: {
    lookback: 60, shallowDip: 0.0030, deepDip: 0.0075,
    shallowSize: 150_000_000n, deepSize: 250_000_000n,
    shallowTp: 0.014, deepTp: 0.020,
    trailArm: 0.009, trailGive: 0.006, stop: 0.010,
    shallowTimeStop: 600, deepTimeStop: 600, maxLots: 0, spacing: 3,
    dayDropBrake: 0.020, swing: false, shallowLastBar: 840, deepLastBar: 840,
  },
  TSLAX: {
    lookback: 60, shallowDip: 0.0025, deepDip: 0.0060,
    shallowSize: 120_000_000n, deepSize: 200_000_000n,
    shallowTp: 0.011, deepTp: 0.016,
    trailArm: 0.007, trailGive: 0.005, stop: 0.010,
    shallowTimeStop: 420, deepTimeStop: 420, maxLots: 5, spacing: 3,
    dayDropBrake: 0.018, swing: false, shallowLastBar: 780, deepLastBar: 780,
  },
  QQQX: {
    lookback: 240, shallowDip: 0.0015, deepDip: 0,
    shallowSize: 250_000_000n, deepSize: 0n,
    shallowTp: 0.008, deepTp: 0,
    trailArm: 0.004, trailGive: 0.003, stop: 0.006,
    shallowTimeStop: 480, deepTimeStop: 900, maxLots: 3, spacing: 15,
    dayDropBrake: 0.006, swing: true, shallowLastBar: 960, deepLastBar: -1,
  },
  SPYX: {
    lookback: 240, shallowDip: 0.0010, deepDip: 0,
    shallowSize: 120_000_000n, deepSize: 0n,
    shallowTp: 0.006, deepTp: 0,
    trailArm: 0.003, trailGive: 0.0025, stop: 0.005,
    shallowTimeStop: 480, deepTimeStop: 900, maxLots: 0, spacing: 15,
    dayDropBrake: 0.004, swing: true, shallowLastBar: 960, deepLastBar: -1,
  },
};

/** Equity drawdown from its peak that latches the global brake. */
const EQUITY_BRAKE = 0.020;
/** Bars the global brake stays latched before it releases and rebases. */
const EQUITY_BRAKE_RELEASE_BARS = 120;
/** Wide slippage caps: a normal fill lands ~15 bps from the close, and a
 * rejected exit in a fast market costs more than the protection is worth. */
const BUY_SLIPPAGE_BPS = 500;
const SELL_SLIPPAGE_BPS = 1000;

interface Lot {
  symbol: string;
  sleeve: 'shallow' | 'deep' | 'swing';
  buyClientId: string;
  sellClientId: string | null;
  /** Decision close of the buy (the fill lands at the next bar's open). */
  entryClose: number;
  entryBar: number;
  /** Filled quantity; 0 while the buy is still pending its fill report. */
  qty: bigint;
  peak: number;
  tp: number;
  timeStop: number;
}

interface AssetState {
  closes: number[];
  highs: number[];
  dayHigh: number;
  lastEntryBar: number;
  lots: Lot[];
}

const assets = new Map<string, AssetState>();
let peakEquity = 0n;
let brakeLatchedAt = -1;
let lotSeq = 0;

function assetState(symbol: string): AssetState {
  let a = assets.get(symbol);
  if (a === undefined) {
    a = { closes: [], highs: [], dayHigh: 0, lastEntryBar: -100000, lots: [] };
    assets.set(symbol, a);
  }
  return a;
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    // ---- settle the orders decided on earlier batches, via their fills
    for (const fill of batch.fills) {
      for (const a of assets.values()) {
        const buyIdx = a.lots.findIndex((l) => l.buyClientId === fill.client_id);
        if (buyIdx >= 0) {
          const lot = a.lots[buyIdx]!;
          if (fill.status === 'filled') {
            lot.qty = BigInt(fill.qty);
            lot.entryBar = fill.decided_bar;
          } else {
            a.lots.splice(buyIdx, 1);
          }
          continue;
        }
        const sellIdx = a.lots.findIndex((l) => l.sellClientId === fill.client_id);
        if (sellIdx >= 0) {
          if (fill.status === 'filled') {
            a.lots.splice(sellIdx, 1);
          } else {
            // A rejected exit must not strand the lot: clear the pending
            // mark so the exit rules can fire again on this very batch.
            a.lots[sellIdx]!.sellClientId = null;
          }
        }
      }
    }

    // ---- fold this batch's bars into the per-asset history
    const closeNow = new Map<string, number>();
    for (const bar of batch.bars as Bar[]) {
      const a = assetState(bar.symbol);
      const close = Number(bar.c);
      const high = Number(bar.h);
      a.closes.push(close);
      a.highs.push(high);
      if (a.closes.length > 300) a.closes.shift();
      if (a.highs.length > 300) a.highs.shift();
      if (high > a.dayHigh) a.dayHigh = high;
      closeNow.set(bar.symbol, close);
    }

    // ---- global equity brake bookkeeping
    if (state.equity > peakEquity) peakEquity = state.equity;
    if (brakeLatchedAt < 0 && peakEquity > 0n
      && state.equity * 1000n <= peakEquity * BigInt(Math.round((1 - EQUITY_BRAKE) * 1000))) {
      brakeLatchedAt = batch.seq;
    }
    if (brakeLatchedAt >= 0 && batch.seq - brakeLatchedAt >= EQUITY_BRAKE_RELEASE_BARS) {
      brakeLatchedAt = -1;
      peakEquity = state.equity;
    }
    const brakeOn = brakeLatchedAt >= 0;

    const orders: (BuyInput | SellInput)[] = [];
    let plannedSpend = 0n;

    // ---- exits first: they free the reply's order budget for entries
    for (const [symbol, a] of assets) {
      const close = closeNow.get(symbol);
      if (close === undefined) continue;
      const cfg = CONFIG[symbol];
      if (cfg === undefined) continue;
      for (const lot of a.lots) {
        if (lot.qty === 0n || lot.sellClientId !== null) continue;
        if (close > lot.peak) lot.peak = close;
        const tpHit = close >= lot.entryClose * (1 + lot.tp);
        const trailHit = lot.peak >= lot.entryClose * (1 + cfg.trailArm)
          && close <= lot.peak * (1 - cfg.trailGive);
        const stopHit = close <= lot.entryClose * (1 - cfg.stop);
        const timeHit = batch.seq - lot.entryBar >= lot.timeStop;
        if (tpHit || trailHit || stopHit || timeHit) {
          lot.sellClientId = `s${lot.buyClientId}`;
          orders.push({
            side: 'sell', symbol, qty: lot.qty,
            max_slippage_bps: SELL_SLIPPAGE_BPS, client_id: lot.sellClientId,
          });
        }
      }
    }

    // ---- entries
    if (!brakeOn) {
      for (const [symbol, a] of assets) {
        if (orders.length >= 16) break;
        const cfg = CONFIG[symbol];
        if (cfg === undefined) continue;
        const close = closeNow.get(symbol);
        if (close === undefined) continue;
        if (a.closes.length < cfg.lookback) continue;
        if (batch.seq - a.lastEntryBar < cfg.spacing) continue;
        const openLots = a.lots.length;
        if (openLots >= cfg.maxLots) continue;

        let hi = 0;
        for (let i = a.highs.length - cfg.lookback; i < a.highs.length; i++) {
          if (a.highs[i]! > hi) hi = a.highs[i]!;
        }
        if (hi <= 0 || a.dayHigh <= 0) continue;
        const n = a.closes.length;
        const c0 = a.closes[n - 1]!;
        const c1 = a.closes[n - 2]!;
        const c2 = a.closes[n - 3]!;
        if (c1 === undefined || c2 === undefined) continue;
        const stable2 = c0 >= c1 && c1 >= c2;
        const stable1 = c0 >= c1;
        const dayDrop = (a.dayHigh - close) / a.dayHigh;
        const dip = close / hi - 1;

        let sleeve: Lot['sleeve'] | null = null;
        let size = 0n;
        let tp = 0;
        let timeStop = 0;
        if (cfg.swing) {
          // Swing sleeve: dip against a rising 240-bar trend only.
          const trendRef = a.closes[n - cfg.lookback]!;
          const trendUp = close > trendRef;
          if (batch.seq <= cfg.shallowLastBar && trendUp && stable2
            && dip <= -cfg.shallowDip && dayDrop <= cfg.dayDropBrake) {
            sleeve = 'swing';
            size = cfg.shallowSize;
            tp = cfg.shallowTp;
            timeStop = cfg.shallowTimeStop;
          }
        } else if (batch.seq <= cfg.deepLastBar && dip <= -cfg.deepDip && stable1) {
          sleeve = 'deep';
          size = cfg.deepSize;
          tp = cfg.deepTp;
          timeStop = cfg.deepTimeStop;
        } else if (batch.seq <= cfg.shallowLastBar && dip <= -cfg.shallowDip
          && stable2 && dayDrop <= cfg.dayDropBrake) {
          sleeve = 'shallow';
          size = cfg.shallowSize;
          tp = cfg.shallowTp;
          timeStop = cfg.shallowTimeStop;
        }
        if (sleeve === null || size === 0n) continue;

        // Caps: one position may reach at most 50% of equity, buys of one
        // reply together may spend at most the cash on hand, every buy at
        // least the minimum notional.
        const held = state.positions.get(symbol);
        const heldValue = held === undefined ? 0n : state.value(symbol, held.qty);
        let pendingValue = 0n;
        for (const lot of a.lots) if (lot.qty === 0n) pendingValue += lot.sleeve === 'deep' ? cfg.deepSize : cfg.shallowSize;
        const weightRoom = state.weightRoom(symbol);
        if (heldValue + pendingValue + size > (state.equity / 2n) + 1n) continue;
        if (size > weightRoom + pendingValue) {
          // weightRoom already nets the filled position; pending lots are
          // not in it yet, so the combined check above is the binding one.
          if (heldValue + pendingValue + size > state.equity / 2n) continue;
        }
        if (plannedSpend + size > state.cash) continue;
        if (size < BigInt(state.hello.fees.min_notional_quote_units)) continue;

        lotSeq += 1;
        const buyClientId = `b${batch.seq}-${symbol}-${lotSeq}`;
        a.lots.push({
          symbol, sleeve, buyClientId, sellClientId: null,
          entryClose: close, entryBar: batch.seq, qty: 0n,
          peak: close, tp, timeStop,
        });
        a.lastEntryBar = batch.seq;
        plannedSpend += size;
        orders.push({
          side: 'buy', symbol, notional_quote_units: size,
          max_slippage_bps: BUY_SLIPPAGE_BPS, client_id: buyClientId,
        });
      }
    }

    return orders.slice(0, 16);
  },
});
