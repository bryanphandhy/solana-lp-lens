/**
 * SolanaLP Lens v2.0 — Main Interactive Application Controller.
 * Orchestrates:
 *   1. Real-OHLCV CLMM Planner, 7-Band Optimal Range Frontier & Rebalance Drag Simulator
 *   2. Live Solana Pool Discovery & Survivorship-Free Crash / Tokenized-Stock Stress Lab
 *   3. Live Jupiter Swap v1 Slippage Curve, On-Chain Rug Audit, 300-Swap Flow & Solana Actions/Blinks
 *   4. Live Solana Wallet Exit-Liquidity & Hidden Slippage Audit (Mainnet Balances + Quotes + RPC)
 *   5. Live Solana xStocks (NVDAx/TSLAx/SPYx) Premium-vs-Slippage Arbitrage & Funding/Basis Monitor
 *   6. Auditable Decision Ledger, Markdown/JSON/CSV Export, Shareable Hash Permalinks & API Telemetry
 */
import { CoinGeckoClient, normalizePoolsResponse } from "../api/coingecko.js";
import {
  auditSolanaWalletLive,
  buildJupiterSwapPreview,
  buildSolanaExecutionLinks,
  connectSolanaWallet,
  fetchJupiterPrices,
  fetchJupiterSlippageCurve,
  fetchRoundTripSlippageBps,
  fetchSolanaTokenAudit,
  USDC_MINT,
} from "../api/solana.js";
import { evaluateMarketAlerts } from "../math/alerts.js";
import {
  inferPoolFeeRate,
  optimizeRangeFrontier,
  runLpBacktest,
  simulateRebalanceDrag,
} from "../math/backtest.js";
import { generatePayoffCurve } from "../math/clmm.js";
import { analyzeTradeExecutionQuality } from "../math/execution.js";
import { analyzeTokenizedStockSpreads, CURATED_STRESS_AND_RWA_POOLS } from "../math/rwa.js";
import { analyzeTradeFlow } from "../math/risk.js";
import {
  fmtPct,
  fmtPctArrow,
  fmtPrice,
  fmtUsd,
  renderEquityVsHodlChart,
  renderExecutionSlippageChart,
  renderPayoffIlChart,
  renderPriceRangeChart,
  renderRangeFrontierChart,
  renderSlippageBars,
  renderWalletHaircutBars,
} from "./charts.js";

const DECISION_KEY = "solanalp_decision_log_v2";
const THEME_KEY = "solanalp_moon_theme_v2";
const FALLBACK_ACTIVE_TRADER = "ENXpm5APpJtv6pNbcSkYMnQLPETxEdXiqbgdja7jnq2x";

const cg = new CoinGeckoClient();
const state = {
  pools: [],
  curatedPools: [],
  activePool: null,
  candles: [],
  trades: [],
  tradeFlow: null,
  execQuality: null,
  tokenAudit: null,
  slippage: null,
  backtest: null,
  frontier: null,
  rebalanceDrag: null,
  depositUsd: 2000,
  feeRate: 0.0025,
  rangePct: 20,
  isFullRange: false,
  timeframe: "hour",
  limit: 168,
  slippageBps: 25,
  xstocksLoaded: false,
  fundingLoaded: false,
  rwaLoaded: false,
  xStockRows: [],
  fundingRows: [],
  alertConfig: { spreadBps: 15, annFundingPct: 35, basisBps: 40 },
  latestAlerts: null,
  walletAddress: "",
  walletAudit: null,
};

const $ = (id) => document.getElementById(id);

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
}

function setStatus(msg) {
  $("statusText").textContent = msg;
}

function updateTelemetryUI(snap) {
  $("apiTierBadge").textContent = snap.tier.toUpperCase();
  $("cacheBadge").textContent = `Cache: ${snap.cacheHits} hits (${snap.hitRatePct.toFixed(0)}%) · ${snap.liveRequests} live`;
  const rows = snap.recent || [];
  $("telemetryTableWrap").innerHTML = rows.length
    ? `<table><thead><tr><th>Time (UTC)</th><th>Endpoint</th><th>Source</th><th>HTTP</th><th>Latency</th></tr></thead><tbody>` +
      rows
        .map(
          (r) => `<tr>
          <td class="mono">${esc(r.ts.slice(11, 19))}</td>
          <td class="mono">${esc(r.endpoint)}</td>
          <td><span class="pill ${r.source === "CACHE" || r.source === "STALE" ? "ok" : r.source === "LIVE" ? "cyan" : "bad"}">${esc(r.source)}</span></td>
          <td class="mono">${esc(r.status)}</td>
          <td class="mono">${esc(r.latencyMs)} ms</td>
        </tr>`
        )
        .join("") +
      `</tbody></table>`
    : `<div class="kpi-sub">No API requests logged yet.</div>`;
}

cg.onTelemetry(updateTelemetryUI);

function loadDecisionLog() {
  try {
    const arr = JSON.parse(localStorage.getItem(DECISION_KEY) || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveDecisionEntry(entry) {
  const arr = loadDecisionLog();
  arr.unshift(entry);
  try {
    localStorage.setItem(DECISION_KEY, JSON.stringify(arr.slice(0, 40)));
  } catch {}
  renderDecisionLog();
}

function renderDecisionLog() {
  const arr = loadDecisionLog();
  $("decisionLogWrap").innerHTML = arr.length
    ? `<table><thead><tr><th>Time</th><th>Pool</th><th>Range</th><th>Deposit</th><th>Fees</th><th>IL</th><th>Net PnL</th><th>Risk</th></tr></thead><tbody>` +
      arr
        .map(
          (d) => `<tr>
          <td class="mono">${esc((d.ts || "").slice(5, 16).replace("T", " "))}</td>
          <td><b>${esc(d.poolName)}</b> <span class="kpi-sub">(${esc(d.dex)})</span></td>
          <td class="mono">${esc(d.rangeLabel)}</td>
          <td class="mono">${fmtUsd(d.depositUsd)}</td>
          <td class="mono pos">+${fmtUsd(d.cumFeesUsd)}</td>
          <td class="mono neg">${fmtUsd(d.ilUsd)}</td>
          <td class="mono ${d.netPnlUsd >= 0 ? "pos" : "neg"}">${fmtUsd(d.netPnlUsd)} (${fmtPct(d.netPnlPct)})</td>
          <td><span class="pill ${d.riskScore <= 30 ? "ok" : d.riskScore <= 60 ? "warn" : "bad"}">${d.riskScore}/100</span></td>
        </tr>`
        )
        .join("") +
      `</tbody></table>`
    : `<div class="kpi-sub">No logged positions yet. Click <b>Save to Decision Log</b> in Tab 1 to record an auditable position evaluation.</div>`;
}

function renderActiveBanner() {
  const p = state.activePool;
  if (!p) return;
  const links = buildSolanaExecutionLinks(p, state.depositUsd);
  if ($("ribbonPoolName")) $("ribbonPoolName").textContent = p.name;
  if ($("ribbonPoolTvl")) $("ribbonPoolTvl").textContent = fmtUsd(p.tvlUsd, true);
  if ($("ribbonPoolVol")) $("ribbonPoolVol").textContent = fmtUsd(p.vol24hUsd, true);
  $("activePoolTitle").innerHTML = `
    <span>${esc(p.name)}</span>
    <span class="pill violet">${esc(p.dexName)}</span>
    <span class="pill ${p.priceChange24h >= 0 ? "ok" : "bad"}">24h ${fmtPctArrow(p.priceChange24h)}</span>
  `;
  $("activePoolMeta").innerHTML = `
    <span>Base Price: <b class="mono">${fmtPrice(p.basePriceUsd)}</b></span>
    <span>Pool TVL: <b class="mono">${fmtUsd(p.tvlUsd, true)}</b></span>
    <span>24h Volume: <b class="mono">${fmtUsd(p.vol24hUsd, true)}</b></span>
    <span>Vol/TVL: <b class="mono">${p.volToTvl.toFixed(2)}x</b></span>
    <span>24h Swaps: <b class="mono">${p.txns24h.toLocaleString()}</b></span>
  `;
  $("activePoolActions").innerHTML = `
    <a class="btn sm" href="${esc(links.geckoTerminalUrl)}" target="_blank" rel="noopener">GeckoTerminal</a>
    <a class="btn sm" href="${esc(links.solscanPoolUrl)}" target="_blank" rel="noopener">Solscan</a>
    <a class="btn sm" href="${esc(links.blinkActionUrl)}" target="_blank" rel="noopener">Solana Blink</a>
    <a class="btn sm primary" href="${esc(links.dexLpUrl)}" target="_blank" rel="noopener">${esc(links.dexLabel)}</a>
  `;
}

function renderStressPresets() {
  const poolMap = new Map((state.curatedPools || []).map((p) => [p.address, p]));
  $("stressPresetsGrid").innerHTML = CURATED_STRESS_AND_RWA_POOLS.map((spec) => {
    const live = poolMap.get(spec.address);
    const meta = live
      ? `${fmtPrice(live.basePriceUsd)} · TVL ${fmtUsd(live.tvlUsd, true)} · Vol ${fmtUsd(live.vol24hUsd, true)}`
      : spec.thesis.slice(0, 74) + "…";
    return `<button class="stress-card" data-stress-addr="${esc(spec.address)}" type="button">
      <div class="stress-card-top">
        <span class="pill ${esc(spec.badgeClass)}">${esc(spec.tag)}</span>
        <span class="kpi-sub mono">${spec.recommendedTf === "day" ? `${spec.recommendedLimit}d` : `${spec.recommendedLimit}h`}</span>
      </div>
      <div class="stress-card-title">${esc(spec.label)}</div>
      <div class="stress-card-meta">${esc(meta)}</div>
    </button>`;
  }).join("");

  $("stressPresetsGrid").querySelectorAll("button[data-stress-addr]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const addr = btn.getAttribute("data-stress-addr");
      const spec = CURATED_STRESS_AND_RWA_POOLS.find((s) => s.address === addr);
      if (!spec) return;
      await loadCuratedStressPool(spec);
    });
  });
}

async function ensureCuratedPoolsLoaded() {
  if (state.curatedPools.length) return state.curatedPools;
  try {
    const addrs = CURATED_STRESS_AND_RWA_POOLS.map((s) => s.address);
    const raw = await cg.getMultiPools(addrs);
    state.curatedPools = normalizePoolsResponse(raw);
    renderStressPresets();
  } catch (err) {
    setStatus(`Curated presets note: ${err.message}`);
  }
  return state.curatedPools;
}

