import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Hub } from "../src/hub.ts";
import { createApp, type ServerOptions } from "../src/server.ts";
import { real } from "./helpers.ts";

const hub = new Hub(real);
const open: Server[] = [];
after(() => open.forEach((server) => (server.closeAllConnections(), server.close())));
const listen = async (server: Server) => {
  open.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
const start = (options: ServerOptions = {}) => listen(createApp({ hub, ...options }));
const post = (url: string, body: unknown, type = "application/json") => fetch(url, { method: "POST", headers: { "content-type": type }, body: typeof body === "string" ? body : JSON.stringify(body) });
const base = await start();

test("the page and its files are served, and nothing else", async () => {
  for (const path of ["/", "/app.js", "/style.css", "/example.yaml"]) assert.equal((await fetch(base + path)).status, 200);
  for (const path of ["/package.json", "/..%2fpackage.json", "/app.js/../../package.json", "/api/nothing", "/api/receivers/%E0%A4%A"]) assert.ok([400, 404].includes((await fetch(base + path)).status), path);
  assert.match((await fetch(base)).headers.get("content-security-policy")!, /default-src 'self'/);
});

test("the example really has something in every group", async () => {
  const config = await (await fetch(`${base}/example.yaml`)).text();
  const plan = await (await post(`${base}/api/upgrade`, { config, from: "0.151.0", to: "0.167.0" })).json();
  const effects = plan.receivers.flatMap((item: any) => item.findings.map((finding: any) => finding.effect));
  for (const effect of ["stops", "quiet", "read"]) assert.ok(effects.includes(effect), effect);
});

test("the catalog, one integration and a question", async () => {
  const list = await (await fetch(`${base}/api/receivers?version=0.160`)).json();
  assert.ok(list.some((item: any) => item.type === "redis" && item.ready));
  const redis = await (await fetch(`${base}/api/receivers/redis?version=0.160`)).json();
  assert.match(redis.receiver.html, /<p>/);
  assert.equal((await fetch(`${base}/api/receivers/nothing`)).status, 404);
  const answer = await (await fetch(`${base}/api/ask?version=0.160&q=${encodeURIComponent("How do I connect to redis with a username?")}`)).json();
  assert.match(answer.passages[0].html, /username/);
});

test("mistakes in a request get a clear answer and no secrets back", async () => {
  assert.equal((await post(`${base}/api/check`, "{}", "text/plain")).status, 415);
  assert.equal((await post(`${base}/api/check`, "{")).status, 400);
  assert.equal((await post(`${base}/api/upgrade`, { config: "receivers: {redis: }" })).status, 400);
  assert.equal((await post(`${base}/api/check`, { config: "x".repeat(600_000) })).status, 413);
  const wrongVersion = await post(`${base}/api/check`, { config: "receivers: {redis: }", version: "0.99.0" });
  assert.match((await wrongVersion.json()).error, /covers 0.150.1 to/);
  const secret = await (await post(`${base}/api/check`, { config: "receivers:\n  redis:\n    pasword: hunter2\n    x: 'hunter2\n" })).text();
  assert.doesNotMatch(secret, /hunter2/);
  const typo = await (await post(`${base}/api/check`, { config: "receivers:\n  redis:\n    pasword: hunter2\n" })).text();
  assert.match(typo, /"maybe":"password"/);
  assert.doesNotMatch(typo, /hunter2/);
});

test("a connected collector: its version is found, its health is joined with its configuration", async () => {
  let page = 'otelcol_receiver_accepted_metric_points_total{receiver="nginx"} 0\notelcol_scraper_scraped_metric_points_total{receiver="nginx",scraper="nginx"} 0\ntarget_info{service_version="0.151.0"} 1\n';
  const metrics = await listen(createServer((_, response) => (page ? response.end(page) : response.writeHead(500).end())));
  const configFile = join(mkdtempSync(join(tmpdir(), "hub-")), "collector.yaml");
  writeFileSync(configFile, "receivers:\n  nginx: {endpoint: http://x, idle_conn_timeout: 1s}\nservice: {pipelines: {metrics: {receivers: [nginx]}}}\n");
  const url = await start({ metricsUrl: metrics, configFile, pollMs: 20 });
  const read = async () => (await fetch(`${url}/api/collector`)).json();
  let live = await read();
  for (let i = 0; i < 100 && live.trouble; i++) {
    await new Promise((done) => setTimeout(done, 20));
    live = await read();
  }
  assert.equal(live.covered, "0.151.0");
  assert.deepEqual([live.receivers[0].name, live.receivers[0].health.pulse, live.receivers[0].check.state], ["nginx", "empty", "ok"]);
  const plan = await (await post(`${url}/api/upgrade`, { from: "0.151.0" })).json();
  assert.match(JSON.stringify(plan.receivers), /idle_conn_timeout is gone/);

  page = "";
  for (let i = 0; i < 100 && !live.trouble; i++) {
    await new Promise((done) => setTimeout(done, 20));
    live = await read();
  }
  assert.match(live.trouble, /doesn't answer: it answered 500/);
  assert.equal(live.receivers[0].health, null, "old numbers are not shown as if they were current");
});

test("a collector that the catalog doesn't cover still shows its health", async () => {
  const metrics = await listen(createServer((_, response) => response.end('otelcol_receiver_accepted_spans{receiver="otlp"} 5\ntarget_info{service_version="0.90.0"} 1\n')));
  const url = await start({ metricsUrl: metrics, pollMs: 20 });
  await new Promise((done) => setTimeout(done, 150));
  const live = await (await fetch(`${url}/api/collector`)).json();
  assert.deepEqual([live.version, live.covered, live.receivers[0].health.pulse], ["0.90.0", null, "flowing"]);
});
