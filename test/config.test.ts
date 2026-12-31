import assert from "node:assert/strict";
import { test } from "node:test";
import { BadConfig, readConfig, readShape } from "../src/config.ts";

test("names, lines and pipelines are read", () => {
  const [one, two] = readConfig("receivers:\n  redis/a:\n    endpoint: x\n  otlp:\nservice:\n  pipelines:\n    metrics/x: {receivers: [redis/a]}\n    logs: {receivers: [redis/a]}\n");
  assert.deepEqual([one!.name, one!.type, one!.line, one!.signals], ["redis/a", "redis", 2, ["metrics", "logs"]]);
  assert.deepEqual([two!.name, two!.signals, two!.body.kind], ["otlp", [], "empty"]);
});

test("no value of the configuration survives reading", () => {
  const used = readConfig("receivers:\n  redis: {password: hunter2, list: [secret1], number: 4242}\n");
  assert.doesNotMatch(JSON.stringify(used), /hunter2|secret1|4242/);
});

test("a YAML error gives the line and never the text around it", () => {
  assert.throws(() => readConfig("receivers:\n  redis:\n    password: 'hunter2\n   x: [\n"), (error: Error) => error instanceof BadConfig && /near line \d+$/.test(error.message) && !error.message.includes("hunter2"));
});

test("aliases and merge keys are followed", () => {
  const [, second] = readConfig("receivers:\n  a: &base {endpoint: x, timeout: 1s}\n  b:\n    <<: *base\n    more: 1\n");
  assert.deepEqual(second!.body.kind === "map" && second!.body.entries.map((entry) => entry.name), ["endpoint", "timeout", "more"]);
});

test("a small file that unfolds into a huge one is refused", () => {
  const bomb = ["a: &a [1,1,1,1,1,1,1,1,1,1]", ..."bcdefg".split("").map((name, index) => `${name}: &${name} [${Array(10).fill(`*${"abcdef"[index]}`).join(",")}]`)].join("\n");
  assert.throws(() => readShape(bomb), BadConfig);
});

test("a file without receivers says so", () => {
  for (const text of ["", "exporters: {}", "receivers:", "just text", "receivers: [a]"]) assert.throws(() => readConfig(text), /no receivers section/);
});
