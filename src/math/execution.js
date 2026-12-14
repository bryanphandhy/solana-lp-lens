/**
 * Historical Swap Execution-Quality & Adverse-Selection Report Engine (v3.0).
 *
 * Compares real Solana pool swaps from CoinGecko Onchain `/trades` against the
 * CoinGecko historical OHLCV market midpoint at each swap's exact timestamp
 * (or chronological trade-stream VWAP when outside OHLCV bars) to quantify:
 *   - Per-fill signed execution cost (bps & USD)
 *   - Volume-Weighted Average Execution Slippage (VWAS bps)
 *   - Median & P95 tail slippage (bps)
 *   - Total Hidden Slippage Cost (USD) & Adverse-Selection / Sandwich Candidate Count
 *   - Optional single-wallet filter (`walletFilter`) for Tab 4 Wallet Execution Reports
 */

import { percentile } from "./risk.js";

function normalizeCandles(ohlcv) {
  if (!Array.isArray(ohlcv) || !ohlcv.length) return [];
  const rows = [];
  for (const c of ohlcv) {
    if (Array.isArray(c) && c.length >= 5) {
      const ts = Number(c[0]);
      const o = Number(c[1]);
      const h = Number(c[2]);
      const l = Number(c[3]);
      const cl = Number(c[4]);
      if (ts > 0 && o > 0 && h > 0 && l > 0 && cl > 0) {
        rows.push({ ts, mid: (o + h + l + cl) / 4, close: cl, low: l, high: h });
      }
    } else if (c && typeof c === "object") {
      const ts = Number(c.ts || 0);
      const o = Number(c.open || c.close || 0);
      const h = Number(c.high || c.close || 0);
      const l = Number(c.low || c.close || 0);
      const cl = Number(c.close || 0);
      if (ts > 0 && cl > 0) {
        rows.push({ ts, mid: (o + h + l + cl) / 4, close: cl, low: l, high: h });
      }
    }
  }
  rows.sort((a, b) => a.ts - b.ts);
  return rows;
}

function findMatchingCandle(candles, tradeTsSec, intervalSec) {
  if (!candles.length || !Number.isFinite(tradeTsSec)) return null;
  // Binary search for latest candle with candle.ts <= tradeTsSec
  let lo = 0;
  let hi = candles.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].ts <= tradeTsSec) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (best >= 0 && tradeTsSec - candles[best].ts <= intervalSec * 2.5) {
    return candles[best];
  }
  const next = best + 1;
  if (next < candles.length && Math.abs(candles[next].ts - tradeTsSec) <= intervalSec * 1.5) {
    return candles[next];
  }
  return null;
}

