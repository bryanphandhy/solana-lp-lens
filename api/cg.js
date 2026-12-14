/**
 * Edge-cached CORS-safe CoinGecko & GeckoTerminal public read-only proxy for SolanaLP Lens v4.0.
 */
const ALLOWED_UPSTREAMS = {
  cg: 'https://api.coingecko.com/api/v3',
  gt: 'https://api.geckoterminal.com/api/v2',
};

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-cg-demo-api-key, x-cg-pro-api-key');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const hostKey = String(req.query.host || 'cg');
  const base = ALLOWED_UPSTREAMS[hostKey];
  const rawPath = String(req.query.path || '');
  const [rawPathname, embeddedQuery = ''] = rawPath.split('?');
  let pathname = rawPathname;
  try {
    pathname = decodeURIComponent(rawPathname);
  } catch {}
  if (!base || !/^\/[a-zA-Z0-9/_.,-]+$/.test(pathname) || pathname.includes('..')) {
    return res.status(400).json({ error: 'Invalid proxy target' });
  }
  const encodedPath = pathname.split('/').map((seg) => encodeURIComponent(seg)).join('/');

  const fwd = new URLSearchParams(embeddedQuery);
  for (const [k, v] of Object.entries(req.query)) {
    if (k === 'host' || k === 'path') continue;
    if (Array.isArray(v)) v.forEach((item) => fwd.append(k, String(item)));
    else if (v !== undefined) fwd.set(k, String(v));
  }
  const targetUrl = `${base}${encodedPath}${fwd.toString() ? `?${fwd.toString()}` : ''}`;

  const headers = { Accept: 'application/json', 'User-Agent': 'SolanaLPLens/4.0' };
  const demoKey = req.headers['x-cg-demo-api-key'] || process.env.COINGECKO_DEMO_API_KEY || '';
  const proKey = req.headers['x-cg-pro-api-key'] || process.env.COINGECKO_PRO_API_KEY || '';
  let finalUrl = targetUrl;
  if (hostKey === 'cg' && proKey) {
    finalUrl = targetUrl.replace('https://api.coingecko.com', 'https://pro-api.coingecko.com');
    headers['x-cg-pro-api-key'] = String(proKey);
  } else if (hostKey === 'cg' && demoKey) {
    headers['x-cg-demo-api-key'] = String(demoKey);
  }

  try {
    const upstream = await fetch(finalUrl, { headers, signal: AbortSignal.timeout(12000) });
    const text = await upstream.text();
    if (upstream.ok) {
      res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=90');
    } else {
      res.setHeader('Cache-Control', 'no-store');
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.status(upstream.status).send(text);
  } catch (err) {
    return res.status(502).json({ error: err?.message || 'Upstream fetch failed' });
  }
}
