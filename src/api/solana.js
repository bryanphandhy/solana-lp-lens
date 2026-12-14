/**
 * Live Solana Execution Quality (Jupiter Swap v1 Quote), On-Chain Token Security Audit
 * (Jupiter Tokens v2), Live Wallet Holdings & Exit-Liquidity Scanner (Jupiter Ultra Balances
 * + Jupiter Price v3 + Solana PublicNode Mainnet RPC), Wallet Standard Connection,
 * and Solana Actions / Blink + DEX Execution Links.
 */
import { STABLE_MINTS, computeWalletExitSummary } from "../math/wallet.js";

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const PUBLIC_SOLANA_RPC = "https://solana-rpc.publicnode.com";

const _auditCache = new Map();
const _slipCache = new Map();

export async function fetchSolanaTokenAudit(mintAddress) {
  const m = String(mintAddress || "").trim();
  if (!m) return null;
  if (_auditCache.has(m)) return _auditCache.get(m);

  const url = `https://lite-api.jup.ag/tokens/v2/search?query=${encodeURIComponent(m)}`;
  const resp = await fetch(url, { headers: { Accept: "application/json" } });
  if (!resp.ok) throw new Error(`Jupiter token audit HTTP ${resp.status}`);
  const arr = await resp.json();
  const tok = Array.isArray(arr) ? arr.find((x) => x.id === m) || arr[0] : null;
  if (!tok) return null;

  const aud = tok.audit || {};
  const result = {
    mint: tok.id,
    name: tok.name,
    symbol: tok.symbol,
    decimals: Number(tok.decimals ?? 6),
    icon: tok.icon || "",
    isVerified: Boolean(tok.isVerified),
    holderCount: Number(tok.holderCount || 0),
    organicScore: typeof tok.organicScore === "number" ? tok.organicScore : null,
    organicScoreLabel: tok.organicScoreLabel || "",
    mintAuthorityDisabled:
      typeof aud.mintAuthorityDisabled === "boolean" ? aud.mintAuthorityDisabled : null,
    freezeAuthorityDisabled:
      typeof aud.freezeAuthorityDisabled === "boolean" ? aud.freezeAuthorityDisabled : null,
    topHoldersPercentage:
      typeof aud.topHoldersPercentage === "number" ? aud.topHoldersPercentage : null,
    devBalancePercentage:
      typeof aud.devBalancePercentage === "number" ? aud.devBalancePercentage : null,
    liquidityUsd: Number(tok.liquidity || 0),
    mcapUsd: Number(tok.mcap || 0),
    usdPrice: Number(tok.usdPrice || 0),
  };
  _auditCache.set(m, result);
  return result;
}

export async function fetchJupiterSlippageCurve(targetMint, ticketSizesUsd = [250, 1000, 5000, 25000]) {
  const mint = String(targetMint || "").trim();
  if (!mint || mint === USDC_MINT) {
    return {
      ok: true,
      mint,
      points: ticketSizesUsd.map((usd) => ({
        usd,
        priceImpactBps: 0,
        routeLabels: ["Stablecoin Parity"],
        outAmount: usd,
      })),
    };
  }

  const cacheKey = `${mint}:${ticketSizesUsd.join(",")}`;
  if (_slipCache.has(cacheKey)) return _slipCache.get(cacheKey);

  const points = [];
  for (const usd of ticketSizesUsd) {
    const rawAmount = Math.round(usd * 1_000_000);
    const url =
      `https://lite-api.jup.ag/swap/v1/quote?inputMint=${USDC_MINT}` +
      `&outputMint=${encodeURIComponent(mint)}&amount=${rawAmount}&slippageBps=100`;
    try {
      const resp = await fetch(url, { headers: { Accept: "application/json" } });
      if (!resp.ok) {
        points.push({ usd, error: `HTTP ${resp.status}`, priceImpactBps: null, routeLabels: [] });
        continue;
      }
      const q = await resp.json();
      const impactPct = Math.abs(Number(q.priceImpactPct || 0)) * 100;
      const impactBps = impactPct * 100;
      const labels = Array.from(
        new Set((q.routePlan || []).map((r) => r?.swapInfo?.label).filter(Boolean))
      );
      points.push({
        usd,
        priceImpactBps: Number.isFinite(impactBps) ? impactBps : null,
        outAmountRaw: q.outAmount || "0",
        routeLabels: labels,
      });
    } catch (err) {
      points.push({ usd, error: String(err?.message || err), priceImpactBps: null, routeLabels: [] });
    }
  }

  const out = { ok: true, mint, points };
  _slipCache.set(cacheKey, out);
  return out;
}

