import assert from "node:assert/strict";
import { test } from "node:test";
import { check, similar } from "../src/check.ts";
import { config, real, small } from "./helpers.ts";

const one = (body: string, version = 0, pipelines?: string, catalog = small()) => check(catalog, config(body, pipelines), version)[0]!;

test("a correct configuration has nothing to say", () => {
  const result = one("endpoint: x\ntls: {insecure: true}\nrules: [{name: a}]\nlabels: {anything: b}");
  assert.deepEqual([result.state, result.notes, result.problems], ["ok", [], []]);
});

test("a misspelled setting is found at any depth, with its line and a suggestion", () => {
  const result = one("endpont: x\ntls:\n  insecur: true\nrules:\n  - nam: a");
  assert.equal(result.state, "problem");
  assert.deepEqual(result.problems.map(({ path, line, verdict, maybe }) => [path, line, verdict, maybe]), [["endpont", 3, "unknown", "endpoint"], ["tls.insecur", 5, "unknown", "insecure"], ["rules.nam", 7, "unknown", undefined]]);
  assert.match(result.notes.join(), /refuse to start/);
});

test("where the sources disagree or stop, the answer is that we can't tell", () => {
  assert.equal(one("ghost: 1").state, "unclear", "on the page, not in the schema");
  assert.equal(one("extra: {anything: 1}").state, "unclear", "the schema stops there");
  assert.match(one("endpoint: x", 0, undefined, small({ settings: [{ from: 0, value: null }] })).notes.join(), /not checked/);
});

test("the real collector has the last word", () => {
  const catalog = small({}, { "0.1.0": { lampreceiver: { accepted: [["hidden"]], refused: [["old_way"], ["ghost"]] } } });
  assert.equal(one("hidden: 1", 0, undefined, catalog).state, "ok");
  assert.equal(one("old_way: 1", 0, undefined, catalog).state, "problem");
  assert.equal(one("ghost: 1", 0, undefined, catalog).state, "problem");
  assert.equal(one("old_way: 1", 1, undefined, catalog).state, "ok", "a correction holds for one release only");
});

test("an integration that ignores unknown names is reported differently", () => {
  const catalog = small({}, { "0.1.0": { lampreceiver: { accepted: [], refused: [], silent: true } } });
  assert.match(one("nothing_like_it: 1", 0, undefined, catalog).notes.join(), /ignore it and say nothing/);
  assert.match(one("tls: {nothing_like_it: 1}", 0, undefined, catalog).notes.join(), /may ignore it/);
  const later = small({}, { "0.3.0": { lampreceiver: { accepted: [], refused: [], silent: true } } });
  assert.equal(one("old_way: 1", 2, undefined, later).state, "unclear", "it left the list and may still work");
});

test("old, new and wrong names", () => {
  assert.match(one("endpoint: x", 1).notes.join(), /old name that still works. The new one is table_lamp/);
  assert.equal(one("endpoint: x", 1).state, "ok");
  const early = check(small(), "receivers: {table_lamp: }\nservice: {pipelines: {metrics: {receivers: [table_lamp]}}}", 0)[0]!;
  assert.match(early.notes.join(), /doesn't work in 0.1.0. Use lamp/);
  assert.match(check(small(), "receivers: {lmap: }", 0)[0]!.notes.join(), /No receiver called lmap/);
});

test("an integration that the ready made program lacks can't be confirmed", () => {
  const absent = small({}, { "0.1.0": { lampreceiver: { accepted: [], refused: [], absent: true } } });
  assert.match(one("endpoint: x", 0, undefined, absent).notes.join(), /for Linux doesn't include it/);
  assert.equal(one("endpoint: x", 0, undefined, absent).state, "unclear");
});

test("an old name that only the source knows is not accepted", () => {
  const catalog = small({}, { "0.2.1": { lampreceiver: { accepted: [], refused: [], noOldName: true } } });
  assert.match(one("endpoint: x", 1, undefined, catalog).notes.join(), /The name lamp doesn't work in 0.2.1/);
});

test("pipelines are part of the check", () => {
  assert.match(one("endpoint: x", 0, "logs: {receivers: [lamp]}").notes.join(), /in a logs pipeline, but in 0.1.0 it only gives metrics/);
  assert.match(one("endpoint: x", 0, "metrics: {receivers: [other]}").notes.join(), /No pipeline uses it/);
});

test("suggestions stay close", () => {
  assert.equal(similar("colection_interval", ["collection_interval", "endpoint"]), "collection_interval");
  assert.equal(similar("abc", ["xyz"]), undefined);
});

test("the published schema of 0.151 misplaces TLS for postgresql, and the hub doesn't repeat it", () => {
  const text = (body: string) => `receivers: {postgresql: ${body}}\nservice: {pipelines: {metrics: {receivers: [postgresql]}}}`;
  const version = real.version("0.151");
  assert.equal(check(real, text("{username: a, tls: {ca_file: x}}"), version)[0]!.state, "ok");
  assert.equal(check(real, text("{username: a, ca_file: x}"), version)[0]!.state, "problem");
});
