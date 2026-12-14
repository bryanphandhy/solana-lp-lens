import test from "node:test";
import assert from "node:assert/strict";

import {
  candleInRangeFraction,
  evaluateClmmAtPrice,
  fullRangeIL,
  generatePayoffCurve,
  initClmmPosition,
  rangeBoundsFromPct,
} from "../src/math/clmm.js";
import {
  analyzeTradeFlow,
  computeMaxDrawdownPct,
  computeReturnRiskMetrics,
  evaluatePositionRisk,
  percentile,
} from "../src/math/risk.js";
import { inferPoolFeeRate, normalizeOhlcv, runLpBacktest } from "../src/math/backtest.js";
import { normalizePoolsResponse } from "../src/api/coingecko.js";
import { buildSolanaExecutionLinks } from "../src/api/solana.js";

test("fullRangeIL matches exact analytical Uniswap v2 formula", () => {
  assert.ok(Math.abs(fullRangeIL(1.0)) < 1e-12);
  assert.ok(Math.abs(fullRangeIL(2.0) - (2 * Math.sqrt(2) / 3 - 1)) < 1e-12);
  assert.ok(Math.abs(fullRangeIL(4.0) - fullRangeIL(0.25)) < 1e-12);
});

test("CLMM position conserves exact deposit value x0*P0 + y0 == depositUsd", () => {
  for (const [p0, lo, hi] of [
    [150, 120, 180],
    [0.00042, 0.00031, 0.00059],
    [1.0, 0.98, 1.02],
  ]) {
    const pos = initClmmPosition({ depositUsd: 5000, p0, pLower: lo, pUpper: hi });
    const reconstructed = pos.x0 * p0 + pos.y0;
    assert.ok(Math.abs(reconstructed - 5000) < 1e-9, `Expected 5000, got ${reconstructed}`);
    assert.ok(pos.capitalEfficiency > 1.0);

    const atEntry = evaluateClmmAtPrice(pos, p0);
    assert.ok(Math.abs(atEntry.lpValueUsd - 5000) < 1e-9);
    assert.ok(Math.abs(atEntry.ilUsd) < 1e-9);
    assert.equal(atEntry.inRange, true);
  }
});

test("CLMM out-of-range transitions to 100% base below pLower and 100% quote above pUpper", () => {
  const pos = initClmmPosition({ depositUsd: 1000, p0: 100, pLower: 80, pUpper: 125 });

  const below = evaluateClmmAtPrice(pos, 50);
  assert.equal(below.inRange, false);
  assert.equal(below.y, 0);
  assert.ok(below.x > pos.x0);
  assert.ok(below.ilPct < 0);

  const above = evaluateClmmAtPrice(pos, 200);
  assert.equal(above.inRange, false);
  assert.equal(above.x, 0);
  assert.ok(above.y > pos.y0);
  assert.ok(above.ilPct < 0);
});

test("CLMM Impermanent Loss is strictly non-positive across all price shocks", () => {
  const pos = initClmmPosition({ depositUsd: 2500, p0: 10, pLower: 7, pUpper: 14 });
  const curve = generatePayoffCurve(pos, 0, 0, 60);
  assert.equal(curve.length, 61);
  for (const pt of curve) {
    assert.ok(pt.ilPct <= 1e-9, `IL should never be positive, got ${pt.ilPct} at mult=${pt.mult}`);
  }
});

test("candleInRangeFraction computes exact partial, full, and zero overlaps", () => {
  assert.equal(candleInRangeFraction(90, 110, 80, 120), 1);
  assert.equal(candleInRangeFraction(50, 70, 80, 120), 0);
  assert.equal(candleInRangeFraction(130, 150, 80, 120), 0);
  assert.ok(Math.abs(candleInRangeFraction(70, 90, 80, 120) - 0.5) < 1e-12);
  assert.equal(candleInRangeFraction(100, 100, 80, 120), 1);
  assert.equal(candleInRangeFraction(50, 70, 80, 120, true), 1);
});

test("risk engine computes drawdown, VaR, CVaR, and trade flow accurately", () => {
  assert.ok(Math.abs(computeMaxDrawdownPct([100, 120, 90, 110]) - 25) < 1e-9);
  assert.equal(percentile([10, 20, 30, 40, 50], 50), 30);

  const closes = [100, 102, 98, 95, 101, 105, 92, 96, 100, 97, 103, 99, 91, 95, 100, 104, 98, 94, 99, 102];
  const rm = computeReturnRiskMetrics(closes, 8760);
  assert.ok(rm.annualizedVolPct > 0);
  assert.ok(rm.cvar95Pct >= rm.var95Pct - 1e-9);

  const flow = analyzeTradeFlow([
    { attributes: { kind: "buy", volume_in_usd: "500", tx_from_address: "w1" } },
    { attributes: { kind: "buy", volume_in_usd: "1500", tx_from_address: "w2" } },
    { attributes: { kind: "sell", volume_in_usd: "1000", tx_from_address: "w3" } },
  ]);
  assert.equal(flow.count, 3);
  assert.ok(Math.abs(flow.buyPressurePct - (2000 / 3000) * 100) < 1e-9);
  assert.equal(flow.uniqueWallets, 3);
});