async function loadCuratedStressPool(spec) {
  setStatus(`Loading survivorship-free preset ${spec.label} (${spec.recommendedLimit} ${spec.recommendedTf} bars)...`);
  const list = await ensureCuratedPoolsLoaded();
  let pool = list.find((p) => p.address === spec.address);
  if (!pool) {
    // Graceful fallback metadata so OHLCV backtest still runs even if pools/multi hit transient 429
    const baseSym = spec.xSymbol || String(spec.label || "TOKEN").split("/")[0].trim();
    pool = {
      id: `solana_${spec.address}`,
      address: spec.address,
      name: `${baseSym} / USDC`,
      dexId: spec.category === "xstock" ? "raydium-clmm" : "meteora",
      dexName: spec.category === "xstock" ? "Raydium (CLMM)" : "Meteora",
      baseMint: spec.mint || "",
      baseSymbol: baseSym,
      quoteMint: USDC_MINT,
      quoteSymbol: "USDC",
      basePriceUsd: 0,
      quotePriceUsd: 1,
      tvlUsd: 1500000,
      vol24hUsd: 25000,
      volToTvl: 0.016,
      priceChange24h: 0,
      txns24h: 0,
    };
  }
  state.timeframe = spec.recommendedTf;
  state.limit = spec.recommendedLimit;
  const selVal = `${state.timeframe}:${state.limit}`;
  if (Array.from($("selTimeframe").options).some((o) => o.value === selVal)) {
    $("selTimeframe").value = selVal;
  }
  switchTab("planner");
  await selectPool(pool);
}

function renderPoolTable(title) {
  if (title) $("poolTableTitle").textContent = title;
  const pools = state.pools || [];
  if (!pools.length) {
    $("poolTableWrap").innerHTML = `<div class="kpi-sub">No Solana pools returned for this query.</div>`;
    return;
  }
  $("poolTableWrap").innerHTML =
    `<table><thead><tr>
      <th>Solana Pool</th><th>DEX</th><th>Base Price</th><th>Pool TVL</th><th>24h Volume</th><th>Vol / TVL</th><th>Est. 24h Fee APR</th><th>24h Δ</th>
    </tr></thead><tbody>` +
    pools
      .map((p, idx) => {
        const feeRate = inferPoolFeeRate(p.dexId, p.name);
        const estApr = p.tvlUsd > 0 ? (p.vol24hUsd * feeRate * 365 * 100) / p.tvlUsd : 0;
        const sel = state.activePool && state.activePool.address === p.address ? "selected" : "";
        return `<tr class="clickable ${sel}" data-pool-idx="${idx}">
          <td><b>${esc(p.name)}</b><div class="kpi-sub mono">${esc(p.address.slice(0, 6))}…${esc(p.address.slice(-4))}</div></td>
          <td><span class="pill violet">${esc(p.dexName)}</span></td>
          <td class="mono">${fmtPrice(p.basePriceUsd)}</td>
          <td class="mono">${fmtUsd(p.tvlUsd, true)}</td>
          <td class="mono">${fmtUsd(p.vol24hUsd, true)}</td>
          <td class="mono"><b>${p.volToTvl.toFixed(2)}x</b></td>
          <td class="mono pos">${estApr.toFixed(1)}%</td>
          <td class="mono ${p.priceChange24h >= 0 ? "pos" : "neg"}">${fmtPctArrow(p.priceChange24h)}</td>
        </tr>`;
      })
      .join("") +
    `</tbody></table>`;

  $("poolTableWrap").querySelectorAll("tr[data-pool-idx]").forEach((tr) => {
    tr.addEventListener("click", () => {
      const idx = Number(tr.getAttribute("data-pool-idx"));
      if (state.pools[idx]) {
        selectPool(state.pools[idx]);
        switchTab("planner");
      }
    });
  });
}