export async function fetchJupiterPrices(mints = []) {
  const clean = Array.from(new Set((mints || []).map((s) => String(s || "").trim()).filter(Boolean)));
  if (!clean.length) return {};
  try {
    const resp = await fetch(
      `https://lite-api.jup.ag/price/v3?ids=${encodeURIComponent(clean.join(","))}`,
      { headers: { Accept: "application/json" } }
    );
    if (!resp.ok) return {};
    return (await resp.json()) || {};
  } catch {
    return {};
  }
}

export async function buildJupiterSwapPreview({
  inputMint = USDC_MINT,
  outputMint,
  amountRaw,
  userPublicKey = "",
  slippageBps = 100,
}) {
  if (!outputMint || !amountRaw) throw new Error("Missing swap mint or amount");
  const qResp = await fetch(
    `https://lite-api.jup.ag/swap/v1/quote?inputMint=${encodeURIComponent(inputMint)}` +
      `&outputMint=${encodeURIComponent(outputMint)}&amount=${encodeURIComponent(String(amountRaw))}&slippageBps=${slippageBps}`,
    { headers: { Accept: "application/json" } }
  );
  if (!qResp.ok) throw new Error(`Jupiter quote HTTP ${qResp.status}`);
  const quoteResponse = await qResp.json();
  const routeLabels = Array.from(
    new Set((quoteResponse.routePlan || []).map((r) => r?.swapInfo?.label).filter(Boolean))
  );
  const out = {
    ok: true,
    quoteResponse,
    outAmountRaw: quoteResponse.outAmount || "0",
    priceImpactBps: Math.abs(Number(quoteResponse.priceImpactPct || 0)) * 10000,
    routeLabels,
    swapTransactionBase64: null,
    lastValidBlockHeight: null,
  };
  if (userPublicKey && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(userPublicKey)) {
    const sResp = await fetch("https://lite-api.jup.ag/swap/v1/swap", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        quoteResponse,
        userPublicKey,
        wrapAndUnwrapSol: true,
        dynamicComputeUnitLimit: true,
      }),
    });
    if (sResp.ok) {
      const sj = await sResp.json();
      out.swapTransactionBase64 = sj.swapTransaction || null;
      out.lastValidBlockHeight = sj.lastValidBlockHeight || null;
    }
  }
  return out;
}

export async function fetchRoundTripSlippageBps(targetMint, clipUsd = 2500) {
  const mint = String(targetMint || "").trim();
  if (!mint || mint === USDC_MINT) return 0;
  try {
    const buyRaw = Math.round(clipUsd * 1_000_000);
    const buyResp = await fetch(
      `https://lite-api.jup.ag/swap/v1/quote?inputMint=${USDC_MINT}&outputMint=${encodeURIComponent(mint)}&amount=${buyRaw}&slippageBps=150`,
      { headers: { Accept: "application/json" } }
    );
    if (!buyResp.ok) return null;
    const buyQ = await buyResp.json();
    const outRaw = buyQ.outAmount;
    const buyBps = Math.abs(Number(buyQ.priceImpactPct || 0)) * 10000;
    if (!outRaw || Number(outRaw) <= 0) return buyBps * 2;

    const sellResp = await fetch(
      `https://lite-api.jup.ag/swap/v1/quote?inputMint=${encodeURIComponent(mint)}&outputMint=${USDC_MINT}&amount=${outRaw}&slippageBps=150`,
      { headers: { Accept: "application/json" } }
    );
    if (!sellResp.ok) return buyBps * 2;
    const sellQ = await sellResp.json();
    const sellBps = Math.abs(Number(sellQ.priceImpactPct || 0)) * 10000;
    return Number.isFinite(buyBps + sellBps) ? buyBps + sellBps : null;
  } catch {
    return null;
  }
}

