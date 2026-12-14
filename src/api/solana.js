/**
 * Live Solana Execution Quality (Jupiter Swap v1 Quote), On-Chain Token Security Audit
 * (Jupiter Tokens v2), Wallet Standard Connection (Phantom/Solflare), and DEX Deep-Links.
 *
 * All public endpoints verified HTTP 200 with full browser CORS support (zero backend proxy needed!).
 */

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const SOL_MINT = "So11111111111111111111111111111111111111112";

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
        new Set(
          (q.routePlan || [])
            .map((r) => r?.swapInfo?.label)
            .filter(Boolean)
        )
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

export async function connectSolanaWallet() {
  const provider =
    (typeof window !== "undefined" && (window.phantom?.solana || window.solana || window.solflare)) || null;
  if (!provider) {
    return {
      ok: false,
      error: "No Solana browser wallet detected (Phantom/Solflare). You can still paste any Solana address manually or execute via Jupiter/DEX links.",
    };
  }
  const resp = await provider.connect();
  const pubkey = resp?.publicKey?.toString?.() || provider.publicKey?.toString?.() || "";
  return { ok: Boolean(pubkey), publicKey: pubkey, walletName: provider.isPhantom ? "Phantom" : provider.isSolflare ? "Solflare" : "Solana Wallet" };
}

export function buildSolanaExecutionLinks(pool) {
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

  return {
    jupiterSwapUrl: `https://jup.ag/swap/${encodeURIComponent(quote)}-${encodeURIComponent(base)}`,
    dexLpUrl,
    dexLabel,
    solscanPoolUrl: `https://solscan.io/account/${encodeURIComponent(addr)}`,
    solscanTokenUrl: `https://solscan.io/token/${encodeURIComponent(base)}`,
    geckoTerminalUrl: `https://www.geckoterminal.com/solana/pools/${encodeURIComponent(addr)}`,
    solanaPayUri: `solana:${encodeURIComponent(addr)}?label=${encodeURIComponent("SolanaLP Lens Position")}&memo=${encodeURIComponent(pool?.name || "CLMM")}`,
  };
}
