/**
 * Quantitative Risk, Volatility, Drawdown, VaR/CVaR, Trade-Flow & Rug-Risk Scoring Engine.
 * Designed for transparent risk visibility on Solana long-tail DEX pools.
 */

export function computeLogReturns(closes) {
  const rets = [];
  for (let i = 1; i < closes.length; i++) {
    const prev = closes[i - 1];
    const curr = closes[i];
    if (prev > 0 && curr > 0) {
      rets.push(Math.log(curr / prev));
    }
  }
  return rets;
}

export function mean(arr) {
  if (!arr.length) return 0;
  let s = 0;
  for (const x of arr) s += x;
  return s / arr.length;
}

export function stddev(arr) {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  let ss = 0;
  for (const x of arr) ss += (x - m) ** 2;
  return Math.sqrt(ss / (arr.length - 1));
}

export function percentile(arr, p) {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(sorted.length - 1, (p / 100) * (sorted.length - 1)));
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

export function computeMaxDrawdownPct(equityCurve) {
  if (!equityCurve.length) return 0;
  let peak = equityCurve[0];
  let maxDd = 0;
  for (const val of equityCurve) {
    if (val > peak) peak = val;
    if (peak > 0) {
      const dd = ((peak - val) / peak) * 100;
      if (dd > maxDd) maxDd = dd;
    }
  }
  return maxDd;
}

export function computeReturnRiskMetrics(closes, periodsPerYear = 8760) {
  const rets = computeLogReturns(closes);
  if (rets.length < 2) {
    return {
      sampleSize: rets.length,
      annualizedVolPct: 0,
      periodVolPct: 0,
      var95Pct: 0,
      cvar95Pct: 0,
      sharpe: 0,
      sortino: 0,
      maxPriceDrawdownPct: computeMaxDrawdownPct(closes),
    };
  }
  const mu = mean(rets);
  const sd = stddev(rets);
  const annVol = sd * Math.sqrt(periodsPerYear) * 100;

  const sorted = [...rets].sort((a, b) => a - b);
  const tailCount = Math.max(1, Math.floor(sorted.length * 0.05));
  const var95 = Math.max(0, -percentile(rets, 5) * 100);
  const cvar95 = Math.max(0, -mean(sorted.slice(0, tailCount)) * 100);

  const negRets = rets.filter((r) => r < 0);
  const downDev = negRets.length > 1 ? Math.sqrt(mean(negRets.map((r) => r * r))) : sd;

  const sharpe = sd > 1e-12 ? (mu / sd) * Math.sqrt(periodsPerYear) : 0;
  const sortino = downDev > 1e-12 ? (mu / downDev) * Math.sqrt(periodsPerYear) : 0;

  return {
    sampleSize: rets.length,
    annualizedVolPct: annVol,
    periodVolPct: sd * 100,
    var95Pct: var95,
    cvar95Pct: cvar95,
    sharpe,
    sortino,
    maxPriceDrawdownPct: computeMaxDrawdownPct(closes),
  };
}

export function analyzeTradeFlow(trades) {
  if (!Array.isArray(trades) || !trades.length) {
    return {
      count: 0,
      buyCount: 0,
      sellCount: 0,
      buyVolumeUsd: 0,
      sellVolumeUsd: 0,
      totalVolumeUsd: 0,
      buyPressurePct: 50,
      medianTradeUsd: 0,
      p95TradeUsd: 0,
      whaleSkewRatio: 1,
      uniqueWallets: 0,
      washSuspectFlag: false,
    };
  }

  let buyCount = 0;
  let sellCount = 0;
  let buyVol = 0;
  let sellVol = 0;
  const sizes = [];
  const wallets = new Set();

  for (const t of trades) {
    const a = t?.attributes || t || {};
    const kind = String(a.kind || "").toLowerCase();
    const vol = Number(a.volume_in_usd || 0);
    if (vol > 0 && Number.isFinite(vol)) sizes.push(vol);
    if (kind === "buy") {
      buyCount++;
      buyVol += vol;
    } else if (kind === "sell") {
      sellCount++;
      sellVol += vol;
    }
    if (a.tx_from_address) wallets.add(a.tx_from_address);
  }

  const totalVol = buyVol + sellVol;
  const med = percentile(sizes, 50);
  const p95 = percentile(sizes, 95);
  const whaleSkew = med > 0 ? p95 / med : 1;
  const uniqueWallets = wallets.size;
  const washSuspectFlag = trades.length >= 25 && uniqueWallets > 0 && uniqueWallets / trades.length < 0.22;

  return {
    count: trades.length,
    buyCount,
    sellCount,
    buyVolumeUsd: buyVol,
    sellVolumeUsd: sellVol,
    totalVolumeUsd: totalVol,
    buyPressurePct: totalVol > 0 ? (buyVol / totalVol) * 100 : 50,
    medianTradeUsd: med,
    p95TradeUsd: p95,
    whaleSkewRatio: whaleSkew,
    uniqueWallets,
    washSuspectFlag,
  };
}

