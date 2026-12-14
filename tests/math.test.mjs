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
import {
  inferPoolFeeRate,
  normalizeOhlcv,
  optimizeRangeFrontier,
  runLpBacktest,
  simulateRebalanceDrag,
} from "../src/math/backtest.js";
import { analyzeTokenizedStockSpreads, CURATED_STRESS_AND_RWA_POOLS } from "../src/math/rwa.js";
import { computeWalletExitSummary } from "../src/math/wallet.js";
import { analyzeTradeExecutionQuality } from "../src/math/execution.js";
import { evaluateMarketAlerts } from "../src/math/alerts.js";
import { normalizePoolsResponse } from "../src/api/coingecko.js";
import { buildSolanaExecutionLinks, USDC_MINT, SOL_MINT } from "../src/api/solana.js";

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
  assert.ok(links.blinkActionUrl.includes("dial.to/?action=solana-action:"));
});

test("optimizeRangeFrontier sweeps all 7 bands with monotonic efficiency and identifies Pareto winners", () => {
  const baseTs = 1797000000;
  const candles = [];
  for (let i = 0; i < 96; i++) {
    const o = 100 * (1 + 0.14 * Math.sin(i / 5));
    const c = 100 * (1 + 0.14 * Math.sin((i + 1) / 5));
    candles.push([baseTs + i * 3600, o, Math.max(o, c) * 1.02, Math.min(o, c) * 0.98, c, 120000]);
  }
  const opt = optimizeRangeFrontier({
    candles,
    depositUsd: 3000,
    poolTvlUsd: 300000,
    feeRate: 0.0025,
    entrySlippageBps: 20,
    exitSlippageBps: 20,
    solanaTxFeeUsd: 0.35,
  });
  assert.equal(opt.ok, true);
  assert.equal(opt.rows.length, 7);
  assert.ok(opt.rows[0].capitalEfficiency > opt.rows[3].capitalEfficiency);
  assert.ok(opt.rows[3].capitalEfficiency > opt.rows[6].capitalEfficiency);
  assert.equal(opt.rows.filter((r) => r.isBestNet).length, 1);
  assert.equal(opt.rows.filter((r) => r.isBestRiskAdj).length, 1);
});

test("simulateRebalanceDrag captures whipsaw rebalance count & slippage friction vs passive range", () => {
  const baseTs = 1797000000;
  const prices = [100, 114, 96, 118, 92, 116, 89, 108, 95, 112, 91, 100];
  const candles = prices.map((p, i) => [
    baseTs + i * 3600,
    i === 0 ? 100 : prices[i - 1],
    Math.max(p, i === 0 ? 100 : prices[i - 1]) * 1.01,
    Math.min(p, i === 0 ? 100 : prices[i - 1]) * 0.99,
    p,
    40000,
  ]);
  const reb = simulateRebalanceDrag({
    candles,
    depositUsd: 2000,
    poolTvlUsd: 250000,
    feeRate: 0.0025,
    rangePct: 10,
    slippageBps: 50,
    solanaTxFeeUsd: 0.35,
  });
  assert.equal(reb.ok, true);
  assert.ok(reb.rebalanceCount >= 4, `Expected >=4 rebalances, got ${reb.rebalanceCount}`);
  assert.ok(reb.rebalanceCostsUsd > 25, `Expected significant rebalance drag, got ${reb.rebalanceCostsUsd}`);

  const fullReb = simulateRebalanceDrag({ candles, depositUsd: 2000, isFullRange: true });
  assert.equal(fullReb.rebalanceCount, 0);
  assert.equal(fullReb.rebalanceCostsUsd, 0);
});

test("backtester accurately models severe crash drawdown (-75%) without survivorship bias", () => {
  const baseTs = 1797000000;
  const crashCandles = [];
  for (let i = 0; i < 60; i++) {
    const p = 1.0 * Math.pow(0.25, i / 59);
    const prev = i === 0 ? 1.0 : 1.0 * Math.pow(0.25, (i - 1) / 59);
    crashCandles.push([baseTs + i * 86400, prev, Math.max(prev, p) * 1.03, Math.min(prev, p) * 0.97, p, 50000]);
  }
  const bt = runLpBacktest({
    candles: crashCandles,
    depositUsd: 2000,
    poolTvlUsd: 500000,
    lowerPct: 20,
    upperPct: 20,
    timeframe: "day",
  });
  assert.equal(bt.ok, true);
  assert.ok(bt.summary.priceChangePct < -70);
  assert.ok(bt.summary.inRangePct < 40);
  assert.ok(bt.summary.lpMaxDrawdownPct > 50);
  assert.ok(bt.summary.netPnlUsd < 0);
});

