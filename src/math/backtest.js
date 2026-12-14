/**
 * Real-OHLCV Solana Concentrated LP Backtester (Zero Survivorship Bias).
 */
import { candleInRangeFraction, evaluateClmmAtPrice, initClmmPosition } from "./clmm.js";
import { computeMaxDrawdownPct, computeReturnRiskMetrics, evaluatePositionRisk } from "./risk.js";

export function inferPoolFeeRate(dexId = "", poolName = "") {
  const m = String(poolName || "").match(/(\d+(?:\.\d+)?)\s*%/);
  if (m) {
    const pct = Number(m[1]);
    if (pct >= 0.005 && pct <= 5.0) return pct / 100;
  }
  const d = String(dexId || "").toLowerCase();
  if (d.includes("orca") || d.includes("whirlpool")) return 0.003;
  if (d.includes("meteora")) return 0.002;
  if (d.includes("pumpswap") || d.includes("pump")) return 0.0025;
  if (d.includes("raydium")) return 0.0025;
  return 0.0025;
}

export function normalizeOhlcv(rawList) {
  if (!Array.isArray(rawList)) return [];
  const cleaned = [];
  for (const row of rawList) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const ts = Number(row[0]);
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volumeUsd = Math.max(0, Number(row[5]) || 0);
    if (ts > 0 && open > 0 && high > 0 && low > 0 && close > 0) {
      cleaned.push({ ts, open, high, low, close, volumeUsd });
    }
  }
  cleaned.sort((a, b) => a.ts - b.ts);
  const dedup = [];
  for (const c of cleaned) {
    if (!dedup.length || dedup[dedup.length - 1].ts !== c.ts) dedup.push(c);
  }
  return dedup;
}

