import assert from "node:assert/strict";
import { test } from "node:test";
import { entries, Library, sections, words } from "../src/ask.ts";
import { real, small } from "./helpers.ts";

test("a page is cut at headings and never inside a block of code", () => {
  const long = "word ".repeat(260).trim();
  const parts = sections(`# Title\nintro\n## Setup\n${long}\n\n\`\`\`yaml\n# not a heading\n\na: 1\n\`\`\`\n### TLS\ncerts`);
  assert.deepEqual(parts.map((part) => part.heading), ["", "Setup", "Setup", "Setup > TLS"]);
  assert.match(parts[2]!.text, /^```yaml\n# not a heading\n\na: 1\n```$/);
  assert.equal(parts.map((part) => part.text).join("\n").includes(long), true);
});

test("settings are read from tables and lists", () => {
  const found = entries("| Field | Default | Description |\n|---|---|---|\n| `start_at` | `end` | Where to start |\n\n- `timeout` (default = 1s): how long\n  to wait\n- plain point\n```\n- `code`: no\n```");
  assert.deepEqual(found, [{ name: "start_at", text: "`start_at` · `end` · Where to start" }, { name: "timeout", text: "`timeout` (default = 1s): how long to wait" }]);
});

test("a setting counts as itself and as its parts", () => {
  assert.deepEqual(words("collection_interval"), ["collection_interval", "collection", "interval"]);
  assert.deepEqual(words("Which permissions?"), ["grant"]);
});

test("an answer is a piece of the page of that release, word for word, with a link to it", () => {
  const version = real.version("0.160");
  const answer = new Library(real, version).ask("How do I connect to redis with a username?");
  assert.equal(answer.answered, true);
  const [first] = answer.passages;
  assert.equal(first!.id, "redisreceiver");
  assert.match(first!.link, /^https:\/\/github\.com\/open-telemetry\/opentelemetry-collector-contrib\/blob\/v0\.160\.0\/receiver\/redisreceiver\//);
  for (const passage of answer.passages.filter((passage) => passage.kind === "page")) assert.ok(real.get(passage.id, version)!.doc.includes(passage.text));
});

test("silence when the page doesn't say, with the nearest place to look", () => {
  const answer = new Library(real, real.latest).ask("Does the redis receiver have a dark mode?");
  assert.deepEqual([answer.answered, answer.passages.length, answer.about[0]!.type], [false, 0, "redis"]);
  assert.equal(new Library(real, real.latest).ask("What is the weather in Lisbon?").answered, false);
  assert.equal(new Library(real, real.latest).ask("").answered, false);
});

test("the longest name wins", () => {
  const library = new Library(real, real.latest);
  assert.deepEqual(library.named("kafka metrics interval").map((receiver) => receiver.id), ["kafkametricsreceiver"]);
  assert.deepEqual(library.named("kafka topics").map((receiver) => receiver.id), ["kafkareceiver"]);
});

test("an older answer says when the newest page is different", () => {
  const catalog = small({ doc: [{ from: 0, value: "# Lamp\n\n## Setup\n\nTurn the brass knob." }, { from: 2, value: "# Lamp\n\n## Setup\n\nTurn the silver knob." }] });
  assert.equal(new Library(catalog, 0).ask("lamp knob brass").passages[0]!.newer, "0.3.0");
  assert.equal(new Library(catalog, 2).ask("lamp knob silver").passages[0]!.newer, undefined);
});