test("analyzeTokenizedStockSpreads classifies actionable arb vs slippage-eaten vs parity", () => {
  const nvdaSpec = CURATED_STRESS_AND_RWA_POOLS.find((x) => x.ticker === "NVDA");
  const tslaSpec = CURATED_STRESS_AND_RWA_POOLS.find((x) => x.ticker === "TSLA");
  const spySpec = CURATED_STRESS_AND_RWA_POOLS.find((x) => x.ticker === "SPY");

  const spreads = analyzeTokenizedStockSpreads({
    solanaPools: [
      { address: nvdaSpec.address, name: "NVDAx / USDC", dexName: "Raydium CLMM", baseMint: "M_NVDA", basePriceUsd: 130.0, tvlUsd: 2e6, vol24hUsd: 7e5 },
      { address: tslaSpec.address, name: "TSLAx / USDC", dexName: "Raydium CLMM", baseMint: "M_TSLA", basePriceUsd: 350.5, tvlUsd: 1.9e6, vol24hUsd: 2e5 },
      { address: spySpec.address, name: "SPYx / USDC", dexName: "Raydium CLMM", baseMint: "M_SPY", basePriceUsd: 710.0, tvlUsd: 3e5, vol24hUsd: 5e5 },
    ],
    cgTokenizedStocks: [
      { symbol: "nvdab", name: "NVIDIA bStock", current_price: 128.0 },
      { symbol: "tslab", name: "Tesla bStock", current_price: 350.0 },
      { symbol: "spyb", name: "SPY bStock", current_price: 710.1 },
    ],
    jupiterRoundTripBpsByMint: { M_NVDA: 22, M_TSLA: 35, M_SPY: 18 },
    poolFeeBps: 25,
  });

  assert.equal(spreads.length, 3);
  const nvda = spreads.find((x) => x.ticker === "NVDA");
  const tsla = spreads.find((x) => x.ticker === "TSLA");
  const spy = spreads.find((x) => x.ticker === "SPY");

  assert.equal(nvda.signal, "RICH_ARB");
  assert.ok(nvda.spreadBps > 150);
  assert.ok(nvda.netArbEdgeBps > 100);
  assert.equal(tsla.signal, "SLIPPAGE_EATEN");
  assert.ok(tsla.netArbEdgeBps < 0);
  assert.equal(spy.signal, "PARITY");
});

test("computeWalletExitSummary accurately quantifies Paper NAV vs Executable Exit Value & Frozen/Illiquid traps", () => {
  const res = computeWalletExitSummary([
    { mint: USDC_MINT, symbol: "USDC", uiAmount: 1000, spotUsdPrice: 1.0, isFrozen: false, exitSlippageBps: 0 },
    { mint: SOL_MINT, symbol: "SOL", uiAmount: 10, spotUsdPrice: 100.0, isFrozen: false, exitSlippageBps: 15 },
    { mint: "LongTailMint1", symbol: "MEME", uiAmount: 5000, spotUsdPrice: 0.2, isFrozen: false, exitSlippageBps: 800 },
    { mint: "FrozenScamMint", symbol: "RUG", uiAmount: 1000, spotUsdPrice: 0.5, isFrozen: true, exitSlippageBps: null },
  ]);

  assert.ok(Math.abs(res.paperNavUsd - 3500) < 1e-9);
  assert.ok(Math.abs(res.executableNavUsd - 2918.5) < 1e-9);
  assert.ok(Math.abs(res.totalHaircutUsd - 581.5) < 1e-9);
  assert.equal(res.frozenCount, 1);
  assert.equal(res.exitGrade, "SEVERE_ILLIQUIDITY");
  assert.equal(res.worstHolding.symbol, "RUG");
});