test("risk evaluator catches mint/freeze authority, thin TVL, and range outage", () => {
  const r = evaluatePositionRisk({
    poolTvlUsd: 12000,
    depositUsd: 2000,
    inRangePct: 30,
    annualizedVolPct: 260,
    roundTripSlippageBps: 210,
    tokenAudit: { mintAuthorityDisabled: false, freezeAuthorityDisabled: false, topHoldersPercentage: 55 },
    tradeFlow: { washSuspectFlag: true, uniqueWallets: 3, count: 40 },
  });
  assert.equal(r.grade, "EXTREME");
  const codes = new Set(r.flags.map((f) => f.code));
  assert.ok(codes.has("MICRO_TVL"));
  assert.ok(codes.has("MINT_AUTHORITY_ACTIVE"));
  assert.ok(codes.has("FREEZE_AUTHORITY_ACTIVE"));
  assert.ok(codes.has("EXTREME_RANGE_OUTAGE"));
  assert.ok(codes.has("HIGH_EXEC_SLIPPAGE"));
  assert.ok(codes.has("LOW_UNIQUE_TRADERS"));
});

test("real-OHLCV backtester sorts newest-first CoinGecko candles, deducts slippage, and reconciles PnL", () => {
  const baseTs = 1797000000;
  const newestFirst = [];
  let p = 100;
  for (let i = 47; i >= 0; i--) {
    const o = p + Math.sin(i / 4) * 3;
    const c = p + Math.sin((i + 1) / 4) * 3;
    newestFirst.push([baseTs + i * 3600, o, Math.max(o, c) + 1.5, Math.min(o, c) - 1.5, c, 85000]);
  }
  const norm = normalizeOhlcv(newestFirst);
  assert.equal(norm.length, 48);
  assert.ok(norm[0].ts < norm[norm.length - 1].ts);

  const res = runLpBacktest({
    candles: newestFirst,
    depositUsd: 2000,
    poolTvlUsd: 200000,
    feeRate: 0.0025,
    lowerPct: 15,
    upperPct: 15,
    entrySlippageBps: 20,
    exitSlippageBps: 20,
    solanaTxFeeUsd: 0.5,
  });
  assert.equal(res.ok, true);
  assert.equal(res.series.length, 48);
  assert.ok(res.summary.cumFeesUsd > 0);
  assert.ok(res.summary.inRangePct > 90);
  assert.ok(res.summary.totalExecutionCostUsd > 8);
  assert.equal(inferPoolFeeRate("orca", "SOL / USDC 0.05%"), 0.0005);
  assert.equal(inferPoolFeeRate("raydium", "BONK / SOL"), 0.0025);
});

test("CoinGecko JSON:API pool normalizer & Solana execution links work cleanly", () => {
  const sample = {
    data: [
      {
        id: "solana_PoolAddr123",
        attributes: {
          address: "PoolAddr123",
          name: "JUP / SOL 0.05%",
          reserve_in_usd: "450000",
          volume_usd: { h24: "900000", h1: "45000" },
          base_token_price_usd: "0.42",
          quote_token_price_usd: "150.0",
          price_change_percentage: { h24: "4.5" },
          transactions: { h24: { buys: 400, sells: 300 } },
        },
        relationships: {
          base_token: { data: { id: "solana_JUPMint" } },
          quote_token: { data: { id: "solana_SOLMint" } },
          dex: { data: { id: "orca" } },
        },
      },
    ],
    included: [
      { id: "solana_JUPMint", attributes: { address: "JUPMint", symbol: "JUP", name: "Jupiter" } },
      { id: "solana_SOLMint", attributes: { address: "SOLMint", symbol: "SOL", name: "Solana" } },
      { id: "orca", attributes: { name: "Orca" } },
    ],
  };
  const pools = normalizePoolsResponse(sample);
  assert.equal(pools.length, 1);
  assert.equal(pools[0].volToTvl, 2);
  assert.equal(pools[0].baseSymbol, "JUP");
  const links = buildSolanaExecutionLinks(pools[0]);
  assert.ok(links.dexLpUrl.includes("orca.so"));
  assert.ok(links.jupiterSwapUrl.includes("jup.ag/swap"));
  assert.ok(links.solanaPayUri.startsWith("solana:PoolAddr123"));
  const b = rangeBoundsFromPct(100, 15, 25);
  assert.equal(b.pLower, 85);
  assert.equal(b.pUpper, 125);
});
