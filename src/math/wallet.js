/**
 * Solana Wallet Exit-Liquidity & Hidden Slippage Risk Analytics (Pure Deterministic Engine).
 *
 * Quantifies the gap between "Paper Portfolio NAV" (spot price * balance) and
 * "True Executable Exit Value" (realizable USDC after live Jupiter Swap v1 price impact).
 */

export const STABLE_MINTS = new Set([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo",
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA",
]);

export function computeWalletExitSummary(holdings = []) {
  let paperNavUsd = 0;
  let executableNavUsd = 0;
  let frozenCount = 0;
  let illiquidCount = 0;
  let worstHolding = null;

  const enriched = (holdings || [])
    .map((h) => {
      const amt = Math.max(0, Number(h.uiAmount) || 0);
      const px = Math.max(0, Number(h.spotUsdPrice) || 0);
      const paperUsd = amt * px;
      const isStable = STABLE_MINTS.has(h.mint);
      const isFrozen = Boolean(h.isFrozen);
      if (isFrozen) frozenCount++;

      let slipBps = isStable ? 0 : h.exitSlippageBps;
      let execUsd = paperUsd;
      let liquidityStatus = "LIQUID";

      if (isFrozen) {
        execUsd = 0;
        slipBps = 10000;
        liquidityStatus = "FROZEN";
        illiquidCount++;
      } else if (isStable) {
        execUsd = paperUsd;
        slipBps = 0;
        liquidityStatus = "STABLE";
      } else if (slipBps == null || !Number.isFinite(Number(slipBps))) {
        execUsd = 0;
        liquidityStatus = paperUsd > 1 ? "NO_ROUTE" : "DUST";
        if (paperUsd > 1) illiquidCount++;
      } else {
        const clamped = Math.max(0, Math.min(10000, Number(slipBps)));
        slipBps = clamped;
        execUsd = paperUsd * (1 - clamped / 10000);
        if (clamped >= 300) {
          liquidityStatus = "THIN_EXIT";
          illiquidCount++;
        } else if (clamped >= 75) {
          liquidityStatus = "ELEVATED";
        }
      }

      const haircutUsd = Math.max(0, paperUsd - execUsd);
      paperNavUsd += paperUsd;
      executableNavUsd += execUsd;

      const row = {
        ...h,
        paperUsd,
        executableUsd: execUsd,
        haircutUsd,
        exitSlippageBps: slipBps,
        liquidityStatus,
      };
      if (!worstHolding || row.haircutUsd > worstHolding.haircutUsd) {
        worstHolding = row;
      }
      return row;
    })
    .sort((a, b) => b.paperUsd - a.paperUsd);

  const totalHaircutUsd = Math.max(0, paperNavUsd - executableNavUsd);
  const totalHaircutBps = paperNavUsd > 0 ? (totalHaircutUsd / paperNavUsd) * 10000 : 0;

  let exitGrade = "INSTITUTIONAL";
  if (totalHaircutBps >= 500 || frozenCount > 0) exitGrade = "SEVERE_ILLIQUIDITY";
  else if (totalHaircutBps >= 150 || illiquidCount > 0) exitGrade = "ELEVATED_EXIT_RISK";
  else if (totalHaircutBps >= 40) exitGrade = "MODERATE_FRICTION";

  return {
    holdingsCount: enriched.length,
    paperNavUsd,
    executableNavUsd,
    totalHaircutUsd,
    totalHaircutBps,
    frozenCount,
    illiquidCount,
    exitGrade,
    worstHolding: worstHolding && worstHolding.haircutUsd > 0 ? worstHolding : null,
    holdings: enriched,
  };
}
