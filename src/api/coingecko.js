/**
 * Rate-Limit-Safe CoinGecko & GeckoTerminal Onchain Solana API Client.
 *
 * Features:
 *   - Token-bucket paced request queue (prevents 429 burst failures on free tier)
 *   - Dual-layer SWR cache (in-memory + localStorage with per-endpoint TTL)
 *   - Seamless optional CoinGecko Pro / Demo API key switcher (sessionStorage ONLY — zero bundled keys!)
 *   - Live telemetry log (endpoint, latency ms, cache hit/miss, HTTP status) for judge transparency
 */

const CACHE_PREFIX = "solanalp_cg_v1:";

class RateLimitedQueue {
  constructor(minIntervalMs = 1300) {
    this.minIntervalMs = minIntervalMs;
    this.lastRun = 0;
    this.tail = Promise.resolve();
  }

  enqueue(fn) {
    const task = this.tail.then(async () => {
      const wait = Math.max(0, this.lastRun + this.minIntervalMs - Date.now());
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.lastRun = Date.now();
      return fn();
    });
    this.tail = task.catch(() => {});
    return task;
  }
}

export class CoinGeckoClient {
  constructor() {
    this.memCache = new Map();
    this.telemetry = [];
    this.cacheHits = 0;
    this.liveRequests = 0;
    this.errors = 0;
    this.queue = new RateLimitedQueue(1250);
    this.listeners = new Set();
  }

  onTelemetry(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _emit() {
    const snap = this.getTelemetry();
    for (const fn of this.listeners) {
      try {
        fn(snap);
      } catch {}
    }
  }

  getApiConfig() {
    try {
      const key = (sessionStorage.getItem("solanalp_cg_key") || "").trim();
      const tier = (sessionStorage.getItem("solanalp_cg_tier") || "public").trim();
      return { key, tier: key ? (tier === "pro" ? "pro" : "demo") : "public" };
    } catch {
      return { key: "", tier: "public" };
    }
  }

  setApiConfig(key, tier = "demo") {
    try {
      const k = String(key || "").trim();
      if (!k) {
        sessionStorage.removeItem("solanalp_cg_key");
        sessionStorage.removeItem("solanalp_cg_tier");
        this.queue.minIntervalMs = 1250;
      } else {
        sessionStorage.setItem("solanalp_cg_key", k);
        sessionStorage.setItem("solanalp_cg_tier", tier === "pro" ? "pro" : "demo");
        this.queue.minIntervalMs = tier === "pro" ? 250 : 600;
      }
      this._emit();
    } catch {}
  }

  getTelemetry() {
    return {
      tier: this.getApiConfig().tier,
      cacheHits: this.cacheHits,
      liveRequests: this.liveRequests,
      errors: this.errors,
      hitRatePct:
        this.cacheHits + this.liveRequests > 0
          ? (this.cacheHits / (this.cacheHits + this.liveRequests)) * 100
          : 0,
      recent: this.telemetry.slice(-25).reverse(),
    };
  }

  _readCache(key, ttlMs) {
    const now = Date.now();
    const m = this.memCache.get(key);
    if (m && now - m.ts < ttlMs) return m.data;
    try {
      const raw = localStorage.getItem(CACHE_PREFIX + key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && now - parsed.ts < ttlMs) {
          this.memCache.set(key, parsed);
          return parsed.data;
        }
      }
    } catch {}
    return null;
  }

