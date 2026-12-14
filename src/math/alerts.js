/**
 * Live Divergence & Tokenized-Asset Spread Alert Engine (v3.0).
 *
 * Implements CoinGecko Long Tail Track monitoring alerts:
 *   1. Solana Tokenized Stocks (xStocks) Premium/Discount & Actionable Arb Alerts
 *   2. CoinGecko Perpetual Annualized Funding Divergence Alerts
 *   3. Cross-Venue Perpetual Mark Basis Dispersion Alerts (BTC / ETH / SOL)
 */

function medianNum(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function canonicalMajorBase(symbol) {
  const s = String(symbol || "").toUpperCase();
  if (/^(BTC|XBT)([\-_/]?)(USDT|USD|USDC|PERP)/.test(s)) return "BTC";
  if (/^ETH([\-_/]?)(USDT|USD|USDC|PERP)/.test(s)) return "ETH";
  if (/^SOL([\-_/]?)(USDT|USD|USDC|PERP)/.test(s)) return "SOL";
  return null;
}

export function evaluateMarketAlerts({
  xStockRows = [],
  fundingRows = [],
  spreadThresholdBps = 15,
  annFundingThresholdPct = 35,
  basisThresholdBps = 40,
  minOpenInterestUsd = 100000,
} = {}) {
  const alerts = [];
  const spThresh = Math.max(1, Number(spreadThresholdBps) || 15);
  const frThresh = Math.max(5, Number(annFundingThresholdPct) || 35);
  const basThresh = Math.max(5, Number(basisThresholdBps) || 40);
  const minOi = Math.max(0, Number(minOpenInterestUsd) || 100000);

  // 1. Solana xStocks Spread & Actionable Net Arb Alerts
  for (const row of xStockRows || []) {
    if (row?.spreadBps == null || !Number.isFinite(row.spreadBps)) continue;
    const absSpread = Math.abs(row.spreadBps);
    const netEdge = row.netArbEdgeBps;
    if (absSpread >= spThresh || (netEdge != null && netEdge > 5)) {
      const actionable = netEdge != null && netEdge > 5;
      const dir = row.spreadBps > 0 ? "PREMIUM" : "DISCOUNT";
      alerts.push({
        id: `xstock:${row.xSymbol}`,
        category: "xSTOCK_SPREAD",
        severity: actionable ? "ACTIONABLE" : "WATCH",
        asset: row.poolName || row.xSymbol,
        venue: row.dexName || "Solana DEX",
        metricLabel: `${row.spreadBps >= 0 ? "+" : ""}${row.spreadBps.toFixed(1)} bps ${dir}`,
        netEdgeLabel:
          netEdge != null ? `Net ${netEdge >= 0 ? "+" : ""}${netEdge.toFixed(1)} bps after Jup slip` : "Pending slip quote",
        magnitude: actionable ? 1000 + netEdge : absSpread,
        summary: actionable
          ? `${row.xSymbol} trades at ${dir.toLowerCase()} vs ${row.refLabel} with +${netEdge.toFixed(1)} bps net executable arb edge after Jupiter $2.5k RT slippage & 25 bps fee.`
          : `${row.xSymbol} spread (${absSpread.toFixed(1)} bps) exceeds your ${spThresh} bps alert, but Jupiter round-trip slippage + pool fee consumes the edge.`,
        actionHint: actionable
          ? row.spreadBps > 0
            ? "Sell xStock on Solana / hedge peer issuer"
            : "Buy discounted xStock on Solana / hedge peer"
          : "Hold fire — slippage trap",
      });
    }
  }

  // 2. Perpetual Annualized Funding Divergence Alerts
  const cleanDerivs = (fundingRows || []).filter(
    (d) => Number(d?.open_interest || 0) >= minOi && d?.funding_rate != null && Number.isFinite(Number(d.funding_rate))
  );
  const seenFunding = new Set();
  for (const d of cleanDerivs) {
    const fr = Number(d.funding_rate);
    const annPct = fr * 3 * 365;
    if (Math.abs(annPct) >= frThresh) {
      const key = `${d.market}:${d.symbol}`;
      if (seenFunding.has(key)) continue;
      seenFunding.add(key);
      const isPos = annPct > 0;
      alerts.push({
        id: `funding:${key}`,
        category: "FUNDING_DIVERGENCE",
        severity: Math.abs(annPct) >= frThresh * 2 ? "CRITICAL" : "ACTIONABLE",
        asset: String(d.symbol || "PERP"),
        venue: String(d.market || "Derivatives"),
        metricLabel: `${annPct >= 0 ? "+" : ""}${annPct.toFixed(1)}% ann.`,
        netEdgeLabel: `8h ${fr >= 0 ? "+" : ""}${fr.toFixed(4)}% · OI $${(Number(d.open_interest) / 1e6).toFixed(2)}M`,
        magnitude: Math.abs(annPct),
        summary: isPos
          ? `Crowded longs on ${d.market} (${d.symbol}) paying +${annPct.toFixed(1)}% annualized funding — cash-and-carry short-perp / long-spot yield.`
          : `Crowded shorts on ${d.market} (${d.symbol}) paying ${annPct.toFixed(1)}% annualized — reverse carry / squeeze watch.`,
        actionHint: isPos ? "Long Spot / Short Perp Carry" : "Squeeze Watch / Reverse Carry",
      });
    }
  }

  // 3. Cross-Venue Perpetual Mark Basis Dispersion (BTC / ETH / SOL)
  const majorGroups = { BTC: [], ETH: [], SOL: [] };
  for (const d of cleanDerivs) {
    const oi = Number(d.open_interest || 0);
    const price = Number(d.price || 0);
    if (oi < Math.max(250000, minOi) || !(price > 0)) continue;
    const base = canonicalMajorBase(d.symbol);
    if (base) {
      majorGroups[base].push({ market: d.market, symbol: d.symbol, price, oi });
    }
  }

  for (const [base, entries] of Object.entries(majorGroups)) {
    if (entries.length < 3) continue;
    const med = medianNum(entries.map((e) => e.price));
    if (!med || med <= 0) continue;
    // Reject obvious broken/stale exchange quotes (>15% away from cross-venue median)
    const sane = entries.filter((e) => Math.abs(e.price - med) / med <= 0.15);
    if (sane.length < 2) continue;
    sane.sort((a, b) => a.price - b.price);
    const lo = sane[0];
    const hi = sane[sane.length - 1];
    const dispBps = ((hi.price - lo.price) / med) * 10000;
    if (dispBps >= basThresh && lo.market !== hi.market) {
      alerts.push({
        id: `basis:${base}`,
        category: "VENUE_BASIS",
        severity: dispBps >= basThresh * 2 ? "ACTIONABLE" : "WATCH",
        asset: `${base}-PERP Basis`,
        venue: `${lo.market} vs ${hi.market}`,
        metricLabel: `${dispBps.toFixed(1)} bps spread`,
        netEdgeLabel: `$${lo.price.toLocaleString("en-US", { maximumFractionDigits: 2 })} → $${hi.price.toLocaleString("en-US", { maximumFractionDigits: 2 })}`,
        magnitude: dispBps,
        summary: `${base} perp mark price diverges by ${dispBps.toFixed(1)} bps across ${sane.length} venues (low on ${lo.market}, high on ${hi.market}).`,
        actionHint: `Monitor ${base} cross-venue basis convergence`,
      });
    }
  }

  const sevRank = { CRITICAL: 0, ACTIONABLE: 1, WATCH: 2 };
  alerts.sort((a, b) => (sevRank[a.severity] ?? 9) - (sevRank[b.severity] ?? 9) || b.magnitude - a.magnitude);

  return {
    totalCount: alerts.length,
    criticalCount: alerts.filter((a) => a.severity === "CRITICAL").length,
    actionableCount: alerts.filter((a) => a.severity === "ACTIONABLE").length,
    watchCount: alerts.filter((a) => a.severity === "WATCH").length,
    alerts: alerts.slice(0, 12),
    thresholds: {
      spreadThresholdBps: spThresh,
      annFundingThresholdPct: frThresh,
      basisThresholdBps: basThresh,
    },
  };
}