test("computeWalletExitSummary grades clean liquid portfolios as INSTITUTIONAL", () => {
  const res = computeWalletExitSummary([
    { mint: USDC_MINT, symbol: "USDC", uiAmount: 5000, spotUsdPrice: 1.0, isFrozen: false, exitSlippageBps: 0 },
    { mint: SOL_MINT, symbol: "SOL", uiAmount: 20, spotUsdPrice: 100.0, isFrozen: false, exitSlippageBps: 8 },
  ]);
  assert.equal(res.exitGrade, "INSTITUTIONAL");
  assert.ok(res.totalHaircutBps < 10);
});

test("PumpSwap & Meteora execution links route to exact venue URLs", () => {
  const pump = buildSolanaExecutionLinks({ address: "PoolP", baseMint: "BaseP", quoteMint: SOL_MINT, dexId: "pumpswap" }, 1000);
  assert.ok(pump.dexLpUrl.includes("swap.pump.fun"));
  const met = buildSolanaExecutionLinks({ address: "PoolM", baseMint: "BaseM", quoteMint: USDC_MINT, dexId: "meteora" }, 2000);
  assert.ok(met.dexLpUrl.includes("app.meteora.ag/dlmm/PoolM"));
});

test("initClmmPosition handles single-sided entry below pLower and above pUpper cleanly", () => {
  const below = initClmmPosition({ depositUsd: 1000, p0: 50, pLower: 80, pUpper: 120 });
  assert.equal(below.y0, 0);
  assert.ok(Math.abs(below.x0 * 50 - 1000) < 1e-9);

  const above = initClmmPosition({ depositUsd: 1000, p0: 150, pLower: 80, pUpper: 120 });
  assert.equal(above.x0, 0);
  assert.ok(Math.abs(above.y0 - 1000) < 1e-9);
});

test("normalizeOhlcv deduplicates timestamps and strips corrupted zero/negative candles", () => {
  const dirty = [
    [1000, 10, 12, 9, 11, 500],
    [1000, 10, 12, 9, 11, 500],
    [2000, 0, 12, 9, 11, 500],
    [3000, 11, 13, 10, 12, -5],
  ];
  const clean = normalizeOhlcv(dirty);
  assert.equal(clean.length, 2);
  assert.equal(clean[0].ts, 1000);
  assert.equal(clean[1].volumeUsd, 0);
});

test("risk engine flags SEVERE_DRAWDOWN & STAGNANT_VOLUME on crashed zombie pools like MELANIA", () => {
  const r = evaluatePositionRisk({
    poolTvlUsd: 6500000,
    depositUsd: 2000,
    inRangePct: 52,
    annualizedVolPct: 95,
    lpMaxDrawdownPct: 50.5,
    volToTvl: 0.0004,
    roundTripSlippageBps: 50,
  });
  const codes = new Set(r.flags.map((f) => f.code));
  assert.ok(codes.has("SEVERE_DRAWDOWN"));
  assert.ok(codes.has("STAGNANT_VOLUME"));
  assert.ok(r.score >= 55, `Expected crashed stagnant pool risk >=55, got ${r.score}`);
});

test("analyzeTokenizedStockSpreads computes multi-issuer median consensus across peer issuers", () => {
  const tslaSpec = CURATED_STRESS_AND_RWA_POOLS.find((x) => x.ticker === "TSLA");
  const out = analyzeTokenizedStockSpreads({
    solanaPools: [
      { address: tslaSpec.address, name: "TSLAx / USDC", dexName: "Raydium CLMM", baseMint: "M_TSLA", basePriceUsd: 354.5, tvlUsd: 1.9e6, vol24hUsd: 2e5 },
    ],
    cgTokenizedStocks: [
      { symbol: "tslab", name: "Tesla bStocks", current_price: 353.0 },
      { symbol: "tslaon", name: "Tesla Ondo", current_price: 353.5 },
      { symbol: "eqtsla", name: "Tesla EQX", current_price: 354.0 },
    ],
    jupiterRoundTripBpsByMint: { M_TSLA: 4.0 },
    poolFeeBps: 25,
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].refIssuerCount, 3);
  assert.ok(Math.abs(out[0].refPrice - 353.5) < 1e-9);
  assert.ok(out[0].refLabel.includes("Median of 3 issuers"));
});