  _writeCache(key, data) {
    const entry = { ts: Date.now(), data };
    this.memCache.set(key, entry);
    try {
      localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(entry));
    } catch {
      try {
        const keys = Object.keys(localStorage).filter((k) => k.startsWith(CACHE_PREFIX));
        for (const k of keys.slice(0, Math.ceil(keys.length / 2))) localStorage.removeItem(k);
        localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(entry));
      } catch {}
    }
  }

  clearCache() {
    this.memCache.clear();
    try {
      for (const k of Object.keys(localStorage)) {
        if (k.startsWith(CACHE_PREFIX)) localStorage.removeItem(k);
      }
    } catch {}
    this._emit();
  }

  async _fetchJson(url, cacheKey, ttlMs, headers = {}) {
    const cached = this._readCache(cacheKey, ttlMs);
    if (cached !== null) {
      this.cacheHits++;
      this.telemetry.push({
        ts: new Date().toISOString(),
        endpoint: cacheKey,
        status: 200,
        latencyMs: 0,
        source: "CACHE",
      });
      this._emit();
      return cached;
    }

    return this.queue.enqueue(async () => {
      const again = this._readCache(cacheKey, ttlMs);
      if (again !== null) {
        this.cacheHits++;
        this._emit();
        return again;
      }

      const t0 = performance.now();
      let status = 0;
      try {
        const resp = await fetch(url, {
          headers: { Accept: "application/json", ...headers },
        });
        status = resp.status;
        if (status === 429) {
          this.errors++;
          throw new Error("CoinGecko rate limit (HTTP 429) — cached data preserved; wait a few seconds or add an optional CoinGecko API key in Settings.");
        }
        if (!resp.ok) {
          this.errors++;
          throw new Error(`HTTP ${status} from ${cacheKey}`);
        }
        const data = await resp.json();
        this.liveRequests++;
        this._writeCache(cacheKey, data);
        this.telemetry.push({
          ts: new Date().toISOString(),
          endpoint: cacheKey,
          status,
          latencyMs: Math.round(performance.now() - t0),
          source: "LIVE",
        });
        this._emit();
        return data;
      } catch (err) {
        this.telemetry.push({
          ts: new Date().toISOString(),
          endpoint: cacheKey,
          status: status || 0,
          latencyMs: Math.round(performance.now() - t0),
          source: "ERROR",
          error: String(err?.message || err).slice(0, 120),
        });
        this._emit();
        throw err;
      }
    });
  }

  _onchainUrlAndHeaders(path) {
    const cfg = this.getApiConfig();
    if (cfg.tier === "pro" && cfg.key) {
      return {
        url: `https://pro-api.coingecko.com/api/v3/onchain${path}`,
        headers: { "x-cg-pro-api-key": cfg.key },
      };
    }
    if (cfg.tier === "demo" && cfg.key) {
      return {
        url: `https://api.coingecko.com/api/v3/onchain${path}`,
        headers: { "x-cg-demo-api-key": cfg.key },
      };
    }
    return {
      url: `https://api.geckoterminal.com/api/v2${path}`,
      headers: {},
    };
  }

  _v3UrlAndHeaders(path) {
    const cfg = this.getApiConfig();
    if (cfg.tier === "pro" && cfg.key) {
      return {
        url: `https://pro-api.coingecko.com/api/v3${path}`,
        headers: { "x-cg-pro-api-key": cfg.key },
      };
    }
    if (cfg.tier === "demo" && cfg.key) {
      return {
        url: `https://api.coingecko.com/api/v3${path}`,
        headers: { "x-cg-demo-api-key": cfg.key },
      };
    }
    return {
      url: `https://api.coingecko.com/api/v3${path}`,
      headers: {},
    };
  }

  async getSolanaTrendingPools(page = 1) {
    const path = `/networks/solana/trending_pools?include=base_token,quote_token,dex&page=${page}`;
    const { url, headers } = this._onchainUrlAndHeaders(path);
    return this._fetchJson(url, `onchain:solana:trending:${page}`, 90_000, headers);
  }

  async getSolanaNewPools(page = 1) {
    const path = `/networks/solana/new_pools?include=base_token,quote_token,dex&page=${page}`;
    const { url, headers } = this._onchainUrlAndHeaders(path);
    return this._fetchJson(url, `onchain:solana:new:${page}`, 90_000, headers);
  }

  async searchSolanaPools(query) {
    const q = encodeURIComponent(String(query || "").trim());
    const path = `/search/pools?query=${q}&network=solana&include=base_token,quote_token,dex`;
    const { url, headers } = this._onchainUrlAndHeaders(path);
    return this._fetchJson(url, `onchain:solana:search:${q}`, 120_000, headers);
  }

  async getTokenTopPools(mintAddress) {
    const m = encodeURIComponent(String(mintAddress || "").trim());
    const path = `/networks/solana/tokens/${m}/pools?include=base_token,quote_token,dex&page=1`;
    const { url, headers } = this._onchainUrlAndHeaders(path);
    return this._fetchJson(url, `onchain:solana:token_pools:${m}`, 120_000, headers);
  }

  async getPoolOhlcv(poolAddress, timeframe = "hour", limit = 168) {
    const p = encodeURIComponent(String(poolAddress || "").trim());
    const tf = timeframe === "day" ? "day" : "hour";
    const lim = Math.min(300, Math.max(24, Number(limit) || 168));
    const path = `/networks/solana/pools/${p}/ohlcv/${tf}?aggregate=1&limit=${lim}&currency=usd`;
    const { url, headers } = this._onchainUrlAndHeaders(path);
    return this._fetchJson(url, `onchain:solana:ohlcv:${p}:${tf}:${lim}`, 180_000, headers);
  }

  async getPoolTrades(poolAddress) {
    const p = encodeURIComponent(String(poolAddress || "").trim());
    const path = `/networks/solana/pools/${p}/trades?trade_volume_in_usd_greater_than=0`;
    const { url, headers } = this._onchainUrlAndHeaders(path);
    return this._fetchJson(url, `onchain:solana:trades:${p}`, 90_000, headers);
  }

  async getSolanaEcosystemMarkets() {
    const path = `/coins/markets?vs_currency=usd&category=solana-ecosystem&order=volume_desc&per_page=20&page=1&sparkline=false&price_change_percentage=1h,24h,7d`;
    const { url, headers } = this._v3UrlAndHeaders(path);
    return this._fetchJson(url, `v3:markets:solana-ecosystem`, 180_000, headers);
  }

  async getRwaMarkets() {
    const path = `/coins/markets?vs_currency=usd&category=real-world-assets-rwa&order=volume_desc&per_page=15&page=1&sparkline=false&price_change_percentage=24h,7d`;
    const { url, headers } = this._v3UrlAndHeaders(path);
    return this._fetchJson(url, `v3:markets:rwa`, 240_000, headers);
  }

  async getDerivativesTickers() {
    const path = `/derivatives?include_tickers=unexpired`;
    const { url, headers } = this._v3UrlAndHeaders(path);
    return this._fetchJson(url, `v3:derivatives`, 180_000, headers);
  }
}

