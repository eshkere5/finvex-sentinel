# Finvex Sentinel

Open stand of Finvex: the interface a person uses to control trading AI agents. The interface is in Russian.

**[Open the stand](https://eshkere5.github.io/finvex-sentinel/)**: no installation, training data only.

![Terminal](docs/screenshots/terminal.png)

## What it is

Finvex sits between a trading agent and an exchange. The agent proposes an order, Finvex checks it against the rules and
returns one of four decisions: allow, change the size, reject or ask a person.

This repository contains only the interface with an explanation for every section. There is no server, rule engine, forecast or
exchange connection here. The working version is developed privately.

## Run it

Node.js 22 or newer is required.

```powershell
cd ui
npm ci
npm run dev
```

Open <http://127.0.0.1:5173/>. For a static build run `npm run build` and serve `ui/dist`.

The panel in the bottom right corner explains the current section: what it is, how it works, why it is needed and what to try.

## What is not real

- Prices, accounts, agents, news and results are made up. They say nothing about profitability.
- Server answers are recorded in advance. Rules are not evaluated: any manual order is accepted and marked as a training one.
- Actions change the page until it is reloaded. Nothing is sent to a server, keys are not accepted.

The stand gives no trading signals and no investment advice.

## License

[Apache License 2.0](LICENSE), see also [NOTICE](NOTICE) and [third-party components](docs/THIRD_PARTY_NOTICES.md). The license
does not cover the private working version.
