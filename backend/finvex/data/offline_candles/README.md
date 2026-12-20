# Offline synthetic candles

`AAPL_1d.csv`, `BTCUSDT_1d.csv` and `SBER_1d.csv` are **SYNTHETIC** daily slices used by
the `demo_csv` provider in `configs/providers.yaml`. Every row carries
`synthetic=SYNTHETIC`. The values were generated for this repository with fixed seeds
(`20261220`, `20261221`) and are not Yahoo Finance, exchange, broker or T-Bank Invest data.

- **Source:** deterministic generator for the Finvex Sentinel repository. The earlier 5a
  experiment used a Yahoo Finance chart export for AAPL; it was removed because Yahoo
  Finance terms do not grant redistribution rights for a public repository. No third-party
  prices or volumes remain.
- **Generated:** 2026-12-20.
- **Ranges:** BTCUSDT 2025-12-19 through 2026-12-18 (365 calendar days); SBER and AAPL
  2025-12-19 through 2026-12-18 (261 business days, no holiday calendar).
- **Columns:** `timestamp,open,high,low,close,volume,synthetic`; the CSV provider ignores
  the marker column and validates required OHLCV columns with `check_candles`.
- **License / redistribution:** synthetic series contain no third-party data and are
  released under CC0-1.0 for this repository and demos. The repository's own software
  license is a separate decision for the owner; CC0 applies to these synthetic data files.
- **Limitations:** prices, volumes and date coverage are illustrative, not a market feed,
  not investment advice and not suitable for real trading, calibration or performance
  claims.

T-Bank Invest is not registered as a read-only `MarketDataProvider` in this repository and
its legacy client requires a token/account. The demo uses only this offline synthetic slice;
no network request is made at startup or during the scenario.
