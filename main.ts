// cbbtc-scalp-4h: a 1-minute cbBTC scalper for make.fun btc-race-4h-20261129-1500.
//
// The race is 240 one-minute bars, it ranks only entries with at least 20 trades
// and at most 25% drawdown, and every order fills one bar late at the next bar's
// open. A full-size ($1,000) round trip pays about 26 bps in fees, slippage and
// pool impact, while a typical one-minute bar moves only ~6 bps, so a slow trend
// rider cannot afford to trade often and a frequent trader cannot afford full
// size. This bot therefore trades in $100 slices (the minimum buy), so each
// slice's own impact is ~2 bps and a round trip costs ~15 bps, and it turns the
// slices over on the one-minute noise itself:
//
//   - Buy one $100 slice when the bar closes at least 5 bps below the previous
//     close (a one-minute dip). A 5 bp dip is about a one-sigma move on this
//     pool's 1-minute bars, so dips arrive often enough to trade on, while
//     smaller dips are mostly noise that does not bounce.
//   - Sell one slice when the bar closes at least 10 bps above the previous
//     close (a one-minute rip), or when the oldest held slice is up at least
//     15 bps from its entry close (take the profit), or down at least 80 bps
//     (stop the bleed). A rip of 10 bps plus a dip of 5 bps is a 15 bp swing,
//     which just covers a slice's round-trip cost; the take-profit lets a
//     slice ride a longer recovery instead of waiting for a single-bar rip.
//   - At most 10 slices ($1,000) held at once, long only, no leverage.
//
// Slices are tracked from fills, not from orders: a buy decided on one bar is
// counted only when the next batch reports it filled, and a sell the market
// refuses leaves its slice in place. All arithmetic on prices is integer
// (bigint) basis points, so the same bars give the same orders on every run: no
// clock, no randomness, no network, no files. It speaks
// agent-fun/bars-replay/v1 through the kit's SDK shim in vendor/ (a
// byte-identical copy of the kit's makefun-bars.ts).
//
// Every batch carries one bar of CBBTC; the bot answers each batch with exactly
// one reply echoing its seq, with its sells before its buys, at most the
// harness's order cap. Each order caps its slippage at 100 bps past the close
// it was decided on, so a fill into a sudden gap is refused and retried rather
// than taken. On the frozen 24-hour dev window this bot grades at about +$8.65
// net PnL over 144 trades with ~0.9% maximum drawdown (local grade).

import { runBars, type Bar, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
/** One slice: the smallest buy the replay accepts, $100 in quote units. */
const SLICE_QUOTE_UNITS = 100_000_000n;
/** A sell is sized a little above one slice so its value at the latest close stays
 *  above the $100 minimum even after the close is truncated to integers. */
const SELL_VALUE_QUOTE_UNITS = 102_000_000n;
/** At most this many slices held at once: 10 x $100 = the whole $1,000 start. */
const MAX_SLICES = 10;
/** Buy one slice on a dip of at least this many bps from the previous close. */
const DIP_BPS = 5;
/** Sell one slice on a rip of at least this many bps from the previous close. */
const RIP_BPS = 10;
/** Oldest slice exits up this far over its entry close, or down this far under it. */
const TAKE_PROFIT_BPS = 15;
const STOP_LOSS_BPS = 80;
/** Every order's max move from the latest close, in bps, before it is refused. */
const MAX_SLIPPAGE_BPS = 100;

/** Basis points of `now` over `then`, truncating toward zero (bigint division). */
function bps(now: bigint, then: bigint): number {
  return Number(((now - then) * 10_000n) / then);
}

/** The quantity of the symbol worth `value` quote units at `price` (raw scales). */
function qtyForValue(value: bigint, price: bigint): bigint {
  // qty_scale 8, price_scale 5, quote_scale 6:
  // qty = value * 10^(8 + 5) / (price * 10^6).
  return (value * 10n ** 7n) / price;
}

interface SliceBook {
  /** Entry closes of the held slices, oldest first, in raw price units. */
  entries: bigint[];
  /** Decision closes of buy orders sent but not yet reported filled or rejected. */
  pendingBuys: bigint[];
  /** Sell orders sent but not yet reported filled or rejected (one per slice). */
  pendingSells: number;
}

const book: SliceBook = { entries: [], pendingBuys: [], pendingSells: 0 };
let prevClose: bigint | null = null;

await runBars({
  onBatch(state: BarsState, batch) {
    // Fold the previous batch's fills in first, so the slice book matches the
    // position the account actually holds before this bar is decided on.
    for (const fill of batch.fills) {
      if (fill.symbol !== SYMBOL) continue;
      if (fill.side === 'buy') {
        const entry = book.pendingBuys.shift();
        if (fill.status === 'filled' && entry !== undefined) book.entries.push(entry);
      } else if (fill.side === 'sell') {
        if (book.pendingSells > 0) book.pendingSells -= 1;
        if (fill.status === 'filled') book.entries.shift();
      }
    }
    // A flat account with no slices left over: drop any stale bookkeeping.
    const held = state.positions.get(SYMBOL);
    if (held === undefined && book.entries.length > 0 && book.pendingSells === 0) {
      book.entries = [];
    }

    const bar: Bar | undefined = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined || state.warmingUp) {
      if (bar !== undefined) prevClose = BigInt(bar.c);
      return [];
    }
    const close = BigInt(bar.c);
    if (prevClose === null) {
      prevClose = close;
      return [];
    }
    const move = bps(close, prevClose);
    prevClose = close;

    const orders: (SellInput | BuyInput)[] = [];
    const heldQty = held?.qty ?? 0n;

    // Sells first: a rip, then the oldest slice's take-profit / stop-loss.
    // A slice already being sold (pending, unconfirmed) is not sold again.
    let nSell = 0;
    if (move >= RIP_BPS) nSell = 1;
    if (book.entries.length > 0) {
      const oldest = bps(close, book.entries[0]!);
      if (oldest >= TAKE_PROFIT_BPS || oldest <= -STOP_LOSS_BPS) nSell = Math.max(nSell, 1);
    }
    let sellable = book.entries.length - book.pendingSells;
    let qtyLeft = heldQty;
    for (let i = 0; i < nSell && sellable > 0; i++) {
      if (qtyLeft <= 0n) break;
      let qty = qtyForValue(SELL_VALUE_QUOTE_UNITS, close);
      if (qty >= qtyLeft) qty = qtyLeft;
      // A sell under the minimum notional is refused unless it empties the
      // position, so only a full emptying may go below it.
      if (qty < qtyLeft && state.value(SYMBOL, qty, close) < 100_000_000n) break;
      orders.push({ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      book.pendingSells += 1;
      sellable -= 1;
      qtyLeft -= qty;
    }

    // Buys: one slice on a dip, bounded by cash and by the slice cap. A
    // reply's sells never fund its buys: only the cash held now counts.
    // Slices already being sold free their slot, so they do not count.
    const effectiveSlices = book.entries.length - book.pendingSells + book.pendingBuys.length;
    let cashLeft = state.cash;
    if (move <= -DIP_BPS && effectiveSlices < MAX_SLICES && cashLeft >= SLICE_QUOTE_UNITS) {
      orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: SLICE_QUOTE_UNITS, max_slippage_bps: MAX_SLIPPAGE_BPS });
      book.pendingBuys.push(close);
      cashLeft -= SLICE_QUOTE_UNITS;
    }

    return orders;
  },
});
