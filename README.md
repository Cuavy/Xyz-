# BTC Signal Center — Kalshi 15-minute dashboard

Read-only website for monitoring Coinbase BTC-USD and Kalshi KXBTC15M markets. It does not place trades and requires no Kalshi credentials.

## Features
- Coinbase BTC-USD live WebSocket reference price, sparkline, 1m/5m/15m momentum, session range.
- Current KXBTC15M market and public order book snapshot.
- Experimental YES/NO model probabilities, market midpoint comparison, estimated edge, spread, and heuristic input-quality score.
- Recent settled BTC 15-minute market outcomes from Kalshi live and historical market endpoints.
- Manual trade journal with browser-local win rate and P/L.

## Deploy
Import this folder into Vercel as an `Other` project. Keep the root directory `./`; leave build, output, and install commands blank. The `api/market.js` serverless function is required. No environment variables are needed.

## Important limitations
- The probability model is experimental and uncalibrated. Its quality score is a data-quality heuristic, not the chance a trade wins.
- Coinbase BTC-USD is a spot reference and may differ from the price/index used by Kalshi settlement rules.
- The 4-cent edge buffer, 10-cent take-profit, and 8-cent stop-loss are illustrative placeholders, not optimized trading parameters or verified fee calculations.
- P/L excludes fees, spread, slippage and taxes. Journal data is stored in the current browser's local storage only.
- Market data can be delayed or temporarily unavailable. Historical settled market availability is controlled by Kalshi's API retention tiers.
- No order placement, account access, or automated trading is included.


## Faster Coinbase live feed (upgrade)
The browser now connects to Coinbase Advanced Trade WebSocket at
`wss://advanced-trade-ws.coinbase.com` and subscribes to `market_trades`,
`ticker`, and `heartbeats` for `BTC-USD`.

- Individual market trades update the BTC reference price as they arrive.
- The dashboard displays 30-second buy/sell traded-volume imbalance and trade count.
- Heartbeats keep the connection-health indicator accurate even when price is unchanged.
- Reconnect delay backs off from 1 second to a maximum of 30 seconds after disconnects.
- Existing Kalshi market/order-book polling, historical candles, YES/NO model, and manual-only execution remain in place.

Trade pressure is a descriptive Coinbase taker-side volume measure, not a standalone prediction
or proof of future direction. Coinbase BTC-USD is a spot reference and may differ from
Kalshi's settlement reference. The dashboard's existing probability model remains
experimental and uncalibrated.


## Multi-page chart and technical zones
- `/` remains the main BTC/Kalshi overview page.
- `/chart.html` is a second page on the same deployed domain, linked from the navigation menu.
- The chart uses TradingView Lightweight Charts (loaded from its public CDN) with Coinbase BTC-USD candles and live Coinbase WebSocket trades.
- Timeframes: 1m, 5m, and 15m. Coinbase candle requests are capped to supported granularities (60, 300, 900 seconds) and a 300-candle lookback.
- Supply and demand zones are estimated from recent swing highs/lows and candle bodies. They are visual technical-analysis areas, not verified order-book liquidity or guaranteed support/resistance.

## Supply/demand strength ratings and alerts

The Chart & Zones page now ranks active zones from 1–5 using a rule-based score that combines nearby swing-pivot clustering, subsequent retests, price follow-through after the pivot, and recency. Zones invalidated by a candle close through the far edge are excluded from the active list. Ratings are heuristic labels, not probabilities or confirmation of institutional orders.

The page can show an in-page proximity alert when BTC is within the selected percentage distance of an active zone rated 3/5 or higher. Browser notifications are optional and require the visitor to grant permission. Alerts are rate-limited per zone to avoid repeated notifications. They are informational only and are not trading recommendations.