export function runLpBacktest({
  candles,
  depositUsd = 2000,
  poolTvlUsd = 250000,
  feeRate = 0.0025,
  lowerPct = 20,
  upperPct = 20,
  isFullRange = false,
  entrySlippageBps = 25,
  exitSlippageBps = 25,
  solanaTxFeeUsd = 0.35,
  timeframe = "hour",
  tokenAudit = null,
  tradeFlow = null,
}) {
  const norm = normalizeOhlcv(candles);
  if (norm.length < 2) {
    return {
      ok: false,
      error: "Need at least 2 valid OHLCV candles from CoinGecko to run backtest.",
    };
  }

  const p0 = norm[0].open;
  const pLower = isFullRange ? 0 : Math.max(p0 * 1e-6, p0 * (1 - Math.abs(lowerPct) / 100));
  const pUpper = isFullRange ? Infinity : p0 * (1 + Math.abs(upperPct) / 100);

  const pos = initClmmPosition({ depositUsd, p0, pLower, pUpper, isFullRange });

  const effectiveTvl = Math.max(poolTvlUsd || 0, depositUsd * 2, 1000);
  const rawPoolShare = depositUsd / (effectiveTvl + depositUsd);
  const activeShareBoost = isFullRange ? 1.0 : Math.min(3.5, Math.sqrt(pos.capitalEfficiency));
  const effectiveFeeShare = Math.min(0.85, rawPoolShare * activeShareBoost);

  const entrySlippageUsd = (depositUsd * Math.max(0, entrySlippageBps)) / 10000;
  let cumFeesUsd = 0;
  let inRangeSum = 0;
  let totalVolumeUsd = 0;

  const series = [];
  const lpEquityArr = [];
  const closes = [];

  for (let i = 0; i < norm.length; i++) {
    const c = norm[i];
    closes.push(c.close);
    totalVolumeUsd += c.volumeUsd;
    const frac = candleInRangeFraction(c.low, c.high, pLower, pUpper, isFullRange);
    inRangeSum += frac;

    const candleFeeUsd = c.volumeUsd * feeRate * frac * effectiveFeeShare;
    cumFeesUsd += candleFeeUsd;

    const ev = evaluateClmmAtPrice(pos, c.close);
    const estExitSlip = (ev.lpValueUsd * Math.max(0, exitSlippageBps)) / 10000;
    const netEquityUsd = ev.lpValueUsd + cumFeesUsd - entrySlippageUsd - estExitSlip - solanaTxFeeUsd;
    lpEquityArr.push(netEquityUsd);

    series.push({
      ts: c.ts,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volumeUsd: c.volumeUsd,
      inRangeFrac: frac,
      candleFeeUsd,
      cumFeesUsd,
      lpNoFeesUsd: ev.lpValueUsd,
      lpNetUsd: netEquityUsd,
      hodlUsd: ev.hodlValueUsd,
      hodl5050Usd: ev.hodl5050Usd,
      ilUsd: ev.ilUsd,
      ilPct: ev.ilPct,
    });
  }

  const last = series[series.length - 1];
  const exitSlippageUsd = (last.lpNoFeesUsd * Math.max(0, exitSlippageBps)) / 10000;
  const totalExecutionCostUsd = entrySlippageUsd + exitSlippageUsd + solanaTxFeeUsd;
  const elapsedHours = Math.max(1, (norm[norm.length - 1].ts - norm[0].ts) / 3600);
  const elapsedDays = elapsedHours / 24;

  const netPnlUsd = last.lpNetUsd - depositUsd;
  const netPnlPct = (netPnlUsd / depositUsd) * 100;
  const hodlPnlUsd = last.hodlUsd - depositUsd;
  const hodlPnlPct = (hodlPnlUsd / depositUsd) * 100;
  const alphaVsHodlUsd = last.lpNetUsd - last.hodlUsd;
  const alphaVsHodlPct = (alphaVsHodlUsd / depositUsd) * 100;

  const grossFeeAprPct = (cumFeesUsd / depositUsd) * (365 / elapsedDays) * 100;
  const netAnnualizedAprPct = (netPnlUsd / depositUsd) * (365 / elapsedDays) * 100;
  const inRangePct = (inRangeSum / norm.length) * 100;

  const periodsPerYear = timeframe === "day" ? 365 : 8760;
  const marketRisk = computeReturnRiskMetrics(closes, periodsPerYear);
  const lpMaxDrawdownPct = computeMaxDrawdownPct(lpEquityArr);
  const roundTripSlippageBps = Math.max(0, entrySlippageBps) + Math.max(0, exitSlippageBps);

  const risk = evaluatePositionRisk({
    poolTvlUsd: effectiveTvl,
    depositUsd,
    inRangePct,
    annualizedVolPct: marketRisk.annualizedVolPct,
    roundTripSlippageBps,
    tokenAudit,
    tradeFlow,
  });

  const avgDailyFeesUsd = cumFeesUsd / Math.max(0.05, elapsedDays);
  const breakEvenDaysForCosts = avgDailyFeesUsd > 0 ? totalExecutionCostUsd / avgDailyFeesUsd : null;

  return {
    ok: true,
    position: pos,
    assumptions: {
      depositUsd,
      poolTvlUsd: effectiveTvl,
      feeRate,
      feeTierPct: feeRate * 100,
      effectiveFeeSharePct: effectiveFeeShare * 100,
      activeShareBoost,
      entrySlippageBps,
      exitSlippageBps,
      solanaTxFeeUsd,
      candlesCount: norm.length,
      elapsedDays,
      timeframe,
    },
    summary: {
      entryPrice: p0,
      exitPrice: last.close,
      priceChangePct: ((last.close - p0) / p0) * 100,
      pLower,
      pUpper,
      inRangePct,
      totalPoolVolumeUsd: totalVolumeUsd,
      cumFeesUsd,
      ilUsd: last.ilUsd,
      ilPct: last.ilPct,
      totalExecutionCostUsd,
      finalLpNetUsd: last.lpNetUsd,
      finalHodlUsd: last.hodlUsd,
      netPnlUsd,
      netPnlPct,
      hodlPnlUsd,
      hodlPnlPct,
      alphaVsHodlUsd,
      alphaVsHodlPct,
      grossFeeAprPct,
      netAnnualizedAprPct,
      lpMaxDrawdownPct,
      breakEvenDaysForCosts,
    },
    marketRisk,
    risk,
    series,
  };
}
