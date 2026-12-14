export function fmtUsd(v, compact = false) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "—";
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  if (compact) {
    if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
    if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  }
  if (abs >= 1) return `${sign}$${abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (abs >= 0.001) return `${sign}$${abs.toFixed(5)}`;
  if (abs === 0) return "$0.00";
  return `${sign}$${abs.toExponential(2)}`;
}

export function fmtPrice(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return "—";
  if (n >= 100) return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (n >= 1) return `$${n.toFixed(4)}`;
  if (n >= 0.0001) return `$${n.toFixed(6)}`;
  return `$${n.toExponential(3)}`;
}

export function fmtPct(v, signed = true) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "—";
  const sign = signed && n > 0 ? "+" : "";
  return `${sign}${n.toFixed(2)}%`;
}

export function fmtPctArrow(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "—";
  if (Math.abs(n) < 0.005) return "0.00%";
  return `${n > 0 ? "▲" : "▼"} ${Math.abs(n).toFixed(2)}%`;
}

function polyline(pts) {
  return pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
}

function areaPath(pts, baseY) {
  if (!pts.length) return "";
  const first = pts[0];
  const last = pts[pts.length - 1];
  return (
    `M ${first[0].toFixed(1)} ${baseY.toFixed(1)} ` +
    pts.map(([x, y]) => `L ${x.toFixed(1)} ${y.toFixed(1)}`).join(" ") +
    ` L ${last[0].toFixed(1)} ${baseY.toFixed(1)} Z`
  );
}

export function renderPriceRangeChart(series, pLower, pUpper, isFullRange) {
  if (!series || series.length < 2) {
    return `<div class="chart-empty">Select a Solana pool to load real CoinGecko OHLCV history.</div>`;
  }
  const W = 640;
  const H = 230;
  const pad = { l: 66, r: 16, t: 18, b: 28 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const lows = series.map((s) => s.low);
  const highs = series.map((s) => s.high);
  let yMin = Math.min(...lows);
  let yMax = Math.max(...highs);
  if (!isFullRange && Number.isFinite(pLower) && Number.isFinite(pUpper)) {
    yMin = Math.min(yMin, pLower * 0.96);
    yMax = Math.max(yMax, pUpper * 1.04);
  }
  if (yMax <= yMin) {
    yMin *= 0.9;
    yMax *= 1.1;
  }
  const xAt = (i) => pad.l + (i / (series.length - 1)) * plotW;
  const yAt = (v) => pad.t + plotH - ((v - yMin) / (yMax - yMin)) * plotH;

  const closePts = series.map((s, i) => [xAt(i), yAt(s.close)]);
  const entryY = yAt(series[0].open);
  const isUp = series[series.length - 1].close >= series[0].open;
  const lineStroke = isUp ? "var(--chart-price)" : "var(--cg-red)";

  let rangeBand = "";
  if (!isFullRange) {
    const yHi = Math.max(pad.t, Math.min(pad.t + plotH, yAt(pUpper)));
    const yLo = Math.max(pad.t, Math.min(pad.t + plotH, yAt(pLower)));
    const tightBand = Math.abs(yLo - yHi) < 22;
    rangeBand = `
      <rect x="${pad.l}" y="${yHi.toFixed(1)}" width="${plotW}" height="${Math.max(2, yLo - yHi).toFixed(1)}" fill="var(--chart-band-fill)" />
      <line x1="${pad.l}" y1="${yHi.toFixed(1)}" x2="${W - pad.r}" y2="${yHi.toFixed(1)}" stroke="var(--chart-band-stroke)" stroke-width="1.2" stroke-dasharray="4 3" />
      <line x1="${pad.l}" y1="${yLo.toFixed(1)}" x2="${W - pad.r}" y2="${yLo.toFixed(1)}" stroke="var(--chart-band-stroke)" stroke-width="1.2" stroke-dasharray="4 3" />
      ${
        tightBand
          ? `<text x="${W - pad.r - 4}" y="${Math.max(pad.t + 12, yHi - 5).toFixed(1)}" text-anchor="end" class="svg-tag-green">Range ${fmtPrice(pLower)}–${fmtPrice(pUpper)}</text>`
          : `<text x="${W - pad.r - 4}" y="${Math.max(pad.t + 11, yHi - 4).toFixed(1)}" text-anchor="end" class="svg-tag-green">Upper ${fmtPrice(pUpper)}</text>
             <text x="${W - pad.r - 4}" y="${Math.min(H - pad.b - 4, yLo + 12).toFixed(1)}" text-anchor="end" class="svg-tag-green">Lower ${fmtPrice(pLower)}</text>`
      }
    `;
  }

  const wicks = series
    .map((s, i) => {
      const x = xAt(i).toFixed(1);
      const clr = s.inRangeFrac > 0.5 ? "var(--chart-wick-in)" : "var(--chart-wick-out)";
      return `<line x1="${x}" y1="${yAt(s.high).toFixed(1)}" x2="${x}" y2="${yAt(s.low).toFixed(1)}" stroke="${clr}" stroke-width="1.4" />`;
    })
    .join("");

  const ticks = [0, 0.33, 0.66, 1].map((t) => {
    const val = yMin + (yMax - yMin) * t;
    const y = yAt(val).toFixed(1);
    return `
      <line x1="${pad.l}" y1="${y}" x2="${W - pad.r}" y2="${y}" stroke="var(--chart-grid)" />
      <text x="${pad.l - 6}" y="${(Number(y) + 3).toFixed(1)}" text-anchor="end" class="svg-axis">${fmtPrice(val)}</text>
    `;
  });

  const d0 = new Date(series[0].ts * 1000).toISOString().slice(5, 16).replace("T", " ");
  const d1 = new Date(series[series.length - 1].ts * 1000).toISOString().slice(5, 16).replace("T", " ");

  return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg interactive-svg" data-chart="price" role="img" aria-label="OHLCV Price vs CLMM Range">
    ${ticks.join("")}
    ${rangeBand}
    <line x1="${pad.l}" y1="${entryY.toFixed(1)}" x2="${W - pad.r}" y2="${entryY.toFixed(1)}" stroke="var(--chart-hodl)" stroke-opacity="0.55" stroke-dasharray="2 3" />
    ${wicks}
    <polyline fill="none" stroke="${lineStroke}" stroke-width="2.1" points="${polyline(closePts)}" />
    <line class="hover-guide" x1="0" y1="${pad.t}" x2="0" y2="${pad.t + plotH}" stroke="var(--chart-axis)" stroke-dasharray="2 2" visibility="hidden" />
    <text x="${pad.l}" y="${H - 6}" class="svg-axis">${d0} UTC</text>
    <text x="${W - pad.r}" y="${H - 6}" text-anchor="end" class="svg-axis">${d1} UTC</text>
  </svg>`;
}

