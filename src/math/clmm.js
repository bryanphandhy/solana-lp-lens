/**
 * Exact Closed-Form Concentrated Liquidity (CLMM / Raydium / Orca Whirlpool / Uniswap v3)
 * and Full-Range Constant-Product (x*y=k) Mathematics.
 *
 * Every identity satisfies exact conservation at entry: x0 * P0 + y0 === depositUsd.
 * All functions are pure, deterministic, and unit-tested to 1e-9 precision.
 */

export function fullRangeIL(priceRatio) {
  if (!(priceRatio > 0) || !Number.isFinite(priceRatio)) return 0;
  return (2 * Math.sqrt(priceRatio)) / (1 + priceRatio) - 1;
}

export function initClmmPosition({ depositUsd, p0, pLower, pUpper, isFullRange = false }) {
  if (!(depositUsd > 0) || !(p0 > 0)) {
    throw new Error("depositUsd and p0 must be positive finite numbers");
  }
  if (isFullRange) {
    const x0 = (depositUsd * 0.5) / p0;
    const y0 = depositUsd * 0.5;
    const L = Math.sqrt(x0 * y0);
    return {
      isFullRange: true,
      depositUsd,
      p0,
      pLower: 0,
      pUpper: Infinity,
      L,
      x0,
      y0,
      baseSharePct: 50,
      quoteSharePct: 50,
      capitalEfficiency: 1,
    };
  }
  if (!(pLower > 0) || !(pUpper > pLower)) {
    throw new Error("CLMM bounds must satisfy 0 < pLower < pUpper");
  }

  const sp0 = Math.sqrt(p0);
  const spa = Math.sqrt(pLower);
  const spb = Math.sqrt(pUpper);

  let L = 0;
  let x0 = 0;
  let y0 = 0;

  if (p0 <= pLower) {
    x0 = depositUsd / p0;
    y0 = 0;
    L = x0 / (1 / spa - 1 / spb);
  } else if (p0 >= pUpper) {
    x0 = 0;
    y0 = depositUsd;
    L = y0 / (spb - spa);
  } else {
    const denom = 2 * sp0 - spa - p0 / spb;
    L = depositUsd / denom;
    x0 = L * (1 / sp0 - 1 / spb);
    y0 = L * (sp0 - spa);
  }

  const baseUsd = x0 * p0;
  const quoteUsd = y0;
  const fullDenom = 2 * sp0;
  const concDenom = Math.max(1e-12, 2 * sp0 - spa - p0 / spb);
  const capitalEfficiency =
    p0 > pLower && p0 < pUpper ? Math.min(25, fullDenom / concDenom) : 1 / Math.max(0.04, 1 - spa / spb);

  return {
    isFullRange: false,
    depositUsd,
    p0,
    pLower,
    pUpper,
    L,
    x0,
    y0,
    baseSharePct: (baseUsd / depositUsd) * 100,
    quoteSharePct: (quoteUsd / depositUsd) * 100,
    capitalEfficiency,
  };
}

export function evaluateClmmAtPrice(pos, p) {
  if (!(p > 0) || !Number.isFinite(p)) {
    throw new Error("price p must be positive finite");
  }
  const hodlValueUsd = pos.x0 * p + pos.y0;
  const hodl5050Usd = pos.depositUsd * 0.5 * (p / pos.p0 + 1);

  if (pos.isFullRange) {
    const r = p / pos.p0;
    const lpValueUsd = pos.depositUsd * Math.sqrt(r);
    const x = (lpValueUsd * 0.5) / p;
    const y = lpValueUsd * 0.5;
    const ilUsd = lpValueUsd - hodlValueUsd;
    const ilPct = hodlValueUsd > 0 ? (ilUsd / hodlValueUsd) * 100 : 0;
    return { p, inRange: true, x, y, lpValueUsd, hodlValueUsd, hodl5050Usd, ilUsd, ilPct };
  }

  const sp = Math.sqrt(p);
  const spa = Math.sqrt(pos.pLower);
  const spb = Math.sqrt(pos.pUpper);

  let x = 0;
  let y = 0;
  let inRange = false;

  if (p <= pos.pLower) {
    x = pos.L * (1 / spa - 1 / spb);
    y = 0;
  } else if (p >= pos.pUpper) {
    x = 0;
    y = pos.L * (spb - spa);
  } else {
    inRange = true;
    x = pos.L * (1 / sp - 1 / spb);
    y = pos.L * (sp - spa);
  }

  const lpValueUsd = x * p + y;
  const ilUsd = lpValueUsd - hodlValueUsd;
  const ilPct = hodlValueUsd > 0 ? (ilUsd / hodlValueUsd) * 100 : 0;

  return { p, inRange, x, y, lpValueUsd, hodlValueUsd, hodl5050Usd, ilUsd, ilPct };
}

export function candleInRangeFraction(low, high, pLower, pUpper, isFullRange = false) {
  if (isFullRange) return 1;
  const lo = Math.min(low, high);
  const hi = Math.max(low, high);
  if (hi <= pLower || lo >= pUpper) return 0;
  if (hi === lo) return lo >= pLower && lo <= pUpper ? 1 : 0;
  const overlap = Math.max(0, Math.min(hi, pUpper) - Math.max(lo, pLower));
  return Math.max(0, Math.min(1, overlap / (hi - lo)));
}

export function rangeBoundsFromPct(p0, lowerPct, upperPct) {
  const lo = Math.max(p0 * 1e-6, p0 * (1 - Math.abs(lowerPct) / 100));
  const hi = p0 * (1 + Math.abs(upperPct) / 100);
  return { pLower: lo, pUpper: Math.max(hi, lo * 1.01) };
}

export function generatePayoffCurve(pos, totalFeesUsd = 0, slippageCostUsd = 0, steps = 45) {
  const pts = [];
  const minMult = 0.25;
  const maxMult = 2.75;
  for (let i = 0; i <= steps; i++) {
    const mult = minMult + ((maxMult - minMult) * i) / steps;
    const p = pos.p0 * mult;
    const ev = evaluateClmmAtPrice(pos, p);
    const lpNetUsd = ev.lpValueUsd + totalFeesUsd - slippageCostUsd;
    pts.push({
      mult,
      shockPct: (mult - 1) * 100,
      price: p,
      inRange: ev.inRange,
      lpNetUsd,
      lpNoFeesUsd: ev.lpValueUsd,
      hodlUsd: ev.hodlValueUsd,
      ilPct: ev.ilPct,
      netVsHodlUsd: lpNetUsd - ev.hodlValueUsd,
    });
  }
  return pts;
}
