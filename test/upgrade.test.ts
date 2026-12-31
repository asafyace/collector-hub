import assert from "node:assert/strict";
import { test } from "node:test";
import type { Change } from "../src/types.ts";
import { planUpgrade } from "../src/upgrade.ts";
import { config, small } from "./helpers.ts";

const change = (over: Partial<Change>): Change => ({ version: 1, repo: "contrib", kind: "breaking", component: "receiver/lamp", text: "Something changed.", ...over });
const plan = (body: string, catalog = small(), from = 0, to = 2, pipelines?: string) => planUpgrade(catalog, config(body, pipelines), from, to);
const texts = (result: ReturnType<typeof plan>, effect: string) => result.receivers[0]!.findings.filter((finding) => finding.effect === effect).map((finding) => `${finding.since} ${finding.text}`);

test("a setting that disappears stops the collector, only if it is used", () => {
  assert.deepEqual(texts(plan("old_way: x"), "stops"), ["0.3.0 The setting old_way is gone."]);
  assert.deepEqual(texts(plan("endpoint: x"), "stops"), []);
});

test("a setting that never worked is not blamed on the upgrade", () => {
  assert.deepEqual(texts(plan("never_was: x"), "stops"), []);
});

test("metrics that go quiet and metrics that appear", () => {
  const [lost, extra] = texts(plan("endpoint: x"), "quiet");
  assert.match(lost!, /^0.3.0 1 metric stops arriving: lamp.light/);
  assert.match(extra!, /^0.3.0 1 new metric arrives by default: lamp.glow/);
});

test("own switches count more than defaults", () => {
  const [first, ...rest] = texts(plan("metrics:\n  lamp.light: {enabled: false}\n  lamp.glow: {enabled: false}"), "quiet");
  assert.deepEqual([first, rest], [undefined, []]);
});

test("metrics don't matter in a pipeline for logs", () => {
  assert.deepEqual(texts(plan("endpoint: x", small({ meta: [{ from: 0, value: { ...small().get("lampreceiver", 0)!.meta, stability: { logs: "beta" } } }] }), 0, 2, "logs: {receivers: [lamp]}"), "quiet"), []);
});

test("a rename is a note while the old name works, and a stop when it doesn't", () => {
  assert.match(texts(plan("endpoint: x"), "read").join(), /0.2.1 lamp is now called table_lamp. The old name still works/);
  const { meta } = small().get("lampreceiver", 1)!;
  const { oldType: _old, ...without } = meta;
  const catalog = small({ meta: [{ from: 0, value: small().get("lampreceiver", 0)!.meta }, { from: 1, value: meta }, { from: 2, value: without }] });
  assert.deepEqual(texts(plan("endpoint: x", catalog), "stops"), ["0.3.0 The name lamp is gone. Use table_lamp."]);
});

test("a removed integration", () => {
  const catalog = small({ meta: [{ from: 0, value: small().get("lampreceiver", 0)!.meta }, { from: 1, value: null }] });
  assert.deepEqual(texts(plan("endpoint: x", catalog), "stops"), ["0.2.1 The ready made contrib collector for Linux no longer has lamp. Its source was removed in 0.2.1."]);
});

test("an integration can leave the ready made program before it leaves the sources", () => {
  const { meta } = small().get("lampreceiver", 0)!;
  const left = small({ meta: [{ from: 0, value: meta }, { from: 1, value: { ...meta, distributions: [] } }] });
  assert.deepEqual(texts(plan("endpoint: x", left), "stops"), ["0.2.1 The ready made contrib collector for Linux no longer has lamp. It needs a custom build."]);
  const facts = { lampreceiver: { accepted: [], refused: [], absent: true as const } };
  const missing = small({}, { "0.2.1": facts, "0.3.0": facts });
  assert.match(texts(plan("endpoint: x", missing), "stops").join(), /^0.2.1 The ready made/);
});

test("where the program never refuses a name, a setting that left the list is not called gone", () => {
  const catalog = small({}, { "0.3.0": { lampreceiver: { accepted: [], refused: [], silent: true } } });
  assert.deepEqual(texts(plan("old_way: x", catalog), "stops"), []);
});

test("only changelog entries about this configuration, and only between the two versions", () => {
  const catalog = small({}, {}, [
    change({}), change({ version: 0, text: "Too early." }), change({ component: "receiver/other", text: "Not ours." }),
    change({ repo: "core", component: "pkg/configtls", kind: "deprecated", text: "Shared." }), change({ kind: "fix", text: "Fixed." }),
  ]);
  const result = plan("endpoint: x", catalog);
  assert.deepEqual(result.changes, { all: 4, yours: 3 });
  const read = texts(result, "read").join("\n");
  assert.match(read, /Something changed/);
  assert.match(read, /In pkg\/configtls, which it is built on: Shared/);
  assert.doesNotMatch(read, /Too early|Not ours|Fixed/);
});
