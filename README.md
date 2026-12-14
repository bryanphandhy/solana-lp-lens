# SolanaLP Lens v4.0

**Solana Concentrated Liquidity (CLMM) Position Planner, 7-Band Optimal Range Frontier, Survivorship-Free Real-OHLCV Backtester, Historical Swap Execution-Quality Report, Live Wallet Exit-Liquidity & Phantom/Solflare Swap Execution Terminal, and Tokenized Stocks (`xStocks`) Arbitrage + Live Divergence Alert Terminal — powered by CoinGecko API.**

Built entirely from scratch for the **CoinGecko *Long Tail* Hackathon — Trading & Financial Markets Track** on Superteam Earn (December 2026).

- **Live Production App (Vercel + Edge CoinGecko Cache + Direct Wallet Execution):** https://solana-lp-lens.vercel.app/
- **GitHub Pages Mirror:** https://bryanphandhy.github.io/solana-lp-lens/
- **Demo Video (2m 13s HD on X):** https://x.com/BryanPhanMF/status/2132360532393079224
- **Zero-Dependency Local Run:** `npm test && npm run dev` (Node.js >= 20, **0** external npm dependencies, **0** required API keys)
- **Automated Quantitative Verification:** **28/28** pure deterministic math, execution-quality, alert & risk unit tests passing (`npm test`)

---

## Why SolanaLP Lens?

Long-tail Solana DEX pools on **Raydium CLMM, Orca Whirlpools, Meteora DLMM, and PumpSwap** advertise triple-digit headline APRs that conceal four measurable capital traps:
1. **Concentrated Impermanent Loss & Out-of-Range Droughts** — tight CLMM bounds earn `$0` fees the moment volatile long-tail tokens leave `[P_a, P_b]`, and blind auto-rebalancing compounds swap friction.
2. **Survivorship Bias** — most backtesters hide crashed pools instead of testing real 180-day drawdowns (like `MELANIA / USDC`, `-72%+` from peak).
3. **Illusion of Paper Portfolio NAV** — thin Solana orderbooks & frozen token accounts create hidden liquidity haircuts between spot value and realizable USDC exit value.
4. **Slippage-Eaten Cross-Venue Spreads** — tokenized equities on Solana (`NVDAx`, `TSLAx`, `SPYx`) can trade `15–20 bps` away from peer issuers yet still be unprofitable after Jupiter round-trip impact and pool fees.

**SolanaLP Lens** puts **exact closed-form CLMM mathematics + real historical CoinGecko data + live Solana Mainnet & Jupiter routing** in one transparent terminal so traders, LPs, and treasuries see exact net PnL and risk before committing capital.

---

## Screenshots (Live Production Data — CoinGecko Moon Light & Moon Night Dark)

Built with the **CoinGecko Moon Design System** (default **Moon Light `#FFFFFF`** with 1-click **Moon Night `#0D1217`** toggle, Gecko Green `#4BCC00` / `#00A83E`, Top Market Stats Ribbon, Inter + JetBrains Mono `tabular-nums`, and CoinGecko `▲`/`▼` directional indicators):

### 1. Survivorship-Free 180-Day Real-OHLCV Backtester (`MELANIA / USDC`, `68/100 HIGH RISK` — Moon Light Mode)
![Survivorship-Free Real-OHLCV Backtester](./docs/screenshots/01_survivorship_free_planner.png)

### 2. 7-Band Optimal CLMM Range Frontier & Auto-Rebalance Whipsaw Drag (Moon Night Dark Mode)
![Optimal CLMM Range Frontier & Rebalance Drag](./docs/screenshots/02_range_frontier_rebalance.png)

### 3. Live Solana Mainnet Wallet Exit-Liquidity & Hidden Slippage Audit (Moon Night Dark Mode)
![Live Solana Wallet Exit-Liquidity Audit](./docs/screenshots/03_wallet_exit_liquidity_audit.png)