export function analyzeTradeExecutionQuality({
  trades = [],
  ohlcv = [],
  baseMint = "",
  walletFilter = "",
} = {}) {
  const candles = normalizeCandles(ohlcv);
  let intervalSec = 3600;
  if (candles.length >= 2) {
    const diffs = [];
    for (let i = 1; i < Math.min(candles.length, 25); i++) {
      const d = candles[i].ts - candles[i - 1].ts;
      if (d > 0) diffs.push(d);
    }
    if (diffs.length) intervalSec = Math.max(60, percentile(diffs, 50));
  }

  const normalizedMint = String(baseMint || "").trim();
  const wf = String(walletFilter || "").trim();

  // First pass: extract clean trades & compute pool VWAP fallback
  const parsed = [];
  let sumPxVol = 0;
  let sumVolAll = 0;
  for (const raw of trades || []) {
    const a = raw?.attributes || raw || {};
    const kind = String(a.kind || "").toLowerCase();
    if (kind !== "buy" && kind !== "sell") continue;

    const volUsd = Number(a.volume_in_usd || 0);
    if (!(volUsd > 0) || !Number.isFinite(volUsd)) continue;

    let fillPrice = 0;
    if (normalizedMint && a.from_token_address === normalizedMint) {
      fillPrice = Number(a.price_from_in_usd || 0);
    } else if (normalizedMint && a.to_token_address === normalizedMint) {
      fillPrice = Number(a.price_to_in_usd || 0);
    } else {
      fillPrice = Number(kind === "sell" ? a.price_from_in_usd : a.price_to_in_usd);
    }
    if (!(fillPrice > 0) || !Number.isFinite(fillPrice)) continue;

    const tsMs = Date.parse(a.block_timestamp || "");
    const tsSec = Number.isFinite(tsMs) ? Math.floor(tsMs / 1000) : 0;

    sumPxVol += fillPrice * volUsd;
    sumVolAll += volUsd;

    parsed.push({
      txHash: String(a.tx_hash || ""),
      wallet: String(a.tx_from_address || ""),
      side: kind.toUpperCase(),
      volUsd,
      fillPrice,
      tsSec,
      tsIso: a.block_timestamp || "",
    });
  }

  const poolVwap = sumVolAll > 0 ? sumPxVol / sumVolAll : 0;
  const scoped = wf ? parsed.filter((t) => t.wallet === wf) : parsed;

  if (!scoped.length) {
    return {
      analyzedCount: 0,
      matchedOhlcvCount: 0,
      walletFilter: wf,
      totalVolumeUsd: 0,
      vwasBps: 0,
      medianSlippageBps: 0,
      p95SlippageBps: 0,
      totalHiddenCostUsd: 0,
      netExecutionUsd: 0,
      adverseCount: 0,
      grade: "NO DATA",
      worstFills: [],
      series: [],
    };
  }

  const evaluated = [];
  let matchedOhlcvCount = 0;
  let totalVolumeUsd = 0;
  let weightedSlipNumerator = 0;
  let totalHiddenCostUsd = 0;
  let netExecutionUsd = 0;
  let adverseCount = 0;
  const allBps = [];

  for (const t of scoped) {
    const candle = findMatchingCandle(candles, t.tsSec, intervalSec);
    const refPrice = candle ? candle.mid : poolVwap;
    const refSource = candle ? "OHLCV" : "VWAP";
    if (!(refPrice > 0)) continue;
    if (candle) matchedOhlcvCount++;

    // Positive costBps = trader filled WORSE than benchmark market midpoint (hidden slippage cost)
    const rawBps =
      t.side === "BUY"
        ? ((t.fillPrice - refPrice) / refPrice) * 10000
        : ((refPrice - t.fillPrice) / refPrice) * 10000;

    // Filter out clearly corrupted dust/oracle spikes > 3500 bps so metrics remain institutionally honest
    if (!Number.isFinite(rawBps) || Math.abs(rawBps) > 3500) continue;

    const costUsd = (rawBps / 10000) * t.volUsd;
    totalVolumeUsd += t.volUsd;
    weightedSlipNumerator += rawBps * t.volUsd;
    netExecutionUsd += costUsd;
    if (costUsd > 0) totalHiddenCostUsd += costUsd;
    if (rawBps >= 75) adverseCount++;
    allBps.push(rawBps);

    evaluated.push({
      ...t,
      refPrice,
      refSource,
      costBps: rawBps,
      costUsd,
    });
  }

  if (!evaluated.length) {
    return {
      analyzedCount: 0,
      matchedOhlcvCount: 0,
      walletFilter: wf,
      totalVolumeUsd: 0,
      vwasBps: 0,
      medianSlippageBps: 0,
      p95SlippageBps: 0,
      totalHiddenCostUsd: 0,
      netExecutionUsd: 0,
      adverseCount: 0,
      grade: "NO DATA",
      worstFills: [],
      series: [],
    };
  }

  const vwasBps = totalVolumeUsd > 0 ? weightedSlipNumerator / totalVolumeUsd : 0;
  const medianSlippageBps = percentile(allBps, 50);
  const p95SlippageBps = percentile(allBps, 95);

  let grade = "TIGHT";
  if (vwasBps >= 200 || p95SlippageBps >= 350) grade = "TOXIC FLOW";
  else if (vwasBps >= 75 || p95SlippageBps >= 180) grade = "SLIPPAGE LEAK";
  else if (vwasBps >= 25 || p95SlippageBps >= 75) grade = "NORMAL";

  const worstFills = [...evaluated]
    .sort((a, b) => b.costUsd - a.costUsd || b.costBps - a.costBps)
    .slice(0, 8);

  const series = [...evaluated]
    .sort((a, b) => a.tsSec - b.tsSec)
    .slice(-80)
    .map((e) => ({
      ts: e.tsSec,
      side: e.side,
      costBps: e.costBps,
      volUsd: e.volUsd,
    }));

  return {
    analyzedCount: evaluated.length,
    matchedOhlcvCount,
    walletFilter: wf,
    totalVolumeUsd,
    vwasBps,
    medianSlippageBps,
    p95SlippageBps,
    totalHiddenCostUsd,
    netExecutionUsd,
    adverseCount,
    grade,
    worstFills,
    series,
  };
}