test("analyzeTokenizedStockSpreads falls back seamlessly to live Jupiter Price v3 & equity feed when GeckoTerminal pools are empty", () => {
  const nvdaSpec = CURATED_STRESS_AND_RWA_POOLS.find((x) => x.ticker === "NVDA");
  const out = analyzeTokenizedStockSpreads({
    solanaPools: [],
    cgTokenizedStocks: [{ symbol: "nvdab", name: "NVIDIA bStocks", current_price: 127.5 }],
    jupiterPriceMap: {
      [nvdaSpec.mint]: { usdPrice: 128.1, liquidity: 2100000, stockData: { price: 127.6 } },
    },
    jupiterRoundTripBpsByMint: { [nvdaSpec.mint]: 4.0 },
    poolFeeBps: 25,
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].priceSource, "Jupiter Price v3 Live");
  assert.equal(out[0].underlyingStockPrice, 127.6);
  assert.ok(out[0].spreadBps > 40);
  assert.equal(out[0].signal, "RICH_ARB");
});

test("analyzeTradeExecutionQuality computes exact BUY and SELL slippage signs against OHLCV candle midpoint", () => {
  const ts = 1765684800; // 2025-12-14T04:00:00Z
  const ohlcv = [[ts, 100, 102, 98, 100, 50000]]; // mid = 100.0
  const trades = [
    {
      attributes: {
        kind: "buy",
        volume_in_usd: "1000",
        price_to_in_usd: "101.0", // paid +1% worse than 100 mid -> +100 bps cost, $10 hidden cost
        block_timestamp: new Date((ts + 600) * 1000).toISOString(),
        tx_hash: "txBuy1",
        tx_from_address: "WalletA",
      },
    },
    {
      attributes: {
        kind: "sell",
        volume_in_usd: "1000",
        price_from_in_usd: "99.0", // sold -1% worse than 100 mid -> +100 bps cost, $10 hidden cost
        block_timestamp: new Date((ts + 1200) * 1000).toISOString(),
        tx_hash: "txSell1",
        tx_from_address: "WalletB",
      },
    },
  ];
  const res = analyzeTradeExecutionQuality({ trades, ohlcv });
  assert.equal(res.analyzedCount, 2);
  assert.equal(res.matchedOhlcvCount, 2);
  assert.ok(Math.abs(res.vwasBps - 100) < 1e-6);
  assert.ok(Math.abs(res.totalHiddenCostUsd - 20) < 1e-6);
  assert.equal(res.adverseCount, 2);
});

test("analyzeTradeExecutionQuality flags TOXIC FLOW and isolates walletFilter for per-wallet audits", () => {
  const ts = 1765684800;
  const ohlcv = [[ts, 10, 10, 10, 10, 10000]];
  const trades = [
    {
      attributes: {
        kind: "buy",
        volume_in_usd: "2000",
        price_to_in_usd: "10.35", // +350 bps adverse fill
        block_timestamp: new Date((ts + 100) * 1000).toISOString(),
        tx_hash: "txToxic",
        tx_from_address: "TraderTarget",
      },
    },
    {
      attributes: {
        kind: "buy",
        volume_in_usd: "500",
        price_to_in_usd: "9.98", // -20 bps price improvement
        block_timestamp: new Date((ts + 200) * 1000).toISOString(),
        tx_hash: "txOther",
        tx_from_address: "OtherTrader",
      },
    },
  ];
  const allRes = analyzeTradeExecutionQuality({ trades, ohlcv });
  assert.equal(allRes.grade, "TOXIC FLOW");

  const scoped = analyzeTradeExecutionQuality({ trades, ohlcv, walletFilter: "TraderTarget" });
  assert.equal(scoped.analyzedCount, 1);
  assert.ok(Math.abs(scoped.vwasBps - 350) < 1e-6);
  assert.ok(Math.abs(scoped.totalHiddenCostUsd - 70) < 1e-6);
});

test("analyzeTradeExecutionQuality falls back to VWAP when OHLCV absent and rejects absurd dust spikes", () => {
  const trades = [
    { attributes: { kind: "buy", volume_in_usd: "500", price_to_in_usd: "1.00", block_timestamp: "2026-12-14T05:00:00Z", tx_hash: "t1", tx_from_address: "W1" } },
    { attributes: { kind: "sell", volume_in_usd: "500", price_from_in_usd: "1.00", block_timestamp: "2026-12-14T05:01:00Z", tx_hash: "t2", tx_from_address: "W2" } },
    { attributes: { kind: "buy", volume_in_usd: "1", price_to_in_usd: "99.00", block_timestamp: "2026-12-14T05:02:00Z", tx_hash: "tSpike", tx_from_address: "W3" } },
  ];
  const res = analyzeTradeExecutionQuality({ trades, ohlcv: [] });
  assert.equal(res.analyzedCount, 2);
  assert.equal(res.matchedOhlcvCount, 0);
  assert.equal(res.worstFills[0].refSource, "VWAP");
});

