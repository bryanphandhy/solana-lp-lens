/**
 * SolanaLP Lens — Main Interactive Application Controller.
 * Orchestrates live CoinGecko Onchain + v3 APIs, Jupiter Swap v1 / Token v2 audits,
 * CLMM Real-OHLCV Backtester, Decision Log, and JSON/CSV exports.
 */
import { CoinGeckoClient, normalizePoolsResponse } from "../api/coingecko.js";
import {
  buildSolanaExecutionLinks,
  connectSolanaWallet,
  fetchJupiterSlippageCurve,
  fetchSolanaTokenAudit,
} from "../api/solana.js";
import { inferPoolFeeRate, runLpBacktest } from "../math/backtest.js";
import { generatePayoffCurve } from "../math/clmm.js";
import { analyzeTradeFlow } from "../math/risk.js";
import {
  fmtPct,
  fmtPrice,
  fmtUsd,
  renderEquityVsHodlChart,
  renderPayoffIlChart,
  renderPriceRangeChart,
  renderSlippageBars,
} from "./charts.js";

const DECISION_KEY = "solanalp_decision_log_v1";

const cg = new CoinGeckoClient();
const state = {
  pools: [],
  activePool: null,
  candles: [],
  trades: [],
  tradeFlow: null,
  tokenAudit: null,
  slippage: null,
  backtest: null,
  depositUsd: 2000,
  feeRate: 0.0025,
  rangePct: 20,
  isFullRange: false,
  timeframe: "hour",
  limit: 168,
  slippageBps: 25,
  macroLoaded: false,
  walletAddress: "",
};

const $ = (id) => document.getElementById(id);

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
}

function setStatus(msg) {
  $("statusText").textContent = msg;
}