export async function auditSolanaWalletLive(walletAddress) {
  const addr = String(walletAddress || "").trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr)) {
    throw new Error("Please enter a valid Base58 Solana wallet address (32-44 chars).");
  }

  const [balResp, sigResp] = await Promise.all([
    fetch(`https://lite-api.jup.ag/ultra/v1/balances/${encodeURIComponent(addr)}`, {
      headers: { Accept: "application/json" },
    }),
    fetch(PUBLIC_SOLANA_RPC, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getSignaturesForAddress",
        params: [addr, { limit: 8 }],
      }),
    }).catch(() => null),
  ]);

  if (!balResp.ok) {
    throw new Error(`Solana balance scan HTTP ${balResp.status}`);
  }
  const balJson = await balResp.json();
  const rawEntries = Object.entries(balJson || {})
    .map(([key, val]) => ({
      mint: key === "SOL" ? SOL_MINT : key,
      rawKey: key,
      amountRaw: String(val?.amount || "0"),
      uiAmount: Number(val?.uiAmount || 0),
      isFrozen: Boolean(val?.isFrozen),
      slot: Number(val?.slot || 0),
    }))
    .filter((x) => x.uiAmount > 0);

  let recentSignatures = [];
  if (sigResp && sigResp.ok) {
    try {
      const sj = await sigResp.json();
      recentSignatures = (sj?.result || []).map((s) => ({
        signature: s.signature,
        slot: s.slot,
        blockTime: s.blockTime,
        err: s.err,
        memo: s.memo || "",
      }));
    } catch {}
  }

  if (!rawEntries.length) {
    return {
      ok: true,
      walletAddress: addr,
      summary: computeWalletExitSummary([]),
      recentSignatures,
    };
  }

  const mintsToPrice = rawEntries.slice(0, 40).map((x) => x.mint);
  let priceMap = {};
  try {
    const pResp = await fetch(
      `https://lite-api.jup.ag/price/v3?ids=${encodeURIComponent(mintsToPrice.join(","))}`,
      { headers: { Accept: "application/json" } }
    );
    if (pResp.ok) priceMap = (await pResp.json()) || {};
  } catch {}

  const prelim = rawEntries
    .map((x) => {
      const pObj = priceMap[x.mint] || {};
      const spotUsdPrice = Number(pObj.usdPrice || (x.mint === USDC_MINT ? 1 : 0));
      return {
        ...x,
        symbol: x.rawKey === "SOL" ? "SOL" : x.mint === USDC_MINT ? "USDC" : `${x.mint.slice(0, 4)}…${x.mint.slice(-4)}`,
        spotUsdPrice,
        estPaperUsd: x.uiAmount * spotUsdPrice,
        liquidityUsd: Number(pObj.liquidity || 0),
      };
    })
    .sort((a, b) => b.estPaperUsd - a.estPaperUsd)
    .slice(0, 12);

  const enriched = await Promise.all(
    prelim.map(async (h, idx) => {
      let symbol = h.symbol;
      let name = h.rawKey === "SOL" ? "Solana" : h.mint === USDC_MINT ? "USD Coin" : "";
      let exitSlippageBps = STABLE_MINTS.has(h.mint) ? 0 : null;
      let routeLabels = STABLE_MINTS.has(h.mint) ? ["Stablecoin (No Swap)"] : [];

      if (idx < 8 && h.rawKey !== "SOL" && h.mint !== USDC_MINT) {
        try {
          const meta = await fetchSolanaTokenAudit(h.mint);
          if (meta?.symbol) symbol = meta.symbol;
          if (meta?.name) name = meta.name;
        } catch {}
      }

      if (idx < 8 && !STABLE_MINTS.has(h.mint) && !h.isFrozen && h.estPaperUsd >= 0.5 && Number(h.amountRaw) > 0) {
        try {
          const qUrl =
            `https://lite-api.jup.ag/swap/v1/quote?inputMint=${encodeURIComponent(h.mint)}` +
            `&outputMint=${USDC_MINT}&amount=${encodeURIComponent(h.amountRaw)}&slippageBps=500`;
          const qr = await fetch(qUrl, { headers: { Accept: "application/json" } });
          if (qr.ok) {
            const q = await qr.json();
            const outUsdc = Number(q.outAmount || 0) / 1_000_000;
            const realizedSlipBps =
              h.estPaperUsd > 0 ? Math.max(0, ((h.estPaperUsd - outUsdc) / h.estPaperUsd) * 10000) : null;
            const reportedBps = Math.abs(Number(q.priceImpactPct || 0)) * 10000;
            exitSlippageBps =
              realizedSlipBps != null && Number.isFinite(realizedSlipBps)
                ? Math.max(reportedBps, Math.min(9999, realizedSlipBps))
                : reportedBps;
            routeLabels = Array.from(
              new Set((q.routePlan || []).map((r) => r?.swapInfo?.label).filter(Boolean))
            );
          }
        } catch {}
      }

      return {
        ...h,
        symbol,
        name,
        exitSlippageBps,
        routeLabels,
      };
    })
  );

  return {
    ok: true,
    walletAddress: addr,
    summary: computeWalletExitSummary(enriched),
    recentSignatures,
  };
}