function attachChartHover(containerId, series) {
  const host = $(containerId);
  const svg = host?.querySelector("svg.interactive-svg");
  const tip = $("chartTooltip");
  if (!svg || !tip || !series || series.length < 2) return;

  const guide = svg.querySelector(".hover-guide");
  const padL = 64;
  const padR = 16;
  const W = 640;
  const plotW = W - padL - padR;

  svg.addEventListener("mousemove", (ev) => {
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((ev.clientX - rect.left) / rect.width) * W;
    const clamped = Math.max(padL, Math.min(W - padR, relX));
    const frac = (clamped - padL) / plotW;
    const idx = Math.max(0, Math.min(series.length - 1, Math.round(frac * (series.length - 1))));
    const pt = series[idx];
    if (guide) {
      guide.setAttribute("x1", clamped.toFixed(1));
      guide.setAttribute("x2", clamped.toFixed(1));
      guide.setAttribute("visibility", "visible");
    }
    const tsStr = new Date(pt.ts * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC";
    tip.innerHTML = `
      <div class="mono" style="color:var(--cg-info);font-weight:700;margin-bottom:3px;">${esc(tsStr)}</div>
      <div>Close: <b class="mono">${fmtPrice(pt.close)}</b> · In-Range: <b class="mono">${(pt.inRangeFrac * 100).toFixed(0)}%</b></div>
      <div>LP Net: <b class="mono">${fmtUsd(pt.lpNetUsd)}</b> vs HODL: <b class="mono">${fmtUsd(pt.hodlUsd)}</b></div>
      <div>Cum. Fees: <b class="mono pos">+${fmtUsd(pt.cumFeesUsd)}</b> · IL: <b class="mono neg">${fmtPct(pt.ilPct)}</b></div>
    `;
    tip.hidden = false;
    tip.style.left = `${Math.min(window.innerWidth - 275, ev.clientX + 14)}px`;
    tip.style.top = `${Math.max(12, ev.clientY - 70)}px`;
  });

  svg.addEventListener("mouseleave", () => {
    if (guide) guide.setAttribute("visibility", "hidden");
    tip.hidden = true;
  });
}

function renderFrontierSection() {
  const f = state.frontier;
  if (!f || !f.ok) {
    $("chartFrontier").innerHTML = "";
    $("frontierTableWrap").innerHTML = `<div class="kpi-sub">Select a pool to compute optimal CLMM bands.</div>`;
    return;
  }
  $("chartFrontier").innerHTML = renderRangeFrontierChart(f.rows);
  const activeKey = state.isFullRange ? "full" : String(state.rangePct);
  $("frontierTableWrap").innerHTML =
    `<table><thead><tr>
      <th>Band (Eff.)</th><th>In-Range</th><th>Fees</th><th>IL</th><th>Net PnL</th><th>Max DD</th><th>Verdict</th>
    </tr></thead><tbody>` +
    f.rows
      .map((r) => {
        const badge = r.isBestNet
          ? `<span class="pill ok">BEST NET</span>`
          : r.isBestRiskAdj
          ? `<span class="pill cyan">BEST RISK</span>`
          : r.inRangePct < 40
          ? `<span class="pill bad">OUT-RANGE</span>`
          : `<span class="pill">BALANCED</span>`;
        const sel = r.key === activeKey ? "selected" : "";
        return `<tr class="clickable ${sel}" data-band-key="${esc(r.key)}">
          <td class="mono"><b>${esc(r.isFullRange ? "Full" : `±${r.rangePct}%`)}</b> <span class="kpi-sub">(${r.capitalEfficiency.toFixed(1)}x)</span></td>
          <td class="mono ${r.inRangePct >= 75 ? "pos" : r.inRangePct >= 45 ? "warn-txt" : "neg"}">${r.inRangePct.toFixed(0)}%</td>
          <td class="mono pos">+${fmtUsd(r.cumFeesUsd)}</td>
          <td class="mono neg">${fmtUsd(r.ilUsd)}</td>
          <td class="mono ${r.netPnlUsd >= 0 ? "pos" : "neg"}"><b>${fmtUsd(r.netPnlUsd)}</b> <span class="kpi-sub">(${fmtPct(r.netPnlPct)})</span></td>
          <td class="mono">-${r.lpMaxDrawdownPct.toFixed(1)}%</td>
          <td>${badge}</td>
        </tr>`;
      })
      .join("") +
    `</tbody></table>`;

  $("frontierTableWrap").querySelectorAll("tr[data-band-key]").forEach((tr) => {
    tr.addEventListener("click", () => {
      const k = tr.getAttribute("data-band-key");
      document.querySelectorAll("#rangePresets .chip").forEach((c) => c.classList.remove("active"));
      if (k === "full") {
        state.isFullRange = true;
        $("lblRange").textContent = "Full Range (x*y=k)";
      } else {
        state.isFullRange = false;
        state.rangePct = Number(k);
        $("inpRange").value = String(state.rangePct);
        $("lblRange").textContent = `±${state.rangePct}%`;
      }
      recomputeAndRenderBacktest();
      setStatus(`Applied Frontier band (${state.isFullRange ? "Full Range" : `±${state.rangePct}%`}) from optimizer.`);
    });
  });
}

function recomputeAndRenderBacktest() {
  const p = state.activePool;
  if (!p || !state.candles.length) return;

  const commonParams = {
    candles: state.candles,
    depositUsd: state.depositUsd,
    poolTvlUsd: p.tvlUsd,
    volToTvl: p.volToTvl,
    feeRate: state.feeRate,
    entrySlippageBps: state.slippageBps,
    exitSlippageBps: state.slippageBps,
    solanaTxFeeUsd: 0.35,
    timeframe: state.timeframe,
    tokenAudit: state.tokenAudit,
    tradeFlow: state.tradeFlow,
  };

  const bt = runLpBacktest({
    ...commonParams,
    lowerPct: state.rangePct,
    upperPct: state.rangePct,
    isFullRange: state.isFullRange,
  });
  state.backtest = bt;
  if (!bt.ok) {
    $("plannerKpis").innerHTML = `<div class="card">${esc(bt.error)}</div>`;
    return;
  }

  state.frontier = optimizeRangeFrontier(commonParams);
  state.rebalanceDrag = simulateRebalanceDrag({
    candles: state.candles,
    depositUsd: state.depositUsd,
    poolTvlUsd: p.tvlUsd,
    feeRate: state.feeRate,
    rangePct: state.rangePct,
    slippageBps: state.slippageBps,
    solanaTxFeeUsd: 0.35,
    isFullRange: state.isFullRange,
  });

  const s = bt.summary;
  const mr = bt.marketRisk;
  const rk = bt.risk;

  $("plannerKpis").innerHTML = `
    <div class="card">
      <h3>Net LP PnL (${bt.assumptions.elapsedDays.toFixed(1)}d)</h3>
      <div class="kpi-val ${s.netPnlUsd >= 0 ? "pos" : "neg"}">${fmtUsd(s.netPnlUsd)}</div>
      <div class="kpi-sub"><span class="${s.netPnlPct >= 0 ? "pos" : "neg"}">${fmtPctArrow(s.netPnlPct)}</span> · Final ${fmtUsd(s.finalLpNetUsd)}</div>
    </div>
    <div class="card">
      <h3>Alpha vs HODL (Same Deposit)</h3>
      <div class="kpi-val ${s.alphaVsHodlUsd >= 0 ? "pos" : "neg"}">${fmtUsd(s.alphaVsHodlUsd)}</div>
      <div class="kpi-sub">HODL: ${fmtUsd(s.hodlPnlUsd)} (${fmtPctArrow(s.hodlPnlPct)})</div>
    </div>
    <div class="card">
      <h3>Gross Fee Income / Est. APR</h3>
      <div class="kpi-val pos">+${fmtUsd(s.cumFeesUsd)}</div>
      <div class="kpi-sub">${s.grossFeeAprPct.toFixed(1)}% ann. · Eff. ${bt.position.capitalEfficiency.toFixed(2)}x</div>
    </div>
    <div class="card">
      <h3>Impermanent Loss &amp; Costs</h3>
      <div class="kpi-val neg">${fmtUsd(s.ilUsd)}</div>
      <div class="kpi-sub">IL ${fmtPct(s.ilPct)} · Slip+Tx -${fmtUsd(s.totalExecutionCostUsd)}</div>
    </div>
    <div class="card">
      <h3>In-Range Time &amp; Realized Vol</h3>
      <div class="kpi-val ${s.inRangePct >= 75 ? "pos" : s.inRangePct >= 45 ? "warn-txt" : "neg"}">${s.inRangePct.toFixed(1)}%</div>
      <div class="kpi-sub">Vol ${mr.annualizedVolPct.toFixed(0)}% ann. · MaxDD -${s.lpMaxDrawdownPct.toFixed(1)}%</div>
    </div>
    <div class="card">
      <h3>Composite Risk Grade</h3>
      <div class="kpi-val ${rk.score <= 30 ? "pos" : rk.score <= 60 ? "warn-txt" : "neg"}">${rk.score}/100</div>
      <div class="kpi-sub">${esc(rk.grade)} · VaR95 -${mr.var95Pct.toFixed(2)}%</div>
    </div>
  `;

  $("assumptionsBox").innerHTML = `
    <div><b>Initial Split:</b> ${bt.position.baseSharePct.toFixed(1)}% ${esc(p.baseSymbol)} (${bt.position.x0.toLocaleString(undefined, { maximumFractionDigits: 4 })}) + ${bt.position.quoteSharePct.toFixed(1)}% ${esc(p.quoteSymbol)} (${fmtUsd(bt.position.y0)})</div>
    <div style="margin-top:4px;"><b>Range Bounds:</b> ${state.isFullRange ? "Full Range [0, ∞)" : `${fmtPrice(s.pLower)} → ${fmtPrice(s.pUpper)}`}</div>
    <div style="margin-top:4px;"><b>Active Share Cap:</b> ${bt.assumptions.effectiveFeeSharePct.toFixed(3)}% of pool fees (boost capped ≤ ${bt.assumptions.activeShareBoost.toFixed(2)}x)</div>
    <div style="margin-top:4px;"><b>Execution Costs:</b> ${bt.assumptions.entrySlippageBps} bps in + ${bt.assumptions.exitSlippageBps} bps out + $${bt.assumptions.solanaTxFeeUsd.toFixed(2)} tx = <b>${fmtUsd(s.totalExecutionCostUsd)}</b></div>
    <div style="margin-top:4px;"><b>Break-Even:</b> ${s.breakEvenDaysForCosts != null ? `${s.breakEvenDaysForCosts.toFixed(2)} days` : "N/A"} · <b>Candles:</b> ${bt.assumptions.candlesCount} real CoinGecko ${bt.assumptions.timeframe} bars</div>
  `;

  const reb = state.rebalanceDrag;
  if (reb?.ok) {
    if (state.isFullRange) {
      $("rebalanceDragBox").innerHTML = `<div>${esc(reb.note)}</div>`;
    } else {
      const diff = reb.activeNetPnlUsd - s.netPnlUsd;
      $("rebalanceDragBox").innerHTML = `
        <div>Auto-recentering on every exit triggers <b class="mono">${reb.rebalanceCount} rebalances</b> costing <b class="mono neg">-${fmtUsd(reb.rebalanceCostsUsd)}</b> in swap friction.</div>
        <div style="margin-top:4px;">Active Rebalance Net: <b class="mono ${reb.activeNetPnlUsd >= 0 ? "pos" : "neg"}">${fmtUsd(reb.activeNetPnlUsd)} (${fmtPct(reb.activeNetPnlPct)})</b> · vs Passive: <b class="mono ${diff >= 0 ? "pos" : "neg"}">${fmtUsd(diff)}</b></div>
      `;
    }
  }

  $("chartPriceRange").innerHTML = renderPriceRangeChart(bt.series, s.pLower, s.pUpper, state.isFullRange);
  $("chartEquity").innerHTML = renderEquityVsHodlChart(bt.series);
  attachChartHover("chartPriceRange", bt.series);
  attachChartHover("chartEquity", bt.series);

  renderFrontierSection();

  const curve = generatePayoffCurve(bt.position, s.cumFeesUsd, s.totalExecutionCostUsd, 50);
  $("chartPayoff").innerHTML = renderPayoffIlChart(curve, bt.position);

  const flagsHtml = rk.flags.length
    ? rk.flags
        .map(
          (f) => `<div class="risk-flag ${f.severity}">
            <span class="pill ${f.severity === "HIGH" ? "bad" : "warn"}">${esc(f.severity)}</span>
            <div><b>${esc(f.code)}</b><div class="kpi-sub">${esc(f.text)}</div></div>
          </div>`
        )
        .join("")
    : `<div class="risk-flag"><span class="pill ok">CLEAN</span><div>No critical structural or volatility flags triggered for this configuration.</div></div>`;

  $("riskScorePanel").innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
      <span class="pill ${rk.score <= 30 ? "ok" : rk.score <= 60 ? "warn" : "bad"}">${esc(rk.grade)} (${rk.score}/100)</span>
      <span class="kpi-sub mono">CVaR95: -${mr.cvar95Pct.toFixed(2)}% · Sortino: ${mr.sortino.toFixed(2)}</span>
    </div>
    ${flagsHtml}
  `;

  renderExecutionLinks();
}

function renderExecutionLinks() {
  const p = state.activePool;
  const bt = state.backtest;
  if (!p) return;
  const links = buildSolanaExecutionLinks(p, state.depositUsd);
  const pos = bt?.position;
  $("execLinksBox").innerHTML = `
    <div class="kpi-sub" style="margin-bottom:10px;">
      <b>Sized Deposit Blueprint (${fmtUsd(state.depositUsd)}):</b><br/>
      • Base Leg: <span class="mono">${pos ? pos.x0.toLocaleString(undefined, { maximumFractionDigits: 4 }) : "—"} ${esc(p.baseSymbol)}</span> (${pos ? pos.baseSharePct.toFixed(1) : "—"}%)<br/>
      • Quote Leg: <span class="mono">${pos ? fmtUsd(pos.y0) : "—"} in ${esc(p.quoteSymbol)}</span> (${pos ? pos.quoteSharePct.toFixed(1) : "—"}%)<br/>
      • Connected Wallet: <span class="mono">${esc(state.walletAddress || "Not connected (read-only)")}</span>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
      <a class="btn primary" href="${esc(links.dexLpUrl)}" target="_blank" rel="noopener">${esc(links.dexLabel)}</a>
      <a class="btn" href="${esc(links.jupiterSwapUrl)}" target="_blank" rel="noopener">Swap on Jupiter</a>
      <a class="btn" href="${esc(links.blinkActionUrl)}" target="_blank" rel="noopener">Open Solana Blink</a>
      <a class="btn" href="${esc(links.solscanTokenUrl)}" target="_blank" rel="noopener">Solscan Token</a>
    </div>
    <div class="kpi-sub">Solana Actions / Blink &amp; Solana Pay Reference:</div>
    <div class="formula-box" style="margin-top:4px;font-size:11px;">Solana Pay: ${esc(links.solanaPayUri)}
Blink URL:  ${esc(links.blinkActionUrl)}</div>
  `;
}

function renderTokenAuditAndTrades() {
  const a = state.tokenAudit;
  if (!a) {
    $("tokenAuditBox").innerHTML = `<div class="kpi-sub">Loading Solana token security audit from Jupiter v2...</div>`;
  } else {
    const pillBool = (v, goodLabel, badLabel) =>
      v === true
        ? `<span class="pill ok">${goodLabel}</span>`
        : v === false
        ? `<span class="pill bad">${badLabel}</span>`
        : `<span class="pill">Unknown</span>`;
    $("tokenAuditBox").innerHTML = `
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:wrap;">
        <b>${esc(a.name)} (${esc(a.symbol)})</b>
        ${pillBool(a.isVerified, "Jupiter Verified", "Unverified Long-Tail")}
        ${pillBool(a.mintAuthorityDisabled, "Mint Disabled", "MINT ACTIVE")}
        ${pillBool(a.freezeAuthorityDisabled, "Freeze Disabled", "FREEZE ACTIVE")}
      </div>
      <div class="kpi-grid" style="margin-bottom:0;">
        <div class="card"><h3>Holders</h3><div class="kpi-val">${a.holderCount.toLocaleString()}</div><div class="kpi-sub">Organic: ${a.organicScore != null ? a.organicScore.toFixed(1) : "—"} (${esc(a.organicScoreLabel || "n/a")})</div></div>
        <div class="card"><h3>Top Holders</h3><div class="kpi-val ${a.topHoldersPercentage > 35 ? "neg" : "pos"}">${a.topHoldersPercentage != null ? a.topHoldersPercentage.toFixed(1) + "%" : "—"}</div><div class="kpi-sub">Dev Balance: ${a.devBalancePercentage != null ? a.devBalancePercentage.toFixed(2) + "%" : "—"}</div></div>
        <div class="card"><h3>Liquidity / MCap</h3><div class="kpi-val">${fmtUsd(a.liquidityUsd, true)}</div><div class="kpi-sub">MCap: ${fmtUsd(a.mcapUsd, true)}</div></div>
      </div>
    `;
  }

  const tf = state.tradeFlow;
  if (!tf || !tf.count) {
    $("tradeFlowBox").innerHTML = `<div class="kpi-sub">Loading recent CoinGecko onchain trades...</div>`;
  } else {
    $("tradeFlowBox").innerHTML = `
      <div class="kpi-grid" style="margin-bottom:10px;">
        <div class="card"><h3>Recent Swaps</h3><div class="kpi-val">${tf.count}</div><div class="kpi-sub">${tf.buyCount} buys / ${tf.sellCount} sells</div></div>
        <div class="card"><h3>Buy Pressure</h3><div class="kpi-val ${tf.buyPressurePct >= 50 ? "pos" : "neg"}">${tf.buyPressurePct.toFixed(1)}%</div><div class="kpi-sub">Total: ${fmtUsd(tf.totalVolumeUsd, true)}</div></div>
        <div class="card"><h3>Median / P95 Size</h3><div class="kpi-val">${fmtUsd(tf.medianTradeUsd)}</div><div class="kpi-sub">P95: ${fmtUsd(tf.p95TradeUsd)} (${tf.whaleSkewRatio.toFixed(1)}x)</div></div>
        <div class="card"><h3>Unique Wallets</h3><div class="kpi-val ${tf.washSuspectFlag ? "neg" : "pos"}">${tf.uniqueWallets}</div><div class="kpi-sub">${tf.washSuspectFlag ? "Wash-volume alert" : "Organic dispersion"}</div></div>
      </div>
    `;
  }

  renderExecutionQualityReport();
}

function renderExecutionQualityReport() {
  const kpiHost = $("execQualityKpis");
  const chartHost = $("chartExecQuality");
  const tableHost = $("execWorstFillsWrap");
  if (!kpiHost || !chartHost || !tableHost) return;

  if (!state.trades?.length) {
    kpiHost.innerHTML = "";
    chartHost.innerHTML = `<div class="chart-empty">Waiting for CoinGecko pool swap stream…</div>`;
    tableHost.innerHTML = `<div class="kpi-sub">Loading per-fill execution comparison against CoinGecko OHLCV midpoints…</div>`;
    return;
  }

  const eq = analyzeTradeExecutionQuality({
    trades: state.trades,
    ohlcv: state.candles,
    baseMint: state.activePool?.baseMint || "",
  });
  state.execQuality = eq;

  const gradeCls =
    eq.grade === "TIGHT" ? "pos" : eq.grade === "NORMAL" ? "warn-txt" : "neg";

  kpiHost.innerHTML = `
    <div class="card"><h3>Analyzed Mainnet Fills</h3><div class="kpi-val">${eq.analyzedCount}</div><div class="kpi-sub">${eq.matchedOhlcvCount} matched to OHLCV · Vol ${fmtUsd(eq.totalVolumeUsd, true)}</div></div>
    <div class="card"><h3>Vol-Weighted Slippage (VWAS)</h3><div class="kpi-val ${eq.vwasBps > 50 ? "neg" : eq.vwasBps > 15 ? "warn-txt" : "pos"}">${eq.vwasBps >= 0 ? "+" : ""}${eq.vwasBps.toFixed(1)} bps</div><div class="kpi-sub">Median ${eq.medianSlippageBps >= 0 ? "+" : ""}${eq.medianSlippageBps.toFixed(1)} bps · P95 ${eq.p95SlippageBps.toFixed(1)} bps</div></div>
    <div class="card"><h3>Total Hidden Slippage Cost</h3><div class="kpi-val neg">-${fmtUsd(eq.totalHiddenCostUsd)}</div><div class="kpi-sub">Sum across worse-than-mid fills</div></div>
    <div class="card"><h3>Adverse Fills (&ge;75 bps)</h3><div class="kpi-val ${eq.adverseCount > 10 ? "neg" : "warn-txt"}">${eq.adverseCount}</div><div class="kpi-sub">Sandwich / impact candidates</div></div>
    <div class="card"><h3>Execution Quality Grade</h3><div class="kpi-val ${gradeCls}" style="font-size:15px;">${esc(eq.grade)}</div><div class="kpi-sub">Real CoinGecko trades × OHLCV</div></div>
    <div class="card"><h3>Net Signed Fill Drift</h3><div class="kpi-val ${eq.netExecutionUsd > 0 ? "neg" : "pos"}">${eq.netExecutionUsd > 0 ? "-" : "+"}${fmtUsd(Math.abs(eq.netExecutionUsd))}</div><div class="kpi-sub">Cost vs price improvement</div></div>
  `;

  chartHost.innerHTML = renderExecutionSlippageChart(eq.series);

  tableHost.innerHTML = eq.worstFills.length
    ? `<table><thead><tr><th>Tx</th><th>Side</th><th>Notional</th><th>Fill vs Mid</th><th>Slippage</th><th>Hidden Cost</th></tr></thead><tbody>` +
      eq.worstFills
        .map(
          (f) => `<tr>
          <td class="mono"><a href="https://solscan.io/tx/${esc(f.txHash)}" target="_blank" rel="noopener">${esc(f.txHash.slice(0, 8))}…</a><div class="kpi-sub">${esc(f.refSource)}</div></td>
          <td><span class="pill ${f.side === "BUY" ? "ok" : "bad"}">${esc(f.side)}</span></td>
          <td class="mono">${fmtUsd(f.volUsd)}</td>
          <td class="mono">${fmtPrice(f.fillPrice)}<div class="kpi-sub">Mid ${fmtPrice(f.refPrice)}</div></td>
          <td class="mono ${f.costBps >= 75 ? "neg" : f.costBps > 0 ? "warn-txt" : "pos"}">${f.costBps >= 0 ? "+" : ""}${f.costBps.toFixed(1)} bps</td>
          <td class="mono ${f.costUsd > 0 ? "neg" : "pos"}">${f.costUsd > 0 ? "-" : "+"}${fmtUsd(Math.abs(f.costUsd))}</td>
        </tr>`
        )
        .join("") +
      `</tbody></table>`
    : `<div class="kpi-sub">No valid swap fills matched for execution-quality ranking.</div>`;
}

function renderWalletFillsAudit(walletAddr) {
  const wrap = $("walletFillsWrap");
  if (!wrap) return;
  const eq = analyzeTradeExecutionQuality({
    trades: state.trades,
    ohlcv: state.candles,
    baseMint: state.activePool?.baseMint || "",
    walletFilter: walletAddr,
  });
  if (!eq.analyzedCount) {
    wrap.innerHTML = `<div class="kpi-sub">No swaps by <span class="mono">${esc(walletAddr.slice(0, 6))}…${esc(walletAddr.slice(-4))}</span> found in the latest ${state.trades.length} swaps of <b>${esc(state.activePool?.name || "active pool")}</b>. Click <b>Scan Active Trader from Pool Feed</b> to audit a trader with live matched fills in this pool.</div>`;
    return;
  }
  wrap.innerHTML =
    `<div class="kpi-sub" style="margin-bottom:8px;">Found <b>${eq.analyzedCount} live mainnet swaps</b> by <span class="mono">${esc(walletAddr.slice(0, 6))}…${esc(walletAddr.slice(-4))}</span> in <b>${esc(state.activePool?.name || "pool")}</b> · Volume <b>${fmtUsd(eq.totalVolumeUsd)}</b> · VWAS <b class="mono ${eq.vwasBps > 50 ? "neg" : "pos"}">${eq.vwasBps >= 0 ? "+" : ""}${eq.vwasBps.toFixed(1)} bps</b> · Total Hidden Slippage Cost <b class="mono neg">-${fmtUsd(eq.totalHiddenCostUsd)}</b></div>` +
    `<table><thead><tr><th>Time (UTC)</th><th>Tx</th><th>Side</th><th>Notional</th><th>Fill Price</th><th>OHLCV Market Mid</th><th>Slippage</th><th>Hidden Cost</th></tr></thead><tbody>` +
    eq.worstFills
      .map(
        (f) => `<tr>
        <td class="mono">${esc((f.tsIso || "").slice(5, 19).replace("T", " "))}</td>
        <td class="mono"><a href="https://solscan.io/tx/${esc(f.txHash)}" target="_blank" rel="noopener">${esc(f.txHash.slice(0, 10))}…</a></td>
        <td><span class="pill ${f.side === "BUY" ? "ok" : "bad"}">${esc(f.side)}</span></td>
        <td class="mono">${fmtUsd(f.volUsd)}</td>
        <td class="mono">${fmtPrice(f.fillPrice)}</td>
        <td class="mono">${fmtPrice(f.refPrice)} <span class="kpi-sub">(${esc(f.refSource)})</span></td>
        <td class="mono ${f.costBps >= 75 ? "neg" : f.costBps > 0 ? "warn-txt" : "pos"}">${f.costBps >= 0 ? "+" : ""}${f.costBps.toFixed(1)} bps</td>
        <td class="mono ${f.costUsd > 0 ? "neg" : "pos"}">${f.costUsd > 0 ? "-" : "+"}${fmtUsd(Math.abs(f.costUsd))}</td>
      </tr>`
      )
      .join("") +
    `</tbody></table>`;
}

async function runWalletExitAudit(addr) {
  const target = String(addr || "").trim();
  if (!target) return;
  $("inpWalletAddr").value = target;
  $("walletAuditStatus").textContent = `Scanning live Solana Mainnet balances, Jupiter Price v3 & real Swap v1 exit quotes for ${target.slice(0, 6)}…${target.slice(-4)}...`;
  $("walletKpis").innerHTML = "";
  try {
    const res = await auditSolanaWalletLive(target);
    state.walletAudit = res;
    const s = res.summary;
    const gradeCls =
      s.exitGrade === "INSTITUTIONAL" ? "pos" : s.exitGrade === "MODERATE_FRICTION" ? "warn-txt" : "neg";

    $("walletKpis").innerHTML = `
      <div class="card"><h3>Paper Portfolio NAV</h3><div class="kpi-val">${fmtUsd(s.paperNavUsd)}</div><div class="kpi-sub">${s.holdingsCount} priced holdings</div></div>
      <div class="card"><h3>Executable Exit Value</h3><div class="kpi-val pos">${fmtUsd(s.executableNavUsd)}</div><div class="kpi-sub">Realizable USDC right now</div></div>
      <div class="card"><h3>Hidden Liquidity Haircut</h3><div class="kpi-val ${s.totalHaircutBps > 100 ? "neg" : "warn-txt"}">-${fmtUsd(s.totalHaircutUsd)}</div><div class="kpi-sub">${s.totalHaircutBps.toFixed(1)} bps portfolio impact</div></div>
      <div class="card"><h3>Exit Liquidity Grade</h3><div class="kpi-val ${gradeCls}" style="font-size:15px;">${esc(s.exitGrade.replace(/_/g, " "))}</div><div class="kpi-sub">${s.frozenCount} frozen · ${s.illiquidCount} thin/no-route</div></div>
      <div class="card"><h3>Worst Bottleneck</h3><div class="kpi-val">${esc(s.worstHolding ? s.worstHolding.symbol : "None")}</div><div class="kpi-sub">${s.worstHolding ? `-${fmtUsd(s.worstHolding.haircutUsd)} drag` : "All positions liquid"}</div></div>
      <div class="card"><h3>Recent Mainnet Txs</h3><div class="kpi-val">${res.recentSignatures.length}</div><div class="kpi-sub"><a href="https://solscan.io/account/${esc(target)}" target="_blank" rel="noopener">Inspect on Solscan →</a></div></div>
    `;

    const meaningfulHoldings = s.holdings.filter((h) => h.paperUsd >= 0.05 || h.isFrozen);
    const dustCount = s.holdings.length - meaningfulHoldings.length;
    $("walletHoldingsWrap").innerHTML = meaningfulHoldings.length
      ? `<table><thead><tr><th>Token</th><th>Balance</th><th>Paper USD</th><th>Exec. USDC</th><th>Exit Slip</th><th>Status</th><th>Route</th></tr></thead><tbody>` +
        meaningfulHoldings
          .map((h) => {
            const pCls =
              h.liquidityStatus === "STABLE" || h.liquidityStatus === "LIQUID"
                ? "ok"
                : h.liquidityStatus === "ELEVATED"
                ? "warn"
                : "bad";
            return `<tr>
              <td><b>${esc(h.symbol)}</b><div class="kpi-sub mono">${esc(h.mint.slice(0, 6))}…${esc(h.mint.slice(-4))}</div></td>
              <td class="mono">${h.uiAmount.toLocaleString(undefined, { maximumFractionDigits: 4 })}</td>
              <td class="mono">${fmtUsd(h.paperUsd)}</td>
              <td class="mono pos">${fmtUsd(h.executableUsd)}</td>
              <td class="mono ${h.exitSlippageBps > 100 ? "neg" : ""}">${h.exitSlippageBps != null ? h.exitSlippageBps.toFixed(1) + " bps" : "—"}</td>
              <td><span class="pill ${pCls}">${esc(h.liquidityStatus)}</span></td>
              <td class="kpi-sub">${esc((h.routeLabels || []).slice(0, 2).join(" → ") || "—")}</td>
            </tr>`;
          })
          .join("") +
        (dustCount > 0
          ? `<tr><td colspan="7" class="kpi-sub">+ ${dustCount} dust/spam token account${dustCount === 1 ? "" : "s"} (&lt;$0.05) omitted from exit table.</td></tr>`
          : "") +
        `</tbody></table>`
      : `<div class="kpi-sub">No positive SOL or SPL balances (&ge;$0.05) found on this address.</div>`;

    $("walletHaircutChart").innerHTML = renderWalletHaircutBars(s.holdings);

    $("walletSigsWrap").innerHTML = res.recentSignatures.length
      ? `<table><thead><tr><th>Signature</th><th>Slot</th><th>Time (UTC)</th><th>Result</th></tr></thead><tbody>` +
        res.recentSignatures
          .map(
            (sig) => `<tr>
            <td class="mono"><a href="https://solscan.io/tx/${esc(sig.signature)}" target="_blank" rel="noopener">${esc(sig.signature.slice(0, 10))}…${esc(sig.signature.slice(-6))}</a></td>
            <td class="mono">${sig.slot.toLocaleString()}</td>
            <td class="mono">${sig.blockTime ? new Date(sig.blockTime * 1000).toISOString().slice(5, 16).replace("T", " ") : "—"}</td>
            <td><span class="pill ${sig.err ? "bad" : "ok"}">${sig.err ? "ERR" : "FINALIZED"}</span></td>
          </tr>`
          )
          .join("") +
        `</tbody></table>`
      : `<div class="kpi-sub">No recent Mainnet signatures returned.</div>`;

    $("walletAuditStatus").textContent = `Audited ${target.slice(0, 6)}…${target.slice(-4)}: Paper NAV ${fmtUsd(s.paperNavUsd)} vs Executable Exit ${fmtUsd(s.executableNavUsd)} (-${s.totalHaircutBps.toFixed(1)} bps hidden impact).`;
    if ($("walletTxPreviewBox")) $("walletTxPreviewBox").hidden = true;
    const swappable = s.holdings.find(
      (h) => h.mint !== USDC_MINT && !h.isFrozen && h.paperUsd >= 1 && Number(h.amountRaw) > 0 && h.liquidityStatus !== "NO_ROUTE"
    );
    if ($("btnBuildExitTx")) {
      $("btnBuildExitTx").disabled = !swappable;
      $("btnBuildExitTx").textContent = swappable
        ? `Simulate Jupiter Exit Tx (${swappable.symbol} → USDC)`
        : "Simulate Jupiter Exit Tx";
    }
    if ($("btnExecuteExitWallet")) {
      $("btnExecuteExitWallet").disabled = !swappable;
      $("btnExecuteExitWallet").textContent = swappable
        ? `Sign Exit (${swappable.symbol} → USDC)`
        : "Sign Exit in Wallet";
    }
    renderWalletFillsAudit(target);
  } catch (err) {
    $("walletAuditStatus").textContent = `Wallet scan notice: ${err.message}`;
  }
}

async function selectPool(pool) {
  state.activePool = pool;
  state.feeRate = inferPoolFeeRate(pool.dexId, pool.name);
  const opts = Array.from($("selFee").options);
  let bestOpt = opts[3];
  let bestDiff = 999;
  for (const o of opts) {
    const d = Math.abs(Number(o.value) - state.feeRate);
    if (d < bestDiff) {
      bestDiff = d;
      bestOpt = o;
    }
  }
  $("selFee").value = bestOpt.value;
  state.feeRate = Number(bestOpt.value);
  $("lblFee").textContent = `${(state.feeRate * 100).toFixed(2)}%`;

  renderActiveBanner();
  renderPoolTable();
  setStatus(`Fetching live CoinGecko OHLCV (${state.timeframe}×${state.limit}), trades & Jupiter slippage for ${pool.name}...`);

  state.tokenAudit = null;
  state.tradeFlow = null;
  state.slippage = null;
  renderTokenAuditAndTrades();
  $("jupiterSlippageBox").innerHTML = `<div class="kpi-sub">Querying live Jupiter Swap v1 quotes across $250 / $1k / $5k / $25k...</div>`;

  try {
    const ohlcv = await cg.getPoolOhlcv(pool.address, state.timeframe, state.limit);
    state.candles = ohlcv?.data?.attributes?.ohlcv_list || [];
    recomputeAndRenderBacktest();
    setStatus(`Loaded ${state.candles.length} real CoinGecko ${state.timeframe} candles for ${pool.name}. Running Solana audit & Jupiter quotes...`);
  } catch (err) {
    setStatus(`OHLCV load notice: ${err.message}`);
  }

  Promise.allSettled([
    fetchSolanaTokenAudit(pool.baseMint),
    fetchJupiterSlippageCurve(pool.baseMint, [250, 1000, 5000, 25000]),
  ]).then(([audRes, slipRes]) => {
    if (audRes.status === "fulfilled" && audRes.value) state.tokenAudit = audRes.value;
    if (slipRes.status === "fulfilled" && slipRes.value) {
      state.slippage = slipRes.value;
      $("jupiterSlippageBox").innerHTML = renderSlippageBars(slipRes.value.points);
    }
    renderTokenAuditAndTrades();
    recomputeAndRenderBacktest();
  });

  try {
    const tr = await cg.getPoolTrades(pool.address);
    state.trades = tr?.data || [];
    state.tradeFlow = analyzeTradeFlow(state.trades);
    renderTokenAuditAndTrades();
    recomputeAndRenderBacktest();
    setStatus(`Ready — ${pool.name} verified with ${state.candles.length} CoinGecko candles, ${state.trades.length} swaps & live Jupiter slippage.`);
  } catch {
    setStatus(`Ready — ${pool.name} backtested on ${state.candles.length} real CoinGecko ${state.timeframe} candles + live Jupiter slippage.`);
  }
}

async function loadPoolsFeed(mode, value = "") {
  try {
    let raw;
    let title = "";
    if (mode === "trending") {
      setStatus("Loading live trending Solana DEX pools from CoinGecko Onchain API...");
      raw = await cg.getSolanaTrendingPools(1);
      title = "Trending Solana DEX Pools (CoinGecko Onchain) — Click Any Row to Backtest";
    } else if (mode === "new") {
      setStatus("Loading newly created Solana long-tail pools from CoinGecko...");
      raw = await cg.getSolanaNewPools(1);
      title = "New Solana Long-Tail Pools — High Volatility & Rug Risk Audit";
    } else if (mode === "mint") {
      setStatus(`Comparing all Solana DEX pools for mint ${value.slice(0, 8)}...`);
      raw = await cg.getTokenTopPools(value);
      title = `Cross-DEX Same-Pair Pool Comparator (${value.slice(0, 8)}…${value.slice(-4)})`;
    } else {
      setStatus(`Searching Solana pools for "${value}"...`);
      raw = await cg.searchSolanaPools(value);
      title = `CoinGecko Solana Pool Search: "${value}"`;
    }
    const pools = normalizePoolsResponse(raw);
    state.pools = pools;
    renderPoolTable(title);
    if (pools.length && (!state.activePool || mode === "mint" || mode === "search")) {
      const best = pools.find((x) => x.tvlUsd >= 25000) || pools[0];
      await selectPool(best);
    }
  } catch (err) {
    setStatus(`Pool discovery error: ${err.message}`);
  }
}

function renderLiveAlerts() {
  const wrap = $("alertsFeedWrap");
  const badge = $("macroAlertBadge");
  if (!wrap) return;

  const res = evaluateMarketAlerts({
    xStockRows: state.xStockRows,
    fundingRows: state.fundingRows,
    spreadThresholdBps: state.alertConfig.spreadBps,
    annFundingThresholdPct: state.alertConfig.annFundingPct,
    basisThresholdBps: state.alertConfig.basisBps,
  });
  state.latestAlerts = res;

  if (badge) {
    if (res.totalCount > 0) {
      badge.textContent = String(res.totalCount);
      badge.hidden = false;
    } else {
      badge.hidden = true;
    }
  }

  if (!res.alerts.length) {
    wrap.innerHTML = `<div class="kpi-sub">No live alerts breached your current thresholds (xStocks &ge; ${res.thresholds.spreadThresholdBps} bps · Funding &ge; &plusmn;${res.thresholds.annFundingThresholdPct}% ann. · Basis &ge; ${res.thresholds.basisThresholdBps} bps). Lower thresholds or click <b>Tight</b> to inspect tighter divergences.</div>`;
    return;
  }

  wrap.innerHTML =
    `<div class="kpi-sub" style="margin-bottom:8px;"><b>${res.totalCount} active live alerts</b> (${res.criticalCount} Critical · ${res.actionableCount} Actionable · ${res.watchCount} Watch) across CoinGecko Tokenized Stocks &amp; Perpetual Derivatives:</div>` +
    `<div class="alert-grid">` +
    res.alerts
      .slice(0, 6)
      .map((a, idx) => {
        const pillCls = a.severity === "CRITICAL" ? "bad" : a.severity === "ACTIONABLE" ? "ok" : "warn";
        return `<div class="alert-card ${esc(a.severity)}">
          <div class="alert-card-head">
            <span class="alert-card-title">${esc(a.asset)} <span class="kpi-sub">· ${esc(a.venue)}</span></span>
            <span class="pill ${pillCls}">${esc(a.severity)}</span>
          </div>
          <div class="mono" style="font-size:12.5px;font-weight:700;">${esc(a.metricLabel)} <span class="kpi-sub">(${esc(a.netEdgeLabel)})</span></div>
          <div class="alert-card-meta">${esc(a.summary)}</div>
          <div class="alert-card-foot">
            <span class="kpi-sub"><b>Action:</b> ${esc(a.actionHint)}</span>
            <button class="btn sm" data-log-alert-idx="${idx}" type="button">Log Alert</button>
          </div>
        </div>`;
      })
      .join("") +
    `</div>`;

  wrap.querySelectorAll("button[data-log-alert-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const a = state.latestAlerts?.alerts?.[Number(btn.getAttribute("data-log-alert-idx"))];
      if (!a) return;
      saveDecisionEntry({
        ts: new Date().toISOString(),
        poolName: `[ALERT] ${a.asset}`,
        poolAddress: a.id,
        dex: a.venue,
        rangeLabel: a.metricLabel,
        depositUsd: state.depositUsd,
        cumFeesUsd: 0,
        ilUsd: 0,
        netPnlUsd: 0,
        netPnlPct: 0,
        riskScore: a.severity === "CRITICAL" ? 85 : a.severity === "ACTIONABLE" ? 45 : 30,
      });
      setStatus(`Logged live alert (${a.asset}: ${a.metricLabel}) to Decision Ledger.`);
    });
  });
}

async function loadMacroTab(force = false) {
  if (force) {
    state.xstocksLoaded = false;
    state.fundingLoaded = false;
    state.rwaLoaded = false;
  }

  // 1. Live Solana xStocks Premium/Discount vs Global Tokenized-Stock Reference + Jupiter Price/Swap (429-resilient!)
  if (!state.xstocksLoaded) {
    (async () => {
      try {
        const xPresets = CURATED_STRESS_AND_RWA_POOLS.filter((s) => s.category === "xstock");
        const xMints = xPresets.map((s) => s.mint).filter(Boolean);

        const [curatedRes, cgStocksRes, jupPriceRes] = await Promise.allSettled([
          ensureCuratedPoolsLoaded(),
          cg.getTokenizedStockMarkets(),
          fetchJupiterPrices(xMints),
        ]);

        const curated = curatedRes.status === "fulfilled" && Array.isArray(curatedRes.value) ? curatedRes.value : [];
        const cgStocks = cgStocksRes.status === "fulfilled" && Array.isArray(cgStocksRes.value) ? cgStocksRes.value : [];
        const jupPriceMap = jupPriceRes.status === "fulfilled" && jupPriceRes.value ? jupPriceRes.value : {};

        const jupMap = {};
        await Promise.all(
          xMints.map(async (mint) => {
            const bps = await fetchRoundTripSlippageBps(mint, 2500);
            if (bps != null) jupMap[mint] = bps;
          })
        );

        const rows = analyzeTokenizedStockSpreads({
          solanaPools: curated,
          cgTokenizedStocks: cgStocks,
          jupiterPriceMap: jupPriceMap,
          jupiterRoundTripBpsByMint: jupMap,
          poolFeeBps: 25,
        });

        state.xStockRows = rows;
        if (rows.length) state.xstocksLoaded = true;

        $("xStocksArbWrap").innerHTML = rows.length
          ? `<table><thead><tr>
              <th>Solana xStock Pool</th><th>Solana Price</th><th>Global Ref.</th><th>Spread</th><th>RT Slip ($2.5k)</th><th>Net Edge</th><th>Signal</th><th>Action</th>
            </tr></thead><tbody>` +
            rows
              .map((r) => {
                const sigCls =
                  r.signal === "RICH_ARB" || r.signal === "DISCOUNT_ARB"
                    ? "ok"
                    : r.signal === "PARITY"
                    ? "cyan"
                    : "warn";
                const srcTag = r.priceSource === "Jupiter Price v3 Live" ? " · Jup v3" : "";
                const shortRef =
                  r.refIssuerCount > 1
                    ? `${r.refIssuerCount} issuers${r.underlyingStockPrice ? ` · Eq ${fmtPrice(r.underlyingStockPrice)}` : ""}`
                    : `${r.refLabel.slice(0, 20)}${r.underlyingStockPrice ? ` · Eq ${fmtPrice(r.underlyingStockPrice)}` : ""}`;
                return `<tr>
                  <td><b>${esc(r.poolName)}</b><div class="kpi-sub">Raydium · ${fmtUsd(r.tvlUsd, true)}${esc(srcTag)}</div></td>
                  <td class="mono"><b>${fmtPrice(r.solanaDexPrice)}</b></td>
                  <td class="mono">${fmtPrice(r.refPrice)}<div class="kpi-sub">${esc(shortRef)}</div></td>
                  <td class="mono ${r.spreadBps >= 0 ? "pos" : "neg"}">${r.spreadBps != null ? `${r.spreadBps >= 0 ? "+" : ""}${r.spreadBps.toFixed(1)} bps` : "—"}</td>
                  <td class="mono">${r.rtSlipBps != null ? `${r.rtSlipBps.toFixed(1)} bps` : "—"}</td>
                  <td class="mono ${r.netArbEdgeBps > 5 ? "pos" : "neg"}">${r.netArbEdgeBps != null ? `${r.netArbEdgeBps >= 0 ? "+" : ""}${r.netArbEdgeBps.toFixed(1)} bps` : "—"}</td>
                  <td><span class="pill ${sigCls}">${esc(r.signal.replace(/_/g, " "))}</span></td>
                  <td><button class="btn sm primary" data-backtest-xstock="${esc(r.poolAddress)}" type="button">Backtest</button></td>
                </tr>`;
              })
              .join("") +
            `</tbody></table>`
          : `<div class="kpi-sub">Tokenized stock quotes momentarily rate-limited — click <b>↻ Refresh Live Feeds</b> above to retry.</div>`;

        $("xStocksArbWrap").querySelectorAll("button[data-backtest-xstock]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const addr = btn.getAttribute("data-backtest-xstock");
            const spec = CURATED_STRESS_AND_RWA_POOLS.find((s) => s.address === addr);
            if (spec) loadCuratedStressPool(spec);
          });
        });

        renderLiveAlerts();
      } catch (err) {
        $("xStocksArbWrap").innerHTML = `<div class="kpi-sub">xStocks monitor note: ${esc(err.message)} — click <b>↻ Refresh Live Feeds</b> to retry.</div>`;
      }
    })();
  }

  // 2. Perpetual Funding & Open Interest
  if (!state.fundingLoaded) {
    cg.getDerivativesTickers()
      .then((val) => {
        if (!Array.isArray(val) || !val.length) return;
        state.fundingRows = val;
        state.fundingLoaded = true;
        const interesting = val
          .filter((d) => Number(d.open_interest || 0) > 100000 && d.funding_rate != null)
          .sort((a, b) => Math.abs(Number(b.funding_rate || 0)) - Math.abs(Number(a.funding_rate || 0)))
          .slice(0, 14);
        $("fundingTableWrap").innerHTML =
          `<table><thead><tr><th>Venue</th><th>Symbol</th><th>Price</th><th>Funding (8h)</th><th>Ann. Funding</th><th>Open Interest</th></tr></thead><tbody>` +
          interesting
            .map((d) => {
              const fr = Number(d.funding_rate || 0);
              const ann = fr * 3 * 365;
              return `<tr>
                <td>${esc(d.market)}</td>
                <td class="mono"><b>${esc(d.symbol)}</b></td>
                <td class="mono">${fmtPrice(d.price)}</td>
                <td class="mono ${fr >= 0 ? "pos" : "neg"}">${fr >= 0 ? "+" : ""}${fr.toFixed(4)}%</td>
                <td class="mono ${ann >= 0 ? "pos" : "neg"}">${fmtPct(ann)}</td>
                <td class="mono">${fmtUsd(d.open_interest, true)}</td>
              </tr>`;
            })
            .join("") +
          `</tbody></table>`;
        renderLiveAlerts();
      })
      .catch((err) => {
        $("fundingTableWrap").innerHTML = `<div class="kpi-sub">Derivatives feed note: ${esc(err.message)}</div>`;
      });
  }

  // 3. RWA + Solana Dispersion (progressive render)
  if (!state.rwaLoaded) {
    let rwaData = [];
    let solData = [];
    const renderMarkets = () => {
      const combined = [
        ...(rwaData || []).slice(0, 7).map((x) => ({ ...x, _cat: "RWA" })),
        ...(solData || []).slice(0, 8).map((x) => ({ ...x, _cat: "Solana" })),
      ];
      if (!combined.length) return;
      state.rwaLoaded = true;
      $("rwaTableWrap").innerHTML =
        `<table><thead><tr><th>Asset</th><th>Bucket</th><th>Spot Price</th><th>24h Δ</th><th>7d Δ</th><th>24h Volume</th></tr></thead><tbody>` +
        combined
          .map(
            (c) => `<tr>
            <td><b>${esc(c.symbol?.toUpperCase())}</b> <span class="kpi-sub">${esc(c.name)}</span></td>
            <td><span class="pill ${c._cat === "RWA" ? "cyan" : "violet"}">${esc(c._cat)}</span></td>
            <td class="mono">${fmtPrice(c.current_price)}</td>
            <td class="mono ${(c.price_change_percentage_24h || 0) >= 0 ? "pos" : "neg"}">${fmtPctArrow(c.price_change_percentage_24h || 0)}</td>
            <td class="mono ${(c.price_change_percentage_7d_in_currency || 0) >= 0 ? "pos" : "neg"}">${fmtPctArrow(c.price_change_percentage_7d_in_currency || 0)}</td>
            <td class="mono">${fmtUsd(c.total_volume, true)}</td>
          </tr>`
          )
          .join("") +
        `</tbody></table>`;
    };
    cg.getRwaMarkets().then((v) => { if (Array.isArray(v)) rwaData = v; renderMarkets(); }).catch(() => {});
    cg.getSolanaEcosystemMarkets().then((v) => { if (Array.isArray(v)) solData = v; renderMarkets(); }).catch(() => {});
  }
}

function switchTab(tabId) {
  document.querySelectorAll(".tab-panel").forEach((el) => el.classList.remove("active"));
  document.querySelectorAll(".nav-tabs button").forEach((b) => b.classList.remove("active"));
  const panel = $(`tab-${tabId}`);
  const btn = document.querySelector(`.nav-tabs button[data-tab="${tabId}"]`);
  if (panel) panel.classList.add("active");
  if (btn) btn.classList.add("active");
  if (tabId === "discover") ensureCuratedPoolsLoaded();
  if (tabId === "macro") loadMacroTab();
}

function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function buildMarkdownReport() {
  const p = state.activePool;
  const bt = state.backtest;
  if (!p || !bt?.ok) return "";
  const s = bt.summary;
  const mr = bt.marketRisk;
  const rk = bt.risk;
  return [
    `# SolanaLP Lens Quantitative Risk Report — ${p.name}`,
    ``,
    `- **Generated (UTC):** ${new Date().toISOString()}`,
    `- **DEX / Pool:** ${p.dexName} (\`${p.address}\`)`,
    `- **Data Attribution:** Crypto Price & Market Data via CoinGecko API / GeckoTerminal; Execution Routing via Jupiter Swap v1`,
    ``,
    `## Position & Real-OHLCV Backtest Summary (${bt.assumptions.elapsedDays.toFixed(1)} days)`,
    `- **Deposit:** ${fmtUsd(state.depositUsd)} | **Range:** ${state.isFullRange ? "Full Range" : `±${state.rangePct}% (${fmtPrice(s.pLower)} to ${fmtPrice(s.pUpper)})`}`,
    `- **Net LP PnL:** ${fmtUsd(s.netPnlUsd)} (${fmtPct(s.netPnlPct)}) vs **HODL:** ${fmtUsd(s.hodlPnlUsd)} (${fmtPct(s.hodlPnlPct)})`,
    `- **Alpha vs HODL:** ${fmtUsd(s.alphaVsHodlUsd)} | **Gross Fees:** +${fmtUsd(s.cumFeesUsd)} (${s.grossFeeAprPct.toFixed(1)}% ann.)`,
    `- **Impermanent Loss:** ${fmtUsd(s.ilUsd)} (${fmtPct(s.ilPct)}) | **Execution Slippage + Tx Costs:** -${fmtUsd(s.totalExecutionCostUsd)}`,
    `- **Time In-Range:** ${s.inRangePct.toFixed(1)}% | **Realized Vol:** ${mr.annualizedVolPct.toFixed(1)}% | **Max Drawdown:** -${s.lpMaxDrawdownPct.toFixed(1)}%`,
    `- **VaR(95%):** -${mr.var95Pct.toFixed(2)}% | **CVaR(95%):** -${mr.cvar95Pct.toFixed(2)}% | **Composite Risk:** ${rk.score}/100 (${rk.grade})`,
    ``,
    `## Risk Flags`,
    ...(rk.flags.length ? rk.flags.map((f) => `- **[${f.severity}] ${f.code}:** ${f.text}`) : ["- None (Clean)"]),
  ].join("\n");
}