function updateTelemetryUI(snap) {
  $("apiTierBadge").textContent = `CoinGecko: ${snap.tier.toUpperCase()}`;
  $("cacheBadge").textContent = `Cache: ${snap.cacheHits} hits (${snap.hitRatePct.toFixed(0)}%) · ${snap.liveRequests} live`;
  const rows = snap.recent || [];
  $("telemetryTableWrap").innerHTML = rows.length
    ? `<table><thead><tr><th>Time (UTC)</th><th>Endpoint</th><th>Source</th><th>HTTP</th><th>Latency</th></tr></thead><tbody>` +
      rows
        .map(
          (r) => `<tr>
          <td class="mono">${esc(r.ts.slice(11, 19))}</td>
          <td class="mono">${esc(r.endpoint)}</td>
          <td><span class="pill ${r.source === "CACHE" ? "ok" : r.source === "LIVE" ? "cyan" : "bad"}">${esc(r.source)}</span></td>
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
  const links = buildSolanaExecutionLinks(p);
  $("activePoolTitle").innerHTML = `
    <span>${esc(p.name)}</span>
    <span class="pill violet">${esc(p.dexName)}</span>
    <span class="pill ${p.priceChange24h >= 0 ? "ok" : "bad"}">24h ${fmtPct(p.priceChange24h)}</span>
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
    <a class="btn sm primary" href="${esc(links.dexLpUrl)}" target="_blank" rel="noopener">${esc(links.dexLabel)}</a>
  `;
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
          <td class="mono ${p.priceChange24h >= 0 ? "pos" : "neg"}">${fmtPct(p.priceChange24h)}</td>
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

function recomputeAndRenderBacktest() {
  const p = state.activePool;
  if (!p || !state.candles.length) return;

  const bt = runLpBacktest({
    candles: state.candles,
    depositUsd: state.depositUsd,
    poolTvlUsd: p.tvlUsd,
    feeRate: state.feeRate,
    lowerPct: state.rangePct,
    upperPct: state.rangePct,
    isFullRange: state.isFullRange,
    entrySlippageBps: state.slippageBps,
    exitSlippageBps: state.slippageBps,
    solanaTxFeeUsd: 0.35,
    timeframe: state.timeframe,
    tokenAudit: state.tokenAudit,
    tradeFlow: state.tradeFlow,
  });
  state.backtest = bt;
  if (!bt.ok) {
    $("plannerKpis").innerHTML = `<div class="card">${esc(bt.error)}</div>`;
    return;
  }

  const s = bt.summary;
  const mr = bt.marketRisk;
  const rk = bt.risk;

  $("plannerKpis").innerHTML = `
    <div class="card">
      <h3>Net LP PnL (${bt.assumptions.elapsedDays.toFixed(1)}d)</h3>
      <div class="kpi-val ${s.netPnlUsd >= 0 ? "pos" : "neg"}">${fmtUsd(s.netPnlUsd)}</div>
      <div class="kpi-sub">${fmtPct(s.netPnlPct)} · Final ${fmtUsd(s.finalLpNetUsd)}</div>
    </div>
    <div class="card">
      <h3>Alpha vs HODL (Same Deposit)</h3>
      <div class="kpi-val ${s.alphaVsHodlUsd >= 0 ? "pos" : "neg"}">${fmtUsd(s.alphaVsHodlUsd)}</div>
      <div class="kpi-sub">HODL: ${fmtUsd(s.hodlPnlUsd)} (${fmtPct(s.hodlPnlPct)})</div>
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
    <div style="margin-top:5px;"><b>Range Bounds:</b> ${state.isFullRange ? "Full Range [0, ∞)" : `${fmtPrice(s.pLower)} → ${fmtPrice(s.pUpper)}`}</div>
    <div style="margin-top:5px;"><b>Active Share Cap:</b> ${bt.assumptions.effectiveFeeSharePct.toFixed(3)}% of pool fees (concentration boost capped at ${bt.assumptions.activeShareBoost.toFixed(2)}x for realism)</div>
    <div style="margin-top:5px;"><b>Execution Costs Deducted:</b> ${bt.assumptions.entrySlippageBps} bps in + ${bt.assumptions.exitSlippageBps} bps out + $${bt.assumptions.solanaTxFeeUsd.toFixed(2)} Solana tx = <b>${fmtUsd(s.totalExecutionCostUsd)}</b></div>
    <div style="margin-top:5px;"><b>Cost Break-Even:</b> ${s.breakEvenDaysForCosts != null ? `${s.breakEvenDaysForCosts.toFixed(2)} days` : "N/A (no in-range fees)"} · <b>Candles:</b> ${bt.assumptions.candlesCount} real CoinGecko ${bt.assumptions.timeframe} bars</div>
  `;

  $("chartPriceRange").innerHTML = renderPriceRangeChart(bt.series, s.pLower, s.pUpper, state.isFullRange);
  $("chartEquity").innerHTML = renderEquityVsHodlChart(bt.series);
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
  const links = buildSolanaExecutionLinks(p);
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
      <a class="btn" href="${esc(links.solscanTokenUrl)}" target="_blank" rel="noopener">Audit Token on Solscan</a>
    </div>
    <div class="kpi-sub">Solana Pay / Action Reference URI:</div>
    <div class="formula-box" style="margin-top:4px;font-size:11px;">${esc(links.solanaPayUri)}</div>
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
  } catch (err) {
    setStatus(`Loaded ${pool.name} OHLCV (${state.candles.length} candles). Trades note: ${err.message}`);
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

async function loadMacroTab() {
  if (state.macroLoaded) return;
  state.macroLoaded = true;

  cg.getDerivativesTickers()
    .then((val) => {
      if (!Array.isArray(val)) return;
      const interesting = val
        .filter((d) => Number(d.open_interest || 0) > 100000 && d.funding_rate != null)
        .sort((a, b) => Math.abs(Number(b.funding_rate || 0)) - Math.abs(Number(a.funding_rate || 0)))
        .slice(0, 16);
      $("fundingTableWrap").innerHTML =
        `<table><thead><tr><th>Venue</th><th>Symbol</th><th>Price</th><th>Funding (8h)</th><th>Ann. Funding</th><th>Basis</th><th>Open Interest</th></tr></thead><tbody>` +
        interesting
          .map((d) => {
            const fr = Number(d.funding_rate || 0);
            const ann = fr * 3 * 365;
            const basis = Number(d.basis || 0);
            return `<tr>
              <td>${esc(d.market)}</td>
              <td class="mono"><b>${esc(d.symbol)}</b></td>
              <td class="mono">${fmtPrice(d.price)}</td>
              <td class="mono ${fr >= 0 ? "pos" : "neg"}">${fr >= 0 ? "+" : ""}${fr.toFixed(4)}%</td>
              <td class="mono ${ann >= 0 ? "pos" : "neg"}">${fmtPct(ann)}</td>
              <td class="mono">${fmtPct(basis)}</td>
              <td class="mono">${fmtUsd(d.open_interest, true)}</td>
            </tr>`;
          })
          .join("") +
        `</tbody></table>`;
    })
    .catch((err) => {
      $("fundingTableWrap").innerHTML = `<div class="kpi-sub">Derivatives feed note: ${esc(err.message)}</div>`;
    });

  const renderMarkets = (rwaList, solList) => {
    const combined = [
      ...(rwaList || []).slice(0, 8).map((x) => ({ ...x, _cat: "RWA" })),
      ...(solList || []).slice(0, 10).map((x) => ({ ...x, _cat: "Solana" })),
    ];
    if (!combined.length) return;
    $("rwaTableWrap").innerHTML =
      `<table><thead><tr><th>Asset</th><th>Bucket</th><th>Spot Price</th><th>24h Δ</th><th>7d Δ</th><th>24h Volume</th><th>MCap</th></tr></thead><tbody>` +
      combined
        .map(
          (c) => `<tr>
          <td><b>${esc(c.symbol?.toUpperCase())}</b> <span class="kpi-sub">${esc(c.name)}</span></td>
          <td><span class="pill ${c._cat === "RWA" ? "cyan" : "violet"}">${esc(c._cat)}</span></td>
          <td class="mono">${fmtPrice(c.current_price)}</td>
          <td class="mono ${(c.price_change_percentage_24h || 0) >= 0 ? "pos" : "neg"}">${fmtPct(c.price_change_percentage_24h || 0)}</td>
          <td class="mono ${(c.price_change_percentage_7d_in_currency || 0) >= 0 ? "pos" : "neg"}">${fmtPct(c.price_change_percentage_7d_in_currency || 0)}</td>
          <td class="mono">${fmtUsd(c.total_volume, true)}</td>
          <td class="mono">${fmtUsd(c.market_cap, true)}</td>
        </tr>`
        )
        .join("") +
      `</tbody></table>`;
  };

  let rwaData = [];
  let solData = [];
  cg.getRwaMarkets()
    .then((v) => {
      if (Array.isArray(v)) rwaData = v;
      renderMarkets(rwaData, solData);
    })
    .catch(() => {});
  cg.getSolanaEcosystemMarkets()
    .then((v) => {
      if (Array.isArray(v)) solData = v;
      renderMarkets(rwaData, solData);
    })
    .catch((err) => {
      if (!rwaData.length) $("rwaTableWrap").innerHTML = `<div class="kpi-sub">Markets feed note: ${esc(err.message)}</div>`;
    });
}

function switchTab(tabId) {
  document.querySelectorAll(".tab-panel").forEach((el) => el.classList.remove("active"));
  document.querySelectorAll(".nav-tabs button").forEach((b) => b.classList.remove("active"));
  const panel = $(`tab-${tabId}`);
  const btn = document.querySelector(`.nav-tabs button[data-tab="${tabId}"]`);
  if (panel) panel.classList.add("active");
  if (btn) btn.classList.add("active");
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
      tool: "SolanaLP Lens",
      exportedAtUtc: new Date().toISOString(),
      pool: state.activePool,
      backtest: { ...state.backtest, series: state.backtest.series.slice(-200) },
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

  $("connectWalletBtn").addEventListener("click", async () => {
    const res = await connectSolanaWallet();
    if (res.ok) {
      state.walletAddress = res.publicKey;
      $("walletBadge").textContent = `${res.walletName}: ${res.publicKey.slice(0, 6)}…${res.publicKey.slice(-4)}`;
      $("connectWalletBtn").textContent = `${res.publicKey.slice(0, 4)}…${res.publicKey.slice(-4)}`;
      renderExecutionLinks();
    } else {
      setStatus(res.error);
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
}

// Bootstrap
wireEvents();
renderDecisionLog();
updateTelemetryUI(cg.getTelemetry());
loadPoolsFeed("trending");