export async function connectSolanaWallet() {
  const provider =
    (typeof window !== "undefined" && (window.phantom?.solana || window.solana || window.solflare)) || null;
  if (!provider) {
    return {
      ok: false,
      error: "No Solana browser wallet detected (Phantom/Solflare). Paste any Solana address in Tab 4 (Wallet Exit Audit) to scan live mainnet holdings!",
    };
  }
  const resp = await provider.connect();
  const pubkey = resp?.publicKey?.toString?.() || provider.publicKey?.toString?.() || "";
  return {
    ok: Boolean(pubkey),
    publicKey: pubkey,
    walletName: provider.isPhantom ? "Phantom" : provider.isSolflare ? "Solflare" : "Solana Wallet",
  };
}

export function buildSolanaExecutionLinks(pool, depositUsd = 2000) {
  const base = pool?.baseMint || SOL_MINT;
  const quote = pool?.quoteMint || USDC_MINT;
  const addr = pool?.address || "";
  const dex = String(pool?.dexId || "").toLowerCase();

  let dexLpUrl = `https://raydium.io/clmm/create-position/?pool_id=${encodeURIComponent(addr)}`;
  let dexLabel = "Open on Raydium CLMM";
  if (dex.includes("orca") || dex.includes("whirlpool")) {
    dexLpUrl = `https://www.orca.so/pools?tokens=${encodeURIComponent(base)}&tokens=${encodeURIComponent(quote)}`;
    dexLabel = "Open on Orca Whirlpools";
  } else if (dex.includes("meteora")) {
    dexLpUrl = `https://app.meteora.ag/dlmm/${encodeURIComponent(addr)}`;
    dexLabel = "Open on Meteora DLMM";
  } else if (dex.includes("pump")) {
    dexLpUrl = `https://swap.pump.fun/?input=${encodeURIComponent(quote)}&output=${encodeURIComponent(base)}`;
    dexLabel = "Open on PumpSwap";
  }

  const jupiterSwapUrl = `https://jup.ag/swap/${encodeURIComponent(quote)}-${encodeURIComponent(base)}`;
  const blinkActionUrl = `https://dial.to/?action=solana-action:${encodeURIComponent(
    `https://worker.jup.ag/blinks/swap/${quote}-${base}/${Math.max(10, Math.round(depositUsd * 0.5))}`
  )}`;

  return {
    jupiterSwapUrl,
    blinkActionUrl,
    dexLpUrl,
    dexLabel,
    solscanPoolUrl: `https://solscan.io/account/${encodeURIComponent(addr)}`,
    solscanTokenUrl: `https://solscan.io/token/${encodeURIComponent(base)}`,
    geckoTerminalUrl: `https://www.geckoterminal.com/solana/pools/${encodeURIComponent(addr)}`,
    solanaPayUri: `solana:${encodeURIComponent(addr)}?label=${encodeURIComponent("SolanaLP Lens Position")}&memo=${encodeURIComponent(pool?.name || "CLMM")}`,
  };
}