function wireEvents() {
  document.querySelectorAll(".nav-tabs button").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.getAttribute("data-tab")));
  });

  $("inpDeposit").addEventListener("input", (e) => {
    const v = Math.max(50, Number(e.target.value) || 2000);
    state.depositUsd = v;
    $("lblDeposit").textContent = fmtUsd(v);
    recomputeAndRenderBacktest();
  });

  $("selFee").addEventListener("change", (e) => {
    state.feeRate = Number(e.target.value) || 0.0025;
    $("lblFee").textContent = `${(state.feeRate * 100).toFixed(2)}%`;
    recomputeAndRenderBacktest();
  });

  $("inpRange").addEventListener("input", (e) => {
    state.isFullRange = false;
    state.rangePct = Number(e.target.value) || 20;
    $("lblRange").textContent = `±${state.rangePct}%`;
    document.querySelectorAll("#rangePresets .chip").forEach((c) => c.classList.remove("active"));
    recomputeAndRenderBacktest();
  });

  document.querySelectorAll("#rangePresets .chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.querySelectorAll("#rangePresets .chip").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      const val = chip.getAttribute("data-range");
      if (val === "full") {
        state.isFullRange = true;
        $("lblRange").textContent = "Full Range (x*y=k)";
      } else {
        state.isFullRange = false;
        state.rangePct = Number(val);
        $("inpRange").value = String(state.rangePct);
        $("lblRange").textContent = `±${state.rangePct}%`;
      }
      recomputeAndRenderBacktest();
    });
  });

  $("selTimeframe").addEventListener("change", async (e) => {
    const [tf, lim] = String(e.target.value).split(":");
    state.timeframe = tf;
    state.limit = Number(lim) || 168;
    if (state.activePool) {
      setStatus(`Loading ${state.limit} ${state.timeframe} candles from CoinGecko...`);
      try {
        const ohlcv = await cg.getPoolOhlcv(state.activePool.address, state.timeframe, state.limit);
        state.candles = ohlcv?.data?.attributes?.ohlcv_list || [];
        recomputeAndRenderBacktest();
        setStatus(`Updated ${state.activePool.name} with ${state.candles.length} real CoinGecko ${state.timeframe} candles.`);
      } catch (err) {
        setStatus(`OHLCV refresh note: ${err.message}`);
      }
    }
  });

  $("inpSlip").addEventListener("input", (e) => {
    state.slippageBps = Math.max(0, Number(e.target.value) || 0);
    $("lblSlip").textContent = `${state.slippageBps} bps`;
    recomputeAndRenderBacktest();
  });

  $("btnApplyJupSlip").addEventListener("click", () => {
    const pts = state.slippage?.points || [];
    const nearest = pts.reduce(
      (best, p) => (p.priceImpactBps != null && (!best || Math.abs(p.usd - state.depositUsd) < Math.abs(best.usd - state.depositUsd)) ? p : best),
      null
    );
    if (nearest && nearest.priceImpactBps != null) {
      state.slippageBps = Math.max(5, Math.round(nearest.priceImpactBps));
      $("inpSlip").value = String(state.slippageBps);
      $("lblSlip").textContent = `${state.slippageBps} bps`;
      recomputeAndRenderBacktest();
      switchTab("planner");
      setStatus(`Applied live Jupiter execution impact (${state.slippageBps} bps/side) to backtester.`);
    }
  });

  $("btnPoolSearch").addEventListener("click", () => {
    const q = $("inpPoolSearch").value.trim();
    if (q) loadPoolsFeed(q.length >= 32 && !q.includes(" ") ? "mint" : "search", q);
  });
  $("inpPoolSearch").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("btnPoolSearch").click();
  });

  document.querySelectorAll("#tokenQuickChips .chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.querySelectorAll("#tokenQuickChips .chip").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      const feed = chip.getAttribute("data-feed");
      const mint = chip.getAttribute("data-mint");
      if (feed) loadPoolsFeed(feed);
      else if (mint) loadPoolsFeed("mint", mint);
    });
  });

  $("btnAuditWallet").addEventListener("click", () => {
    const addr = $("inpWalletAddr").value.trim();
    if (addr) runWalletExitAudit(addr);
  });
  $("inpWalletAddr").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("btnAuditWallet").click();
  });
  $("btnAuditLiveTrader").addEventListener("click", () => {
    const liveTrader =
      state.trades.find((t) => t?.attributes?.tx_from_address)?.attributes?.tx_from_address ||
      FALLBACK_ACTIVE_TRADER;
    runWalletExitAudit(liveTrader);
  });

  $("btnShareLink").addEventListener("click", async () => {
    const p = state.activePool;
    const params = new URLSearchParams({
      pool: p?.address || "",
      deposit: String(state.depositUsd),
      range: state.isFullRange ? "full" : String(state.rangePct),
      tf: `${state.timeframe}:${state.limit}`,
      slip: String(state.slippageBps),
    });
    const url = `${window.location.origin}${window.location.pathname}#${params.toString()}`;
    window.history.replaceState(null, "", `#${params.toString()}`);
    try {
      await navigator.clipboard.writeText(url);
      setStatus(`Copied shareable analysis permalink to clipboard!`);
    } catch {
      setStatus(`Updated shareable URL hash: #${params.toString()}`);
    }
  });

  $("btnLogDecision").addEventListener("click", () => {
    const bt = state.backtest;
    const p = state.activePool;
    if (!bt?.ok || !p) return;
    saveDecisionEntry({
      ts: new Date().toISOString(),
      poolName: p.name,
      poolAddress: p.address,
      dex: p.dexName,
      rangeLabel: state.isFullRange ? "Full" : `±${state.rangePct}%`,
      depositUsd: state.depositUsd,
      cumFeesUsd: bt.summary.cumFeesUsd,
      ilUsd: bt.summary.ilUsd,
      netPnlUsd: bt.summary.netPnlUsd,
      netPnlPct: bt.summary.netPnlPct,
      riskScore: bt.risk.score,
    });
    setStatus(`Logged ${p.name} (${state.isFullRange ? "Full" : `±${state.rangePct}%`}) to Decision Ledger.`);
  });

  $("btnExportJson").addEventListener("click", () => {
    if (!state.backtest?.ok) return;
    const payload = {
      tool: "SolanaLP Lens v3.0",
      attribution: "Crypto Price & Market Data via CoinGecko API / GeckoTerminal; Execution via Jupiter Swap v1",
      exportedAtUtc: new Date().toISOString(),
      pool: state.activePool,
      backtest: { ...state.backtest, series: state.backtest.series.slice(-200) },
      rangeFrontier: state.frontier,
      rebalanceDrag: state.rebalanceDrag,
      executionQuality: state.execQuality,
      liveAlerts: state.latestAlerts,
      tokenAudit: state.tokenAudit,
      tradeFlow: state.tradeFlow,
      jupiterSlippage: state.slippage,
    };
    downloadFile(`solanalp_${state.activePool?.baseSymbol || "pool"}_audit.json`, JSON.stringify(payload, null, 2), "application/json");
  });

  $("btnExportCsv").addEventListener("click", () => {
    const ser = state.backtest?.series || [];
    if (!ser.length) return;
    const header = "timestamp_utc,open,high,low,close,volume_usd,in_range_frac,cum_fees_usd,lp_net_usd,hodl_usd,il_pct\n";
    const rows = ser
      .map(
        (r) =>
          `${new Date(r.ts * 1000).toISOString()},${r.open},${r.high},${r.low},${r.close},${r.volumeUsd},${r.inRangeFrac.toFixed(4)},${r.cumFeesUsd.toFixed(4)},${r.lpNetUsd.toFixed(4)},${r.hodlUsd.toFixed(4)},${r.ilPct.toFixed(4)}`
      )
      .join("\n");
    downloadFile(`solanalp_${state.activePool?.baseSymbol || "pool"}_series.csv`, header + rows, "text/csv");
  });

  $("btnExportMd").addEventListener("click", () => {
    const md = buildMarkdownReport();
    if (md) downloadFile(`solanalp_${state.activePool?.baseSymbol || "pool"}_report.md`, md, "text/markdown");
  });

  $("connectWalletBtn").addEventListener("click", async () => {
    const res = await connectSolanaWallet();
    if (res.ok) {
      state.walletAddress = res.publicKey;
      $("walletBadge").textContent = `${res.walletName}: ${res.publicKey.slice(0, 6)}…${res.publicKey.slice(-4)}`;
      $("connectWalletBtn").textContent = `${res.publicKey.slice(0, 4)}…${res.publicKey.slice(-4)}`;
      renderExecutionLinks();
      switchTab("wallet");
      runWalletExitAudit(res.publicKey);
    } else {
      setStatus(res.error);
      switchTab("wallet");
    }
  });

  $("btnSaveCgKey").addEventListener("click", () => {
    cg.setApiConfig($("inpCgKey").value, $("selCgTier").value);
    setStatus(`CoinGecko client switched to ${cg.getApiConfig().tier.toUpperCase()} mode (sessionStorage only).`);
  });

  $("btnClearCache").addEventListener("click", () => {
    cg.clearCache();
    setStatus("Cleared CoinGecko local cache.");
  });

  $("btnThemeToggle")?.addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
    applyTheme(cur === "light" ? "dark" : "light");
  });

  // v3.0 1-Click Judge Shortcuts
  $("btnQuickCrash")?.addEventListener("click", () => {
    const mel = CURATED_STRESS_AND_RWA_POOLS[0];
    if (mel) loadCuratedStressPool(mel);
  });
  $("btnQuickWallet")?.addEventListener("click", () => {
    switchTab("wallet");
    const liveTrader =
      state.trades.find((t) => t?.attributes?.tx_from_address)?.attributes?.tx_from_address ||
      FALLBACK_ACTIVE_TRADER;
    runWalletExitAudit(liveTrader);
  });
  $("btnQuickXstocks")?.addEventListener("click", () => {
    switchTab("macro");
    loadMacroTab(false);
  });

  // v3.0 Tab 4 Live Jupiter Exit Swap Transaction Preview (Safe dry-run; never auto-signs)
  $("btnBuildExitTx")?.addEventListener("click", async () => {
    const holdings = state.walletAudit?.summary?.holdings || [];
    const target = holdings.find(
      (h) => h.mint !== USDC_MINT && !h.isFrozen && h.paperUsd >= 1 && Number(h.amountRaw) > 0 && h.liquidityStatus !== "NO_ROUTE"
    );
    const box = $("walletTxPreviewBox");
    if (!target || !box) return;
    box.hidden = false;
    box.innerHTML = `Building live Solana Mainnet exit transaction via Jupiter Swap v1 for <b>${esc(target.symbol)} → USDC</b>…`;
    try {
      const pubkey = state.walletAddress || state.walletAudit?.walletAddress || "";
      const prev = await buildJupiterSwapPreview({
        inputMint: target.mint,
        outputMint: USDC_MINT,
        amountRaw: target.amountRaw,
        userPublicKey: pubkey,
        slippageBps: 150,
      });
      const outUsdc = Number(prev.outAmountRaw || 0) / 1_000_000;
      const txBytes = prev.swapTransactionBase64 ? Math.round((prev.swapTransactionBase64.length * 3) / 4) : 0;
      box.innerHTML = `
        <div><b>Live Jupiter Swap v1 Exit Preview (${esc(target.symbol)} → USDC):</b> Expected Out <span class="mono pos"><b>${fmtUsd(outUsdc)}</b></span> · Impact <span class="mono">${prev.priceImpactBps.toFixed(1)} bps</span> · Route: <span class="mono">${esc(prev.routeLabels.join(" → ") || "Jupiter Aggregator")}</span></div>
        <div class="kpi-sub" style="margin-top:4px;">${
          txBytes
            ? `Serialized Solana VersionedTransaction built (${txBytes} bytes, valid until block height ${prev.lastValidBlockHeight || "latest"}) — ready for Phantom/Solflare confirmation (dry-run only; never auto-signed).`
            : `Live quote verified — connect Phantom/Solflare to build & sign the serialized Solana transaction.`
        } · <a href="https://jup.ag/swap/${esc(target.mint)}-${USDC_MINT}" target="_blank" rel="noopener">Open in Jupiter →</a></div>
      `;
    } catch (err) {
      box.innerHTML = `Exit swap preview notice: ${esc(err.message)}`;
    }
  });

  // v4.0 Tab 4 Direct Phantom/Solflare Wallet Exit Signing (explicit user confirmation only)
  $("btnExecuteExitWallet")?.addEventListener("click", async () => {
    const holdings = state.walletAudit?.summary?.holdings || [];
    const target = holdings.find(
      (h) => h.mint !== USDC_MINT && !h.isFrozen && h.paperUsd >= 1 && Number(h.amountRaw) > 0 && h.liquidityStatus !== "NO_ROUTE"
    );
    const box = $("walletTxPreviewBox");
    if (!target || !box) return;
    box.hidden = false;
    const provider = window.phantom?.solana || window.solflare || window.backpack || window.solana;
    if (!provider) {
      box.innerHTML = `No browser Solana wallet detected — simulating dry-run exit tx for <b>${esc(target.symbol)} → USDC</b> first or open directly in <a href="https://jup.ag/swap/${esc(target.mint)}-${USDC_MINT}" target="_blank" rel="noopener">Jupiter ↗</a>.`;
      $("btnBuildExitTx")?.click();
      return;
    }
    try {
      if (!state.walletAddress) {
        const cRes = await connectSolanaWallet();
        if (cRes.ok) {
          state.walletAddress = cRes.publicKey;
          $("walletBadge").textContent = `${cRes.walletName}: ${cRes.publicKey.slice(0, 6)}…${cRes.publicKey.slice(-4)}`;
          $("connectWalletBtn").textContent = `${cRes.publicKey.slice(0, 4)}…${cRes.publicKey.slice(-4)}`;
        }
      }
      const pubkey = state.walletAddress || "";
      if (!pubkey) throw new Error("Connect your Phantom/Solflare wallet first.");
      box.textContent = `Building serialized VersionedTransaction for ${target.symbol} → USDC…`;
      const prev = await buildJupiterSwapPreview({
        inputMint: target.mint,
        outputMint: USDC_MINT,
        amountRaw: target.amountRaw,
        userPublicKey: pubkey,
        slippageBps: 150,
      });
      if (!prev.swapTransactionBase64) throw new Error("Jupiter swap transaction payload unavailable.");
      const bin = atob(prev.swapTransactionBase64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const txObj = window.solanaWeb3?.VersionedTransaction ? window.solanaWeb3.VersionedTransaction.deserialize(bytes) : null;
      if (!txObj || typeof provider.signAndSendTransaction !== "function") {
        box.innerHTML = `Serialized VersionedTransaction ready (${bytes.length} bytes) — open <a href="https://jup.ag/swap/${esc(target.mint)}-${USDC_MINT}" target="_blank" rel="noopener">Jupiter ↗</a> to execute with ${esc(pubkey.slice(0, 6))}…${esc(pubkey.slice(-4))}.`;
        return;
      }
      box.textContent = `Awaiting explicit wallet confirmation for ${target.symbol} → USDC…`;
      const sent = await provider.signAndSendTransaction(txObj);
      const sig = sent?.signature || String(sent || "");
      box.innerHTML = `<b>Submitted Exit Transaction!</b> <a href="https://solscan.io/tx/${esc(sig)}" target="_blank" rel="noopener"><code>${esc(sig)}</code> ↗</a>`;
    } catch (err) {
      box.innerHTML = `Wallet exit notice: ${esc(err.message)}`;
    }
  });

  // v3.0 Tab 5 Live Alert Threshold Controls & Refresh
  const syncAlertInputs = () => {
    state.alertConfig.spreadBps = Math.max(2, Number($("inpAlertSpread")?.value) || 15);
    state.alertConfig.annFundingPct = Math.max(5, Number($("inpAlertFunding")?.value) || 35);
    state.alertConfig.basisBps = Math.max(5, Number($("inpAlertBasis")?.value) || 40);
    renderLiveAlerts();
  };
  $("inpAlertSpread")?.addEventListener("input", syncAlertInputs);
  $("inpAlertFunding")?.addEventListener("input", syncAlertInputs);
  $("inpAlertBasis")?.addEventListener("input", syncAlertInputs);

  document.querySelectorAll("#alertPresetChips .chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.querySelectorAll("#alertPresetChips .chip").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      const mode = chip.getAttribute("data-alert-preset");
      const presets = {
        tight: { s: 10, f: 20, b: 25 },
        balanced: { s: 15, f: 35, b: 40 },
        extreme: { s: 30, f: 75, b: 80 },
      };
      const cfg = presets[mode] || presets.balanced;
      if ($("inpAlertSpread")) $("inpAlertSpread").value = String(cfg.s);
      if ($("inpAlertFunding")) $("inpAlertFunding").value = String(cfg.f);
      if ($("inpAlertBasis")) $("inpAlertBasis").value = String(cfg.b);
      syncAlertInputs();
    });
  });

  $("btnRefreshMacro")?.addEventListener("click", () => {
    setStatus("Refreshing live CoinGecko xStocks, Jupiter Price v3, Perpetual Funding & RWA feeds...");
    loadMacroTab(true);
  });
}

