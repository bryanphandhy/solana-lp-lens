/**
 * Solana Tokenized Stocks (xStocks) & RWA Cross-Venue Premium / Discount & Net Arbitrage Engine.
 *
 * Compares live Solana On-Chain DEX pool prices (from CoinGecko Onchain `pools/multi`)
 * against a multi-issuer median consensus of CoinGecko Global Tokenized-Stock peer issuers
 * (`category=tokenized-stock`: bStocks, Ondo, Coinbase, Robinhood, EQX, Wrapped xStock),
 * then subtracts live Jupiter round-trip execution slippage + pool fees to separate true
 * executable arbitrage from slippage traps.
 */

export const CURATED_STRESS_AND_RWA_POOLS = [
  {
    category: "crash",
    tag: "CRASH -72%",
    badgeClass: "bad",
    label: "MELANIA / USDC (Meteora)",
    thesis: "Real 180d survivorship-free crash drawdown (-72%+ from peak) proving why tight CLMM bounds bleed.",
    address: "9DiruRpjnAnzhn6ts5HGLouHtJrT1JGsPbXNYCrFz2ad",
    recommendedTf: "day",
    recommendedLimit: 180,
  },
  {
    category: "crash",
    tag: "HIGH-VOL",
    badgeClass: "warn",
    label: "TRUMP / USDC (Meteora)",
    thesis: "Post-launch hyper-volatility meme pool with violent trend excursions & out-of-range droughts.",
    address: "3C5YE97HADPDxZehYq9Cis8AXr9aNyrUsczKzE1nDbW9",
    recommendedTf: "day",
    recommendedLimit: 180,
  },
  {
    category: "xstock",
    ticker: "NVDA",
    xSymbol: "NVDAx",
    mint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
    refSymbols: ["nvdab", "nvdaon", "nvdac", "nvda", "rnvda", "nvdax"],
    tag: "xSTOCK",
    badgeClass: "cyan",
    label: "NVDAx / USDC (NVIDIA)",
    thesis: "Tokenized NVIDIA equity pool on Raydium CLMM — compare Solana DEX price vs multi-issuer reference.",
    address: "49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6",
    recommendedTf: "hour",
    recommendedLimit: 168,
  },
  {
    category: "xstock",
    ticker: "TSLA",
    xSymbol: "TSLAx",
    mint: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB",
    refSymbols: ["tslab", "tslaon", "eqtsla", "tsla", "tslax"],
    tag: "xSTOCK",
    badgeClass: "cyan",
    label: "TSLAx / USDC (Tesla)",
    thesis: "Tokenized Tesla equity pool on Raydium CLMM — 24/7 Solana liquidity vs peer tokenized equity issuers.",
    address: "8aDaBQkTrS6HVMjyc6EZebgdiaXhLYGriDWKWWp1NpFF",
    recommendedTf: "hour",
    recommendedLimit: 168,
  },
  {
    category: "xstock",
    ticker: "SPY",
    xSymbol: "SPYx",
    mint: "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W",
    refSymbols: ["spyb", "spyon", "wspyx", "spyx"],
    tag: "xETF",
    badgeClass: "cyan",
    label: "SPYx / USDC (S&P 500)",
    thesis: "Tokenized S&P 500 ETF on Raydium CLMM — low-vol benchmark ideal for tight CLMM range concentration.",
    address: "4pCZCVEiYyT4efNdXUdL2tJF8VGMgiMXrZWq6FiNXhRw",
    recommendedTf: "hour",
    recommendedLimit: 168,
  },
];