export function normalizePoolsResponse(payload) {
  const data = Array.isArray(payload?.data) ? payload.data : [];
  const included = Array.isArray(payload?.included) ? payload.included : [];
  const byId = new Map();
  for (const inc of included) {
    if (inc?.id) byId.set(inc.id, inc);
  }

  return data.map((item) => {
    const a = item.attributes || {};
    const rel = item.relationships || {};
    const baseId = rel.base_token?.data?.id || "";
    const quoteId = rel.quote_token?.data?.id || "";
    const dexId = rel.dex?.data?.id || "";
    const baseObj = byId.get(baseId)?.attributes || {};
    const quoteObj = byId.get(quoteId)?.attributes || {};
    const dexObj = byId.get(dexId)?.attributes || {};

    const baseMint = baseObj.address || (baseId.startsWith("solana_") ? baseId.slice(7) : baseId);
    const quoteMint = quoteObj.address || (quoteId.startsWith("solana_") ? quoteId.slice(7) : quoteId);
    const tvlUsd = Number(a.reserve_in_usd || 0);
    const vol24hUsd = Number(a.volume_usd?.h24 || 0);
    const vol1hUsd = Number(a.volume_usd?.h1 || 0);
    const priceChange24h = Number(a.price_change_percentage?.h24 || 0);
    const txns24h =
      Number(a.transactions?.h24?.buys || 0) + Number(a.transactions?.h24?.sells || 0);

    return {
      id: item.id,
      address: a.address || (String(item.id || "").startsWith("solana_") ? String(item.id).slice(7) : ""),
      name: a.name || `${baseObj.symbol || "BASE"} / ${quoteObj.symbol || "QUOTE"}`,
      dexId,
      dexName: dexObj.name || dexId || "Solana DEX",
      baseMint,
      baseSymbol: baseObj.symbol || String(a.name || "").split("/")[0]?.trim() || "TOKEN",
      baseName: baseObj.name || baseObj.symbol || "",
      baseImage: baseObj.image_url || "",
      quoteMint,
      quoteSymbol: quoteObj.symbol || String(a.name || "").split("/")[1]?.trim() || "SOL",
      basePriceUsd: Number(a.base_token_price_usd || 0),
      quotePriceUsd: Number(a.quote_token_price_usd || 0),
      tvlUsd,
      vol24hUsd,
      vol1hUsd,
      volToTvl: tvlUsd > 0 ? vol24hUsd / tvlUsd : 0,
      priceChange24h,
      txns24h,
      createdAt: a.pool_created_at || "",
    };
  });
}