export function renderEquityVsHodlChart(series) {
  if (!series || series.length < 2) {
    return `<div class="chart-empty">No backtest series available.</div>`;
  }
  const W = 640;
  const H = 236;
  const pad = { l: 66, r: 16, t: 28, b: 26 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const vals = [...series.map((s) => s.lpNetUsd), ...series.map((s) => s.hodlUsd)];
  let yMin = Math.min(...vals) * 0.985;
  let yMax = Math.max(...vals) * 1.02;
  if (yMax <= yMin) {
    yMin -= 10;
    yMax += 10;
  }

  const xAt = (i) => pad.l + (i / (series.length - 1)) * plotW;
  const yAt = (v) => pad.t + plotH - ((v - yMin) / (yMax - yMin)) * plotH;

  const lpPts = series.map((s, i) => [xAt(i), yAt(s.lpNetUsd)]);
  const hodlPts = series.map((s, i) => [xAt(i), yAt(s.hodlUsd)]);

  const ticks = [0, 0.33, 0.66, 1].map((t) => {
    const val = yMin + (yMax - yMin) * t;
    const y = yAt(val).toFixed(1);
    return `
      <line x1="${pad.l}" y1="${y}" x2="${W - pad.r}" y2="${y}" stroke="var(--chart-grid)" />
      <text x="${pad.l - 6}" y="${(Number(y) + 3).toFixed(1)}" text-anchor="end" class="svg-axis">${fmtUsd(val)}</text>
    `;
  });

  const last = series[series.length - 1];
  const beating = last.lpNetUsd >= last.hodlUsd;
  const lpColor = beating ? "var(--chart-price)" : "var(--cg-red)";
  const areaFill = beating ? "var(--chart-area-pos)" : "var(--chart-area-neg)";

  return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg interactive-svg" data-chart="equity" role="img" aria-label="LP Net Equity vs HODL">
    ${ticks.join("")}
    <path d="${areaPath(lpPts, pad.t + plotH)}" fill="${areaFill}" />
    <polyline fill="none" stroke="var(--chart-hodl)" stroke-width="1.8" stroke-dasharray="5 3" points="${polyline(hodlPts)}" />
    <polyline fill="none" stroke="${lpColor}" stroke-width="2.3" points="${polyline(lpPts)}" />
    <line class="hover-guide" x1="0" y1="${pad.t}" x2="0" y2="${pad.t + plotH}" stroke="var(--chart-axis)" stroke-dasharray="2 2" visibility="hidden" />
    <text x="${pad.l}" y="14" class="svg-axis" style="fill:${lpColor};font-weight:700;">— LP Net (${fmtUsd(last.lpNetUsd)})</text>
    <text x="${pad.l + 190}" y="14" class="svg-axis">- - HODL (${fmtUsd(last.hodlUsd)})</text>
    <text x="${W - pad.r}" y="14" text-anchor="end" class="svg-tag-green">Fees Earned: +${fmtUsd(last.cumFeesUsd)}</text>
  </svg>`;
}

export function renderRangeFrontierChart(rows) {
  if (!rows || !rows.length) return `<div class="chart-empty">Computing frontier…</div>`;
  const W = 310;
  const H = 200;
  const pad = { l: 50, r: 16, t: 18, b: 28 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const pnls = rows.map((r) => r.netPnlPct);
  let yMin = Math.min(0, ...pnls);
  let yMax = Math.max(0, ...pnls);
  const span = Math.max(2, yMax - yMin);
  yMin -= span * 0.12;
  yMax += span * 0.15;

  const yAt = (v) => pad.t + plotH - ((v - yMin) / (yMax - yMin)) * plotH;
  const zeroY = yAt(0);
  const slotW = plotW / rows.length;
  const barW = Math.max(14, slotW * 0.56);

  const bars = rows
    .map((r, i) => {
      const cx = pad.l + i * slotW + slotW / 2;
      const x = cx - barW / 2;
      const yVal = yAt(r.netPnlPct);
      const yTop = Math.min(yVal, zeroY);
      const bh = Math.max(2, Math.abs(zeroY - yVal));
      const fill = r.isBestNet ? "var(--cg-green)" : r.netPnlPct >= 0 ? "var(--cg-success)" : "var(--cg-red)";
      const lbl = r.isFullRange ? "Full" : `±${r.rangePct}`;
      return `
        <rect x="${x.toFixed(1)}" y="${yTop.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="3" fill="${fill}" opacity="${r.isBestNet ? "1" : "0.72"}" />
        <text x="${cx.toFixed(1)}" y="${H - 8}" text-anchor="middle" class="svg-axis" style="font-size:10px;">${lbl}</text>
      `;
    })
    .join("");

  const showZeroLbl = Math.abs(zeroY - (pad.t + plotH)) > 14 && Math.abs(zeroY - pad.t) > 14;
  return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="Range Frontier Net Return">
    <line x1="${pad.l}" y1="${zeroY.toFixed(1)}" x2="${W - pad.r}" y2="${zeroY.toFixed(1)}" stroke="var(--chart-axis)" stroke-opacity="0.45" />
    ${showZeroLbl ? `<text x="${pad.l - 5}" y="${(zeroY + 3).toFixed(1)}" text-anchor="end" class="svg-axis">0%</text>` : ""}
    <text x="${pad.l - 5}" y="${(pad.t + 6).toFixed(1)}" text-anchor="end" class="svg-axis">${fmtPct(yMax)}</text>
    <text x="${pad.l - 5}" y="${(pad.t + plotH).toFixed(1)}" text-anchor="end" class="svg-axis">${fmtPct(yMin)}</text>
    ${bars}
    <text x="${W - pad.r}" y="${pad.t - 4}" text-anchor="end" class="svg-tag-green">Net PnL % (Green = Optimal)</text>
  </svg>`;
}

export function renderPayoffIlChart(curve, pos) {
  if (!curve || curve.length < 2) {
    return `<div class="chart-empty">Payoff curve pending.</div>`;
  }
  const W = 640;
  const H = 210;
  const pad = { l: 66, r: 16, t: 18, b: 28 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const vals = [...curve.map((c) => c.lpNetUsd), ...curve.map((c) => c.hodlUsd)];
  const yMin = Math.min(...vals) * 0.95;
  const yMax = Math.max(...vals) * 1.05;
  const minM = curve[0].mult;
  const maxM = curve[curve.length - 1].mult;

  const xAt = (m) => pad.l + ((m - minM) / (maxM - minM)) * plotW;
  const yAt = (v) => pad.t + plotH - ((v - yMin) / Math.max(1e-9, yMax - yMin)) * plotH;

  const lpPts = curve.map((c) => [xAt(c.mult), yAt(c.lpNetUsd)]);
  const hodlPts = curve.map((c) => [xAt(c.mult), yAt(c.hodlUsd)]);
  const xEntry = xAt(1.0);

  let band = "";
  if (pos && !pos.isFullRange) {
    const mLo = Math.max(minM, Math.min(maxM, pos.pLower / pos.p0));
    const mHi = Math.max(minM, Math.min(maxM, pos.pUpper / pos.p0));
    band = `<rect x="${xAt(mLo).toFixed(1)}" y="${pad.t}" width="${Math.max(2, xAt(mHi) - xAt(mLo)).toFixed(1)}" height="${plotH}" fill="var(--chart-band-fill)" />`;
  }

  const ticks = [0, 0.5, 1].map((t) => {
    const val = yMin + (yMax - yMin) * t;
    const y = yAt(val).toFixed(1);
    return `
      <line x1="${pad.l}" y1="${y}" x2="${W - pad.r}" y2="${y}" stroke="var(--chart-grid)" />
      <text x="${pad.l - 6}" y="${(Number(y) + 3).toFixed(1)}" text-anchor="end" class="svg-axis">${fmtUsd(val)}</text>
    `;
  });

  return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="CLMM Payoff vs Price Shock">
    ${ticks.join("")}
    ${band}
    <line x1="${xEntry.toFixed(1)}" y1="${pad.t}" x2="${xEntry.toFixed(1)}" y2="${pad.t + plotH}" stroke="var(--chart-band-stroke)" stroke-opacity="0.65" stroke-dasharray="3 3" />
    <polyline fill="none" stroke="var(--chart-hodl)" stroke-width="1.7" stroke-dasharray="5 3" points="${polyline(hodlPts)}" />
    <polyline fill="none" stroke="var(--chart-price)" stroke-width="2.2" points="${polyline(lpPts)}" />
    <text x="${pad.l}" y="${H - 6}" class="svg-axis">-75% Shock</text>
    <text x="${xEntry.toFixed(1)}" y="${H - 6}" text-anchor="middle" class="svg-axis">Entry (0%)</text>
    <text x="${W - pad.r}" y="${H - 6}" text-anchor="end" class="svg-axis">+175% Shock</text>
  </svg>`;
}

export function renderSlippageBars(points) {
  if (!points || !points.length) return `<div class="chart-empty">No Jupiter slippage data yet.</div>`;
  const maxBps = Math.max(50, ...points.map((p) => Number(p.priceImpactBps || 0)));
  return points
    .map((p) => {
      const bps = p.priceImpactBps;
      const pctW = bps != null ? Math.min(100, Math.max(3, (bps / maxBps) * 100)) : 0;
      const cls = bps == null ? "bar-muted" : bps <= 30 ? "bar-ok" : bps <= 120 ? "bar-warn" : "bar-bad";
      const label = bps != null ? `${bps.toFixed(1)} bps (${(bps / 100).toFixed(2)}%)` : p.error || "No route";
      const routes = (p.routeLabels || []).slice(0, 3).join(" → ") || "—";
      return `<div class="slip-row">
        <div class="slip-head">
          <span><b>${fmtUsd(p.usd)}</b> USDC swap</span>
          <span class="mono">${label}</span>
        </div>
        <div class="slip-track"><div class="slip-fill ${cls}" style="width:${pctW.toFixed(1)}%"></div></div>
        <div class="slip-sub">Jupiter route: ${routes}</div>
      </div>`;
    })
    .join("");
}

export function renderWalletHaircutBars(holdings = []) {
  const nonZero = (holdings || []).filter((h) => h.paperUsd >= 0.5).slice(0, 6);
  if (!nonZero.length) return `<div class="kpi-sub">Scan a Solana wallet to visualize liquidity haircuts.</div>`;
  const maxBps = Math.max(100, ...nonZero.map((h) => Number(h.exitSlippageBps || 0)));
  return nonZero
    .map((h) => {
      const bps = h.exitSlippageBps;
      const pctW = bps != null ? Math.min(100, Math.max(3, (bps / maxBps) * 100)) : 100;
      const cls =
        h.liquidityStatus === "STABLE" || h.liquidityStatus === "LIQUID"
          ? "bar-ok"
          : h.liquidityStatus === "ELEVATED"
          ? "bar-warn"
          : "bar-bad";
      const right =
        h.liquidityStatus === "FROZEN"
          ? "FROZEN (100% trapped)"
          : bps != null
          ? `${bps.toFixed(1)} bps (-${fmtUsd(h.haircutUsd)})`
          : "No exit route";
      return `<div class="slip-row">
        <div class="slip-head">
          <span><b>${h.symbol}</b> · Paper ${fmtUsd(h.paperUsd)}</span>
          <span class="mono">${right}</span>
        </div>
        <div class="slip-track"><div class="slip-fill ${cls}" style="width:${pctW.toFixed(1)}%"></div></div>
      </div>`;
    })
    .join("");
}

export function renderExecutionSlippageChart(series) {
  if (!series || series.length < 2) {
    return `<div class="chart-empty">Waiting for CoinGecko pool swaps + OHLCV bars to plot per-fill slippage.</div>`;
  }
  const W = 640;
  const H = 190;
  const pad = { l: 54, r: 14, t: 22, b: 24 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const vals = series.map((s) => Math.max(-250, Math.min(400, Number(s.costBps || 0))));
  const yMin = Math.min(-40, ...vals);
  const yMax = Math.max(95, ...vals);
  const yAt = (v) => pad.t + plotH - ((v - yMin) / Math.max(1, yMax - yMin)) * plotH;
  const zeroY = yAt(0);
  const advY = yAt(75);
  const slotW = plotW / series.length;
  const barW = Math.max(2.5, Math.min(10, slotW * 0.72));

  const bars = series
    .map((s, i) => {
      const v = Math.max(-250, Math.min(400, Number(s.costBps || 0)));
      const x = pad.l + i * slotW + (slotW - barW) / 2;
      const yV = yAt(v);
      const yTop = Math.min(yV, zeroY);
      const h = Math.max(1.5, Math.abs(zeroY - yV));
      const fill = v >= 75 ? "var(--cg-red)" : v > 0 ? "#f59e0b" : "var(--cg-success)";
      return `<rect x="${x.toFixed(1)}" y="${yTop.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="1.2" fill="${fill}" opacity="0.88" />`;
    })
    .join("");

  return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="Per-Swap Execution Slippage vs OHLCV Midpoint">
    <line x1="${pad.l}" y1="${zeroY.toFixed(1)}" x2="${W - pad.r}" y2="${zeroY.toFixed(1)}" stroke="var(--chart-axis)" stroke-opacity="0.55" />
    <line x1="${pad.l}" y1="${advY.toFixed(1)}" x2="${W - pad.r}" y2="${advY.toFixed(1)}" stroke="var(--cg-red)" stroke-opacity="0.50" stroke-dasharray="3 3" />
    <text x="${pad.l - 5}" y="${(pad.t + 6).toFixed(1)}" text-anchor="end" class="svg-axis">+${Math.round(yMax)}b</text>
    <text x="${pad.l - 5}" y="${(zeroY + 3).toFixed(1)}" text-anchor="end" class="svg-axis">0 bps</text>
    <text x="${pad.l - 5}" y="${(pad.t + plotH).toFixed(1)}" text-anchor="end" class="svg-axis">${Math.round(yMin)}b</text>
    <text x="${W - pad.r}" y="${(advY - 4).toFixed(1)}" text-anchor="end" class="svg-axis" style="fill:var(--cg-red);">+75 bps Adverse Threshold</text>
    ${bars}
    <text x="${pad.l}" y="13" class="svg-axis">Fill Slippage vs CoinGecko OHLCV Midpoint (Red/Amber = Cost · Green = Price Improvement)</text>
    <text x="${pad.l}" y="${H - 5}" class="svg-axis">Older Swaps →</text>
    <text x="${W - pad.r}" y="${H - 5}" text-anchor="end" class="svg-axis">Latest Mainnet Fills (${series.length})</text>
  </svg>`;
}
