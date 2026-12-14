# SolanaLP Lens

**Solana Concentrated Liquidity (CLMM) Position Planner, Real-OHLCV Impermanent Loss Backtester, Jupiter Execution Slippage Analyzer & Risk Terminal — powered by CoinGecko API.**

Built for the **CoinGecko *Long Tail* Hackathon — Trading & Financial Markets Track** on Superteam Earn.

- **Live Web App:** https://bryanphandhy.github.io/solana-lp-lens/
- **Zero-Install Local Run:** `npm run dev` (requires Node.js >= 20, zero external npm dependencies, zero required API keys)
- **Automated Quantitative Math Tests:** `npm test`

---

## Why SolanaLP Lens?

Long-tail Solana DEX pools on **Raydium, Orca Whirlpools, Meteora DLMM, and PumpSwap** advertise triple-digit headline APRs that hide three silent killers:
1. **Concentrated Impermanent Loss & Out-of-Range Droughts** — tight CLMM bounds earn `$0` fees the moment volatile long-tail tokens leave `[P_a, P_b]`.
2. **Entry/Exit Execution Slippage & Thin TVL** — real round-trip routing impact on thin Solana pairs can erase weeks of LP fees.
3. **Token Authority & Wash-Volume Traps** — active Solana Mint/Freeze authorities, concentrated top holders, or low unique trader counts inflate headline volume.

**SolanaLP Lens** puts **verified closed-form CLMM math + real historical CoinGecko OHLCV data + live Jupiter Solana slippage quotes** side by side so traders, LPs, and treasuries see exact net equity and risk before deploying capital.

---

## Role of CoinGecko API

CoinGecko API drives every quantitative workflow in the app through a rate-limit-safe token-bucket queue + dual-layer `localStorage` SWR cache (`src/api/coingecko.js`):

| Feature | CoinGecko Endpoint | What It Powers |
|---|---|---|
| **Long-Tail Pool Discovery** | `GET /networks/solana/trending_pools` & `new_pools` & `/search/pools` | Live discovery across Raydium, Orca, Meteora & PumpSwap (including dead/dying long-tail pools) |
| **Same-Pair Cross-DEX Comparator** | `GET /networks/solana/tokens/{mint}/pools` | Compares TVL, 24h Volume, Vol/TVL, and Fee APR across all Solana DEXes for any mint |
| **Survivorship-Free Backtester** | `GET /networks/solana/pools/{pool}/ohlcv/{hour\|day}` | Candle-by-candle real historical CLMM range occupancy, fee accrual, IL, drawdown, VaR(95%), CVaR(95%) |
| **Wash-Volume & Whale Audit** | `GET /networks/solana/pools/{pool}/trades` | Analyzes up to 300 real swaps for buy pressure, median vs p95 trade skew, and unique trader ratio |
| **Funding/Basis & RWA Monitor** | `GET /api/v3/derivatives` & `/api/v3/coins/markets` (`solana-ecosystem`, `real-world-assets-rwa`) | Perpetual funding rate / basis monitor alongside Solana & tokenized RWA dispersion |

- **Zero-Key Out-of-the-Box:** Runs immediately via CoinGecko's public onchain & v3 endpoints with automatic pacing to prevent `HTTP 429`.
- **Optional Analyst/Pro Upgrade:** Judges or traders can optionally paste a CoinGecko Demo or Pro API key inside **Tab 5** (`sessionStorage` only — never bundled, never persisted to disk or git).

---

## Meaningful Solana Integration

- **Live Jupiter Swap v1 Multi-Size Slippage Curve (`lite-api.jup.ag/swap/v1/quote`):** Measures real executable Solana price impact (bps) and DEX route hops at `$250`, `$1,000`, `$5,000`, and `$25,000` and applies it directly to backtest entry/exit costs.
- **Solana On-Chain Token Security Audit (`lite-api.jup.ag/tokens/v2/search`):** Inspects on-chain `mintAuthorityDisabled`, `freezeAuthorityDisabled`, `topHoldersPercentage`, `holderCount`, and `organicScore`.
- **Solana Wallet Standard & Execution Handoff (`src/api/solana.js`):** Read-only Phantom/Solflare wallet connection (`window.solana`), exact CLMM token deposit sizing (`x0` base + `y0` quote), verified deep links to Raydium CLMM / Orca Whirlpools / Meteora DLMM / PumpSwap / Jupiter / Solscan, and Solana Pay reference URIs.

---

## Exact Quantitative Mathematics (`src/math/`)

All formulas are pure, deterministic, transparent, and verified by `node --test`:

- **Exact Deposit Conservation:** For deposit $V_0$ at $P_0 \in (P_a, P_b)$:
  $$L = \frac{V_0}{2\sqrt{P_0} - \sqrt{P_a} - P_0/\sqrt{P_b}}, \quad x_0 = L\left(\frac{1}{\sqrt{P_0}} - \frac{1}{\sqrt{P_b}}\right), \quad y_0 = L(\sqrt{P_0} - \sqrt{P_a}), \quad x_0 P_0 + y_0 = V_0$$
- **Exact CLMM Mark-to-Market & Impermanent Loss:** Evaluates in-range, 100%-base ($P \le P_a$), and 100%-quote ($P \ge P_b$) transitions against the exact same-deposit HODL benchmark $x_0 P + y_0$.
- **Conservative Fee Modeling:** Active liquidity boost is explicitly capped (`<= 3.5x` via $\sqrt{\text{Eff}}$) and every assumption (fee tier, effective share, entry/exit slippage bps, Solana tx fee) is displayed next to the headline numbers.
- **Risk Metrics:** Annualized realized volatility, peak-to-trough max drawdown, historical VaR(95%), CVaR(95%), Sortino ratio, and composite 0–100 risk grade.

---

## Quick Start (Judges & Developers)

```bash
git clone https://github.com/bryanphandhy/solana-lp-lens.git
cd solana-lp-lens

# 1. Run all quantitative CLMM, IL, risk & backtester unit tests
npm test

# 2. Build static production bundle (dist/)
npm run build

# 3. Launch local server at http://127.0.0.1:4173/
npm run dev
```

## License

MIT License — see [LICENSE](./LICENSE).
