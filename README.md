# Collector Hub

[![tests](https://github.com/asafyace/collector-hub/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/asafyace/collector-hub/actions/workflows/test.yml) [![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) ![node 22.18+](https://img.shields.io/badge/node-22.18%2B-339933)

One place for the 118 ways to get data into the OpenTelemetry Collector, in 18 releases, from 0.150.1 to 0.167.0.

Documentation describes the newest release and yours is probably older. Some failures, like a dead Redis, never show up in the error counter.

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/collector_dark.png"><img src="docs/collector_light.png" alt="A collector on 0.151.0 with five integrations. Redis and nginx get nothing back although the error counter says 0. An upgrade to 0.167.0 stops the collector, because the nginx setting idle_conn_timeout is gone, and adds one new metric."></picture>

## ✨ Technologies

- `TypeScript`
- `Node.js`
- `MCP SDK`
- `markdown-it`
- `YAML`
- `Zod`
- `Docker Compose`
- `GitHub Actions`

## 🚀 Features

- Tells you whether an integration and a setting exist in your version
- Shows which integrations bring data and which quietly don't
- Shows what an upgrade would stop or change
- Answers from the documentation of your version, with a link
- Gives an AI assistant the same answers through four read only MCP tools

## 📍 The Process

The surprise along the way was that the published list of settings didn't match the real program, so every setting was checked against the program of each release. What that found is below.

I asked for a hub like this one. Claude designed it and wrote the code, the tests and this text. It uses only public sources of the OpenTelemetry project, which is not involved in it. The files in `catalog/` come from there under the [Apache 2.0 license](catalog/LICENSE), cut into pieces and corrected as described above. The rest is under the [MIT license](LICENSE).

**The published list of settings was wrong.** The collector publishes a schema of its settings with every release. The real program of all 18 releases was asked about every setting that ever existed. In 1,777 of 143,385 answers it said the opposite of the schema. For `postgresql` in 0.151.0 the schema puts the TLS settings in the wrong place. In 0.167.0 one mistake is left. The corrections are in [catalog/confirmed.json](catalog/confirmed.json).

**A dead database doesn't count as an error.** When Redis is down, or refuses the password, the collector writes it in its log. Its counter `otelcol_scraper_errored_metric_points` stays at 0. An alert on errors never fires. The hub looks for something else: an integration that keeps asking and has never got anything.

**Some integrations swallow typing mistakes.** Most refuse to start when a setting doesn't exist. Six of them, `docker_stats` among them, start, ignore it and say nothing. In the releases from 0.160 to 0.164 it was about 30 of them.

**Some examples in the documentation don't start.** In 0.167.0 one example each for `haproxy`, `oracledb` and `sql_query` uses a name that the program of the same release refuses.

## 🚦 Running the Project

You need Node 22.18 or newer. No account, no key, no cost.

```bash
git clone https://github.com/asafyace/collector-hub && cd collector-hub
npm ci
npm start
```

Open http://localhost:8080 and press **Use an example**.

To see it next to a real collector with a broken Redis:

```bash
docker compose up --build -d
npm run verify                                  # asks the hub what it sees
COLLECTOR_VERSION=0.158.0 docker compose up -d  # the hub follows by itself
```

To connect your own: `COLLECTOR_METRICS_URL=http://localhost:8888/metrics COLLECTOR_CONFIG=/path/to/config.yaml npm start`

To give the same answers to an AI assistant, add it as an MCP server that runs `node /path/to/collector-hub/src/mcp.ts`. It has four tools that only read. The assistant writes the sentences, the hub supplies the evidence.

## How sure are the answers

| Compared with the real program | Result |
|---|---|
| 2,301 times an example from the documentation of one release on the program of another | 2,240 the same answer, 0 wrong, 51 "can't tell". In 10 the program stopped earlier for another reason |
| 237 examples from 0.150.1 on all later releases | 9 stop working, and the upgrade report names the right release for all 9 |

The first runs of these comparisons found four mistakes in the hub, so the zero is a result after repair. Examples in documentation are also simpler than what people really run.

| Questions to the documentation, on three releases | Result |
|---|---|
| 24 with an answer | Right in the first place 65 percent, in the first three 78 percent, wrong 7 percent, silent 15 percent |
| 10 without an answer | Silent 28 of 30 times |

These 34 questions were written before the last tuning and measured after it. They come from the same hand as the code, so expect worse on yours.

Where the schema and the page disagree and the program can't be asked, the hub says it can't tell.

## How it works

```mermaid
flowchart LR
  source[Public release tags] -- sync --> catalog[Catalog of 18 releases]
  program[The real program of each release] -- confirm --> catalog
  catalog --> hub[Hub]
  config[Your configuration] -- names only --> hub
  metrics[Your collector's metrics page] -- version and counters --> hub
  hub --> page[Web page]
  hub --> tools[Tools for an assistant]
```

| Look here | For this |
|---|---|
| [src/check.ts](src/check.ts) | Is this setting real, not real, or impossible to tell |
| [src/upgrade.ts](src/upgrade.ts) | What an upgrade does to one configuration |
| [src/health.ts](src/health.ts) | Alive or not, from counters that never say error |
| [src/ask.ts](src/ask.ts) | Finding the paragraph that answers, or staying silent |
| [scripts/sync.ts](scripts/sync.ts), [scripts/confirm.ts](scripts/confirm.ts) | Where the catalog comes from |

## Decisions

- **The version comes first.** It is read from the running collector, and every link leads to the tag of that release.
- **The program has the last word.** Documentation, schema and changelog are written by people. When they disagree with what the program accepts, the program wins.
- **No model writes the answers.** You get the original words with a link. The price is that it can't combine two pages or guess what you meant.
- **Values are never read.** A configuration holds passwords. Only names and line numbers leave the parser, and an error message never quotes your file.
- **The catalog is in the repository.** It works without the internet, and a change in it can be reviewed like code. The price is 10 MB of generated files.

## When to use something else

- To know only whether a file is valid, run `otelcol-contrib validate`. It is the truth, and the hub is measured against it. It doesn't say why, since when, or what goes quiet.
- To browse the whole ecosystem, use the project's own [Ecosystem Explorer](https://explorer.opentelemetry.io/collector). It covers far more and knows nothing about your collector.
- To filter release notes, there is the [release notes comparator](https://wbollock.github.io/otel_upgrade_helper/).

## Tests

```bash
npm test             # 54 tests, about three seconds
npm run eval         # 99 questions on three releases
npm run verify       # 7 checks against the running Docker stack
```

On every push GitHub also opens the page in a browser on a desktop and a phone size, and compares the hub with three real collectors.

What is not tested: a collector on Kubernetes, one with thousands of integrations, or one that somebody uses for work. The MCP server has only talked to a test client.

## Limits

- Receivers only. Processors, exporters, extensions and connectors in your configuration are not checked.
- Names only. It doesn't know whether a value is right.
- The settings are checked against the contrib program. A custom build can differ.
- Health needs the metrics page of the collector. It sees that nothing arrives and not why.
- A new release needs `npm run sync` and `scripts/confirm.ts`. Nothing does that by itself.
- There is no login. It listens on your machine only, so keep it there.