function applyTheme(mode) {
  const theme = mode === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", theme);
  if ($("themeIcon")) $("themeIcon").textContent = theme === "light" ? "🌙" : "☀";
  if ($("themeLabel")) $("themeLabel").textContent = theme === "light" ? "Moon Night" : "Moon Light";
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {}
}

async function bootstrap() {
  const qs = new URLSearchParams(window.location.search || "");
  const savedTheme = (() => { try { return localStorage.getItem(THEME_KEY); } catch { return null; } })();
  applyTheme(qs.get("theme") === "dark" ? "dark" : qs.get("theme") === "light" ? "light" : savedTheme || "light");
  wireEvents();
  renderDecisionLog();
  renderStressPresets();
  updateTelemetryUI(cg.getTelemetry());

  // Parse optional shareable hash permalink (#pool=...&deposit=...&range=...&tf=...&slip=...)
  const hash = (window.location.hash || "").replace(/^#/, "");
  if (hash) {
    const p = new URLSearchParams(hash);
    if (p.get("deposit")) {
      state.depositUsd = Math.max(50, Number(p.get("deposit")) || 2000);
      $("inpDeposit").value = String(state.depositUsd);
      $("lblDeposit").textContent = fmtUsd(state.depositUsd);
    }
    if (p.get("range")) {
      if (p.get("range") === "full") {
        state.isFullRange = true;
        $("lblRange").textContent = "Full Range (x*y=k)";
      } else {
        state.rangePct = Math.max(3, Math.min(85, Number(p.get("range")) || 20));
        $("inpRange").value = String(state.rangePct);
        $("lblRange").textContent = `±${state.rangePct}%`;
      }
    }
    if (p.get("slip")) {
      state.slippageBps = Math.max(0, Number(p.get("slip")) || 25);
      $("inpSlip").value = String(state.slippageBps);
      $("lblSlip").textContent = `${state.slippageBps} bps`;
    }
    if (p.get("tf") && p.get("tf").includes(":")) {
      const [tf, lim] = p.get("tf").split(":");
      state.timeframe = tf === "day" ? "day" : "hour";
      state.limit = Number(lim) || 168;
      $("selTimeframe").value = `${state.timeframe}:${state.limit}`;
    }
    if (p.get("pool")) {
      try {
        const raw = await cg.getMultiPools([p.get("pool")]);
        const found = normalizePoolsResponse(raw);
        if (found.length) {
          state.pools = found;
          renderPoolTable("Shared Solana Pool Analysis");
          await selectPool(found[0]);
          return;
        }
      } catch {}
    }
  }
  await loadPoolsFeed("trending");
}

bootstrap();