test("evaluateMarketAlerts triggers ACTIONABLE xStocks arb vs WATCH slippage trap and respects thresholds", () => {
  const xRows = [
    { xSymbol: "TSLAx", poolName: "TSLAx / USDC", dexName: "Raydium", refLabel: "3 issuers", spreadBps: 36.0, netArbEdgeBps: 7.5 },
    { xSymbol: "NVDAx", poolName: "NVDAx / USDC", dexName: "Raydium", refLabel: "5 issuers", spreadBps: 18.0, netArbEdgeBps: -11.0 },
    { xSymbol: "SPYx", poolName: "SPYx / USDC", dexName: "Raydium", refLabel: "Wrapped SP500", spreadBps: 4.0, netArbEdgeBps: -23.0 },
  ];
  const res = evaluateMarketAlerts({ xStockRows: xRows, fundingRows: [], spreadThresholdBps: 15 });
  assert.equal(res.totalCount, 2);
  assert.equal(res.alerts[0].asset, "TSLAx / USDC");
  assert.equal(res.alerts[0].severity, "ACTIONABLE");
  assert.equal(res.alerts[1].asset, "NVDAx / USDC");
  assert.equal(res.alerts[1].severity, "WATCH");

  const strict = evaluateMarketAlerts({ xStockRows: xRows, fundingRows: [], spreadThresholdBps: 40 });
  assert.equal(strict.totalCount, 1); // TSLAx still triggers because netArbEdgeBps > 5
});

test("evaluateMarketAlerts detects CRITICAL extreme perpetual funding divergence with OI filter", () => {
  const funding = [
    { market: "Binance", symbol: "SOLUSDT", price: 180, funding_rate: 0.08, open_interest: 50000000 }, // +87.6% ann -> CRITICAL (>= 70%)
    { market: "Bybit", symbol: "DUSTUSDT", price: 0.1, funding_rate: 0.5, open_interest: 5000 }, // ignored (<100k OI)
  ];
  const res = evaluateMarketAlerts({ xStockRows: [], fundingRows: funding, annFundingThresholdPct: 35, minOpenInterestUsd: 100000 });
  assert.equal(res.totalCount, 1);
  assert.equal(res.criticalCount, 1);
  assert.equal(res.alerts[0].category, "FUNDING_DIVERGENCE");
});

test("evaluateMarketAlerts detects cross-venue BTC perpetual basis dispersion while rejecting stale outlier venues", () => {
  const funding = [
    { market: "Binance", symbol: "BTCUSDT", price: 95000, funding_rate: 0.01, open_interest: 9e8 },
    { market: "Bybit", symbol: "BTCUSDT", price: 95150, funding_rate: 0.01, open_interest: 7e8 },
    { market: "OKX", symbol: "BTC-USDT-SWAP", price: 95550, funding_rate: 0.01, open_interest: 6e8 }, // ~57.8 bps above Binance
    { market: "BrokenFeed", symbol: "BTC-USD", price: 47000, funding_rate: 0.01, open_interest: 5e6 }, // >15% stale outlier -> rejected!
  ];
  const res = evaluateMarketAlerts({ xStockRows: [], fundingRows: funding, basisThresholdBps: 40, annFundingThresholdPct: 200 });
  assert.equal(res.totalCount, 1);
  assert.equal(res.alerts[0].category, "VENUE_BASIS");
  assert.ok(!res.alerts[0].venue.includes("BrokenFeed"));
  assert.ok(res.alerts[0].magnitude > 50 && res.alerts[0].magnitude < 80);
});

test("analyzeTradeExecutionQuality handles empty input cleanly without NaN", () => {
  const res = analyzeTradeExecutionQuality({ trades: [], ohlcv: [] });
  assert.equal(res.analyzedCount, 0);
  assert.equal(res.grade, "NO DATA");
  assert.equal(res.totalHiddenCostUsd, 0);
});
