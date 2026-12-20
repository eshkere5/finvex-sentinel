# Finvex Sentinel (English summary)

**control of AI agents in financial workflows**

[![CI](https://github.com/eshkere5/finvex-sentinel/actions/workflows/ci.yml/badge.svg)](https://github.com/eshkere5/finvex-sentinel/actions/workflows/ci.yml)

**Problem:** an agentic trading workflow is hard to demonstrate safely without real brokers,
keys or money. A static UI also does not prove that reservations, approvals, reconciliation,
auto-stop and the audit trail are one connected system.

**Solution:** a self-contained control-plane demo with a decision gateway, mandates,
approvals, a portfolio/broker port, reconciliation, an auto-stop latch, hash-chained journals
and an eight-step live scenario. Execution uses only demo and `real_fake` adapters. Data is
synthetic and no real money moves.

## Architecture

```mermaid
flowchart LR
  D["Synthetic CSV<br/>BTCUSDT, SBER, AAPL"] --> C["Market context"]
  C --> G["Gateway / guard<br/>allow, revise, deny, needs_approval"]
  G --> R["Runtime 5a<br/>reservation and execution gate"]
  R --> P["PortfolioPort / BrokerPort<br/>demo or real_fake"]
  G --> DB[("SQLite<br/>ledger, reservations, orders")]
  P --> DB
  DB --> J["Audit and hash chains"]
  T["Cached TSFM<br/>q10, q50, q90"] -.->|advisory| C
  R --> UI["Scenario, execution, approvals, journal"]
```

## What is different from finvex-mono

The demo is a history-free export with three assets, synthetic/CC0 data, no network at
startup, no working CLI entrypoints and no real execution provider. `execution.enabled` is
ignored and forced off. Added a **Scenario** page with journal links, a demo reset control,
read-only/rate-limit support for future hosting and a cached TSFM panel. Without torch or
weights the TSFM status is “unavailable”, while q10/q90 cache remains visible.

## Quick start

```powershell
Copy-Item .env.example .env
docker compose up
```

Open <http://127.0.0.1:8780/>. The UI token is temporary and embedded in the page. Ports
8765/8771 are never used. Compose publishes only `127.0.0.1:8780` by default.

Without Docker:

```powershell
python -m venv .venv
.venv/bin/python -m pip install -e ".[dev]"   # Windows: .venv\Scripts\python.exe
make demo
```

Scenario flags: `--pause N`, `--asset BTCUSDT`, `--step 3`, `--serve-only`,
`--adapter demo`, `--read-only`. Stop with a `STOP` file in the printed temp DB directory
or `Ctrl+C`.

## Scenario

Normal order, partial fill, lost response and reconciliation, approval threshold, daily
loss → auto-stop → latch → reset, off-session rejection, stop-all and resume, hash-chain
check and tampered **copy** verification.

## Limitations

Demo only; not a trading signal; no real money, brokers, keys or LLM calls. Runtime arithmetic
is Decimal but historical SQLite fields are `REAL`; integer minor units are a 5b prerequisite
and 5b is not implemented. The TSFM cache is advisory. Read-only mode is hosting preparation,
not a production security perimeter.

Full details: [README.md](README.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md),
[docs/SECURITY.md](docs/SECURITY.md), [docs/TSFM.md](docs/TSFM.md).

License: Apache-2.0 ([LICENSE](LICENSE), [NOTICE](NOTICE)); Kronos source is MIT and model
weights are not included. Synthetic candle data is CC0-1.0.
