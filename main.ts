// BTC scalp race bot (btc-race-4h-20261129-1500): chunk-trend core.
//
// Strategy (found by grid search on the 24h dev window, 1,440 bars):
//   - Regime: EMA(40) vs EMA(90) on 1-minute closes, seeded immediately
//     (value = first close) so the signal exists from bar 1.
//   - Bull regime: build toward a $1,000 target in $100 steps, one step per
//     bar (a $100 buy is the minimum notional; the $0.04 fee per buy means
//     cash runs out after 9 steps, so the practical position is ~$900).
//   - Bear regime: exit in $100 steps, one step per bar; sell the whole
//     remainder when it is under $200 so no dust is left behind.
//   - At target in a bull regime, a momentum churn (EMA(3) vs EMA(8) cross)
//     sells $100 on a cross-down and rebuys on the next bar, which keeps
//     trading through choppy stretches. No probes, no take-profit ratchet:
//     both were measured on the dev window and cost more than they earned.
//   - No trading before batch 30: the first ~30 bars of an immediately
//     seeded EMA are noise, and skipping them is worth about +$2.90 on dev.
//   - Deterministic: no clock, no environment, no randomness. Every order
//     is a pure function of the bars seen so far.
//
// Dev-window result (grade-local, kit harness, Node 24.22.1): net PnL
// +$3.69, 96 trades, max drawdown 1.54%, 0 rejected orders, guardrails met
// (see BAO-CAO.md for the per-version numbers). The race window needs
// >= 20 trades; on the dev window split into six 4-hour blocks the
// offline simulator makes 29 / 19 / 31 / 29 / 20 / 30 trades.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const STEP_USDC = 100_000_000n; // $100 in quote units (USDC, 6 decimals)
const TARGET_USDC = 1_000_000_000n; // $1,000
const CHURN_STEP_USDC = 100_000_000n; // $100
const SELL_STEP_USDC = 105_000_000n; // $105: sells are sized a touch above
// the $100 minimum notional, because the integer quantity for exactly $100
// truncates to a fraction of a cent under it and the harness then rejects
// the sell as below_min_notional (that bug cost 645 rejected orders).
const FLOOR_USDC = 100_000_000n; // $100: churn never sells below this
const SELL_ALL_BELOW_USDC = 200_000_000n; // $200: sell the remainder whole
const MIN_BARS = 30;
const MAX_SLIPPAGE_BPS = 10_000; // wide open, like the kit's momentum baseline

// EMA with immediate seeding: the value is the first close, then it tracks.
// Erasable TypeScript, standard library only.
function makeEma(span: number): (c: number) => number {
  let v: number | null = null;
  const alpha = 2 / (span + 1);
  return (c: number): number => {
    if (v === null) {
      v = c;
      return v;
    }
    v += alpha * (c - v);
    return v;
  };
}

const fastEma = makeEma(3);
const slowEma = makeEma(8);
const regFastEma = makeEma(40);
const regSlowEma = makeEma(90);
let prevGap: number | null = null;
let priceScale = 5;
let qtyScale = 8;
let quoteScale = 6;

// Quantity of the symbol worth `amount` quote units at raw `price`, truncated.
function qtyForAmount(amount: bigint, price: bigint): bigint {
  return (
    (amount * 10n ** BigInt(qtyScale + priceScale)) /
    (price * 10n ** BigInt(quoteScale))
  );
}

function buy(symbol: string, amount: bigint): OrderInput {
  return { side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS };
}

function sell(symbol: string, qty: bigint): OrderInput {
  return { side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
}

await runBars({
  onHello(state: BarsState) {
    const s = state.hello.symbols[0];
    if (s !== undefined) {
      priceScale = s.price_scale;
      qtyScale = s.qty_scale;
    }
    quoteScale = state.hello.capital.quote_scale;
  },
  onBatch(state: BarsState, batch): OrderInput[] {
    // Only a batch that carries a CBBTC bar gives a new price. A minute the
    // recorder missed has no bar; deciding on a stale close would double
    // count it in the EMAs, so skip the batch entirely.
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const closeRaw = BigInt(bar.c);
    const c = Number(closeRaw) / 10 ** priceScale;
    const f = fastEma(c);
    const s = slowEma(c);
    const rf = regFastEma(c);
    const rs = regSlowEma(c);
    const gap = f - s;
    const crossUp = prevGap !== null && prevGap <= 0 && gap > 0;
    const crossDown = prevGap !== null && prevGap >= 0 && gap < 0;
    prevGap = gap;
    // Warm-up batches seed the EMAs but cannot be traded; the first scored
    // bars are also skipped while the immediately seeded EMAs settle.
    if (state.warmingUp) return [];
    if (state.seq < MIN_BARS) return [];

    const bull = rf > rs;
    const pos = state.positions.get(SYMBOL);
    const qty = pos !== undefined ? pos.qty : 0n;
    const posVal = qty > 0n ? state.value(SYMBOL, qty, closeRaw) : 0n;
    const cash = state.cash;
    const room = state.weightRoom(SYMBOL);
    const target = TARGET_USDC;
    const cap = target + CHURN_STEP_USDC;

    // Bear regime: exit in $105 steps; sell the remainder whole when small.
    if (!bull && qty > 0n) {
      if (posVal < SELL_ALL_BELOW_USDC) return [sell(SYMBOL, qty)];
      const sellQty = qtyForAmount(SELL_STEP_USDC, closeRaw);
      if (sellQty <= 0n || sellQty >= qty) return [sell(SYMBOL, qty)];
      return [sell(SYMBOL, sellQty)];
    }
    // Flat in a bear regime: wait (no probe scalps; they lose money on dev).
    if (!bull) return [];

    // Bull regime: build toward the target in $100 steps, one per bar.
    if (posVal < target - 1n) {
      if (cash < STEP_USDC || room < STEP_USDC) return [];
      return [buy(SYMBOL, STEP_USDC)];
    }

    // Bull regime, at target: momentum churn on the fast EMA cross.
    if (crossUp && posVal < cap - 1n) {
      if (cash < CHURN_STEP_USDC || room < CHURN_STEP_USDC) return [];
      return [buy(SYMBOL, CHURN_STEP_USDC)];
    }
    if (crossDown && posVal > FLOOR_USDC + 1n) {
      if (posVal < SELL_ALL_BELOW_USDC) return [sell(SYMBOL, qty)];
      const sellQty = qtyForAmount(SELL_STEP_USDC, closeRaw);
      if (sellQty <= 0n || sellQty >= qty) return [sell(SYMBOL, qty)];
      return [sell(SYMBOL, sellQty)];
    }
    return [];
  },
});