### 4. Live Solana Tokenized Stocks (`xStocks`) Multi-Issuer Spread vs Jupiter Slippage & Perpetual Funding (Moon Light Mode)
![Solana xStocks Arbitrage & CoinGecko Funding Monitor](./docs/screenshots/04_xstocks_arb_funding.png)

---

## How CoinGecko API Is Used

CoinGecko API is the core data backbone powering every quantitative workflow through dual rate-limit-safe token-bucket queues (separate Onchain & v3 queues, automatic `429` retry-backoff, and `localStorage` SWR caching in `src/api/coingecko.js`):

| Module | CoinGecko API Endpoint | Purpose |
|---|---|---|
| **Long-Tail Pool Discovery** | `GET /networks/solana/trending_pools`, `/new_pools`, `/search/pools` | Live discovery across Raydium, Orca, Meteora & PumpSwap |
| **Crash Lab & xStocks Batch** | `GET /networks/solana/pools/multi/{addresses}` | Fetches curated crash pools (`MELANIA`, `TRUMP`) + live Solana xStocks (`NVDAx`, `TSLAx`, `SPYx`) in **1 single API call** |
| **Cross-DEX Comparator** | `GET /networks/solana/tokens/{mint}/pools` | Compares TVL, 24h Volume, Vol/TVL, and Fee APR across all Solana venues for any mint |
| **Survivorship-Free Backtester** | `GET /networks/solana/pools/{pool}/ohlcv/{hour\|day}` | Real candle-by-candle CLMM range occupancy, fee accrual, IL, 7-band Range Frontier, Rebalance Drag, Drawdown, VaR(95%) & CVaR(95%) |
| **Execution-Quality & Wash Audit** | `GET /networks/solana/pools/{pool}/trades` | Cross-references up to 300 live swaps against CoinGecko OHLCV midpoints for **VWAS, P95 tail slippage, hidden USD cost, adverse-selection count (`>=75 bps`), per-wallet fill quality** & wash-volume detection |
| **Tokenized Stocks Reference** | `GET /api/v3/coins/markets?category=tokenized-stock&per_page=100` | Multi-issuer median consensus across peer tokenized stock issuers (bStocks, Ondo, Coinbase, Robinhood, EQX) paired with live **Spread Alert thresholds** |
| **Funding/Basis & Divergence Alerts** | `GET /api/v3/derivatives` & `/coins/markets` (`real-world-assets-rwa`, `solana-ecosystem`) | Cross-venue perpetual funding rates, open interest, **BTC/ETH/SOL cross-venue basis dispersion alerts**, & RWA dispersion |

- **Works Key-Free Out of the Box:** No API keys committed or required (`0` secrets in repo or git history; see `.env.example`).
- **Optional Analyst/Pro Upgrade:** Judges can paste a CoinGecko Demo or Analyst/Pro key inside **Tab 6** (stored strictly in `sessionStorage`, never written to disk).

---

## How Solana Is Used