function medianNum(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Match Solana DEX xStock pools against CoinGecko multi-issuer global tokenized-stock reference quotes
 * and compute signed spread (bps) & net executable arbitrage edge after Jupiter round-trip slippage.
 */
export function analyzeTokenizedStockSpreads({
  solanaPools = [],
  cgTokenizedStocks = [],
  jupiterPriceMap = {},
  jupiterRoundTripBpsByMint = {},
  poolFeeBps = 25,
}) {
  const bySymbol = new Map();
  for (const c of cgTokenizedStocks || []) {
    const sym = String(c?.symbol || "").toLowerCase();
    if (sym && Number(c?.current_price) > 0 && !bySymbol.has(sym)) {
      bySymbol.set(sym, c);
    }
  }

  const xPresets = CURATED_STRESS_AND_RWA_POOLS.filter((p) => p.category === "xstock");
  const poolByAddr = new Map((solanaPools || []).map((p) => [p.address, p]));

  return xPresets
    .map((spec) => {
      const pool = poolByAddr.get(spec.address) || null;
      const mint = pool?.baseMint || spec.mint || "";
      const jupInfo = (mint && jupiterPriceMap?.[mint]) || null;
      const solanaDexPrice =
        pool && pool.basePriceUsd > 0
          ? pool.basePriceUsd
          : Number(jupInfo?.usdPrice || 0);
      if (!(solanaDexPrice > 0)) return null;

      const priceSource = pool && pool.basePriceUsd > 0 ? "CoinGecko Onchain" : "Jupiter Price v3 Live";
      const underlyingStockPrice =
        Number(jupInfo?.stockData?.price) > 0 ? Number(jupInfo.stockData.price) : null;

      const selfSym = spec.xSymbol.toLowerCase();
      const matchedPeers = [];
      let selfQuote = null;
      for (const sym of spec.refSymbols) {
        const c = bySymbol.get(sym);
        if (c && Number(c.current_price) > 0) {
          if (sym === selfSym) selfQuote = c;
          else matchedPeers.push(c);
        }
      }

      const refCoins = matchedPeers.length ? matchedPeers : selfQuote ? [selfQuote] : [];
      let refPrice = medianNum(refCoins.map((c) => Number(c.current_price)));
      let refLabel = !refCoins.length
        ? "Unavailable"
        : refCoins.length === 1
        ? `${refCoins[0].name}`
        : `Median of ${refCoins.length} issuers (${refCoins
            .slice(0, 3)
            .map((c) => c.symbol.toUpperCase())
            .join("/")})`;

      if (!refPrice && underlyingStockPrice) {
        refPrice = underlyingStockPrice;
        refLabel = `Underlying ${spec.ticker} Equity Feed`;
      }

      const spreadBps = refPrice ? ((solanaDexPrice - refPrice) / refPrice) * 10000 : null;
      const rtSlipBps = Number.isFinite(jupiterRoundTripBpsByMint[mint])
        ? Number(jupiterRoundTripBpsByMint[mint])
        : null;
      const totalFrictionBps = (rtSlipBps ?? 0) + poolFeeBps;
      const netArbEdgeBps =
        spreadBps != null && rtSlipBps != null ? Math.abs(spreadBps) - totalFrictionBps : null;

      let signal = "MONITOR";
      if (spreadBps == null) signal = "NO_REF";
      else if (Math.abs(spreadBps) < 10) signal = "PARITY";
      else if (netArbEdgeBps != null && netArbEdgeBps > 5) {
        signal = spreadBps > 0 ? "RICH_ARB" : "DISCOUNT_ARB";
      } else if (netArbEdgeBps != null && netArbEdgeBps <= 5) {
        signal = "SLIPPAGE_EATEN";
      } else {
        signal = spreadBps > 0 ? "PREMIUM" : "DISCOUNT";
      }

      return {
        ticker: spec.ticker,
        xSymbol: spec.xSymbol,
        poolAddress: pool?.address || spec.address,
        poolName: pool?.name || `${spec.xSymbol} / USDC`,
        dexName: pool?.dexName || "Raydium (CLMM)",
        priceSource,
        baseMint: mint,
        solanaDexPrice,
        refPrice,
        underlyingStockPrice,
        refIssuerCount: refCoins.length,
        refLabel,
        spreadBps,
        rtSlipBps,
        poolFeeBps,
        netArbEdgeBps,
        signal,
        tvlUsd: pool?.tvlUsd || Number(jupInfo?.liquidity || 0),
        vol24hUsd: pool?.vol24hUsd || 0,
        pool,
      };
    })
    .filter(Boolean);
}