export function evaluatePositionRisk({
  poolTvlUsd = 0,
  depositUsd = 1000,
  inRangePct = 100,
  annualizedVolPct = 0,
  lpMaxDrawdownPct = 0,
  volToTvl = null,
  roundTripSlippageBps = null,
  tokenAudit = null,
  tradeFlow = null,
}) {
  let score = 10;
  const flags = [];

  if (poolTvlUsd < 25000) {
    score += 24;
    flags.push({ severity: "HIGH", code: "MICRO_TVL", text: `Pool TVL is very thin ($${Math.round(poolTvlUsd).toLocaleString()}); high rug/slippage risk.` });
  } else if (poolTvlUsd < 150000) {
    score += 12;
    flags.push({ severity: "MED", code: "LOW_TVL", text: `Pool TVL ($${Math.round(poolTvlUsd).toLocaleString()}) is modest for institutional sizing.` });
  }

  if (poolTvlUsd > 0 && depositUsd / poolTvlUsd > 0.05) {
    score += 15;
    flags.push({ severity: "HIGH", code: "OVERSIZED_SHARE", text: `Position is ${((depositUsd / poolTvlUsd) * 100).toFixed(1)}% of pool TVL — exit slippage will dominate returns.` });
  }

  if (inRangePct < 45) {
    score += 18;
    flags.push({ severity: "HIGH", code: "EXTREME_RANGE_OUTAGE", text: `Range stayed active only ${inRangePct.toFixed(1)}% of historical candles; widen bounds to avoid earning $0 fees.` });
  } else if (inRangePct < 75) {
    score += 8;
    flags.push({ severity: "MED", code: "MODERATE_OUT_OF_RANGE", text: `Position was out of range ${(100 - inRangePct).toFixed(1)}% of the backtest window.` });
  }

  if (annualizedVolPct > 220) {
    score += 18;
    flags.push({ severity: "HIGH", code: "EXTREME_VOLATILITY", text: `Realized annualized volatility is ${annualizedVolPct.toFixed(0)}%; tight CLMM ranges suffer severe IL.` });
  } else if (annualizedVolPct > 110) {
    score += 9;
    flags.push({ severity: "MED", code: "HIGH_VOLATILITY", text: `Elevated realized volatility (${annualizedVolPct.toFixed(0)}% ann.).` });
  }

  if (typeof lpMaxDrawdownPct === "number" && lpMaxDrawdownPct >= 40) {
    score += 24;
    flags.push({ severity: "HIGH", code: "SEVERE_DRAWDOWN", text: `LP position experienced -${lpMaxDrawdownPct.toFixed(1)}% historical drawdown on real CoinGecko OHLCV — high capital impairment risk.` });
  } else if (typeof lpMaxDrawdownPct === "number" && lpMaxDrawdownPct >= 22) {
    score += 12;
    flags.push({ severity: "MED", code: "ELEVATED_DRAWDOWN", text: `Historical LP drawdown reached -${lpMaxDrawdownPct.toFixed(1)}% over the tested window.` });
  }

  if (typeof volToTvl === "number" && volToTvl < 0.02) {
    score += 14;
    flags.push({ severity: "MED", code: "STAGNANT_VOLUME", text: `24h Vol/TVL ratio is near zero (${volToTvl.toFixed(3)}x) — fee yield is insufficient to offset impermanent loss.` });
  }

  if (typeof roundTripSlippageBps === "number" && roundTripSlippageBps > 150) {
    score += 14;
    flags.push({ severity: "HIGH", code: "HIGH_EXEC_SLIPPAGE", text: `Live Jupiter round-trip price impact is ${roundTripSlippageBps.toFixed(0)} bps (${(roundTripSlippageBps / 100).toFixed(2)}%).` });
  }

  if (tokenAudit) {
    if (tokenAudit.mintAuthorityDisabled === false) {
      score += 20;
      flags.push({ severity: "HIGH", code: "MINT_AUTHORITY_ACTIVE", text: "On-chain Solana Mint Authority is still ENABLED (unlimited supply inflation risk)." });
    }
    if (tokenAudit.freezeAuthorityDisabled === false) {
      score += 15;
      flags.push({ severity: "HIGH", code: "FREEZE_AUTHORITY_ACTIVE", text: "On-chain Solana Freeze Authority is ENABLED (token accounts can be frozen)." });
    }
    if (typeof tokenAudit.topHoldersPercentage === "number" && tokenAudit.topHoldersPercentage > 35) {
      score += 12;
      flags.push({ severity: "MED", code: "TOP_HOLDER_CONCENTRATION", text: `Top holders control ${tokenAudit.topHoldersPercentage.toFixed(1)}% of supply.` });
    }
  }

  if (tradeFlow?.washSuspectFlag) {
    score += 14;
    flags.push({ severity: "HIGH", code: "LOW_UNIQUE_TRADERS", text: `Only ${tradeFlow.uniqueWallets} unique wallets across ${tradeFlow.count} recent swaps — possible wash volume inflating APR.` });
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  const grade = score <= 30 ? "LOW RISK" : score <= 60 ? "MODERATE" : score <= 80 ? "HIGH RISK" : "EXTREME";
  return { score, grade, flags };
}