1. **Live Solana Mainnet Wallet Exit-Liquidity, Fill Quality & Swap Tx Builder (`Tab 4`, `src/api/solana.js` + `src/math/wallet.js` + `src/math/execution.js`):**
   - Connects Phantom/Solflare via Wallet Standard (`window.solana`) **or** scans any pasted Solana Base58 address (including 1-click scanning of live active traders from CoinGecko's swap feed).
   - Pulls live SOL & SPL/Token-2022 balances (`lite-api.jup.ag/ultra/v1/balances`), batch spot prices (`price/v3`), live Jupiter exit liquidation quotes to USDC (`swap/v1/quote`), live serialized Solana VersionedTransaction dry-run previews (`POST swap/v1/swap`), finalized Mainnet signatures via Solana Mainnet RPC (`solana-rpc.publicnode.com`), and per-wallet swap fill slippage vs CoinGecko OHLCV midpoints.
2. **Live Jupiter Swap v1 Slippage Curve, Price v3 Stock Feed & Round-Trip Arb Friction (`Tab 3` & `Tab 5`):**
   - Queries executable Solana DEX routes across `$250`, `$1,000`, `$5,000`, and `$25,000` clips, cross-checks Jupiter Price v3 live `stockData` equity quotes as a `429`-resilient live backup, and applies measured bps directly to backtest costs and xStocks net arbitrage edge.
3. **On-Chain Solana Token Security Audit (`Tab 3`):**
   - Checks Solana `mintAuthorityDisabled`, `freezeAuthorityDisabled`, `topHoldersPercentage`, `holderCount`, and `organicScore` via Jupiter Tokens v2.
4. **Solana Actions / Blinks & Venue Deep Links (`Tab 3` & Banner):**
   - Computes exact base/quote CLMM deposit legs (`x0`, `y0`), verified venue links (Raydium CLMM, Orca Whirlpools, Meteora DLMM, PumpSwap, Jupiter, Solscan), Solana Pay URIs, and shareable **Solana Blink (`dial.to`)** execution URLs.

---

## Exact Quantitative Mathematics (`src/math/`)

All formulas are pure, deterministic, transparent, and verified by **28 automated unit tests** (`tests/math.test.mjs`):

- **Exact Deposit Conservation (`clmm.js`):** For deposit $V_0$ at $P_0 \in (P_a, P_b)$:
  $$L = \frac{V_0}{2\sqrt{P_0} - \sqrt{P_a} - P_0/\sqrt{P_b}}, \quad x_0 = L\left(\frac{1}{\sqrt{P_0}} - \frac{1}{\sqrt{P_b}}\right), \quad y_0 = L(\sqrt{P_0} - \sqrt{P_a}), \quad x_0 P_0 + y_0 = V_0$$
- **7-Band Range Frontier & Rebalance Whipsaw Drag (`backtest.js`):** Sweeps `±5%`, `±10%`, `±15%`, `±25%`, `±40%`, `±60%`, and `Full Range` over identical OHLCV history with capped realistic active-liquidity share (`<= 3.5x`) and explicit slippage + Solana tx deductions, plus simulates active out-of-range recentering costs.
- **Historical Swap Execution Quality (`execution.js`):** Evaluates signed buy/sell fill slippage vs CoinGecko OHLCV candle midpoints, Volume-Weighted Average Slippage (VWAS), P95 tail slippage, total hidden USD cost, adverse-selection candidates (`>=75 bps`), and per-wallet fill scoping.
- **Live Market Divergence Alert Engine (`alerts.js`):** Evaluates configurable thresholds across xStocks spreads, annualized perpetual funding, and median-trimmed cross-venue BTC/ETH/SOL perpetual basis dispersion.
- **Composite Risk Grading (`risk.js`), Tokenized-Stock Consensus (`rwa.js`) & Wallet Haircut (`wallet.js`):** Unit-tested risk flags (`SEVERE_DRAWDOWN`, `STAGNANT_VOLUME`), multi-issuer median spreads with Jupiter fallback, and executable liquidation NAV math.

---

## Quick Start (Judges & Developers)

```bash
git clone https://github.com/bryanphandhy/solana-lp-lens.git
cd solana-lp-lens

# 1. Run all 28 quantitative CLMM, Frontier, Execution-Quality, Alert, RWA & Wallet unit tests
npm test

# 2. Build static production bundle (dist/)
npm run build

# 3. Launch local server at http://127.0.0.1:4173/
npm run dev
```

Copy `.env.example` only if you want to reference optional CoinGecko key instructions — no `.env` file is required to run locally or in production.

---

## Attribution & Disclaimer

- **Crypto Price & Market Data – via [CoinGecko API](https://www.coingecko.com/en/api)**
- **On-chain Solana DEX data provided by [GeckoTerminal](https://www.geckoterminal.com/solana/pools)**
- Execution quotes & token audits via [Jupiter](https://jup.ag/) and Solana Mainnet RPC.
- Independent open-source project built for the CoinGecko *Long Tail* Hackathon — not affiliated with or endorsed by CoinGecko. Analytical risk modeling only; not financial advice.

## License

MIT License — see [LICENSE](./LICENSE).
