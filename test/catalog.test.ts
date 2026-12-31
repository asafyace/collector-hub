import assert from "node:assert/strict";
import { test } from "node:test";
import { UnknownVersion } from "../src/catalog.ts";
import { history } from "../src/history.ts";
import { render } from "../src/render.ts";
import { real, small } from "./helpers.ts";

test("versions are accepted the way people write them", () => {
  for (const name of ["0.160", "0.160.0", "v0.160.0", "0.160.3"]) assert.equal(real.versions[real.version(name)]!.name, "0.160.0");
  assert.equal(real.version("latest"), real.latest);
  for (const name of ["0.16", "1.0.0", "", "0.160.0; rm"]) assert.throws(() => real.version(name), UnknownVersion);
});

test("the catalog is complete: every integration has a page and a name in every release it exists in", () => {
  for (let version = 0; version <= real.latest; version++) {
    const all = real.all(version);
    assert.ok(all.length > 100);
    for (const receiver of all) assert.ok(receiver.meta.type && receiver.doc.length > 20 && Object.keys(receiver.meta.stability).length, `${receiver.id} ${version}`);
    const types = all.map((receiver) => receiver.meta.type);
    assert.equal(new Set(types).size, types.length);
  }
});

test("a real rename: sqlquery became sql_query in 0.159", () => {
  assert.equal(real.named("sqlquery"), real.named("sql_query"));
  assert.match(history(real, "sqlqueryreceiver").find((moment) => moment.version === "0.159.0")!.events.join(), /Renamed from sqlquery to sql_query/);
});

test("history tells what went and what came", () => {
  const moments = history(small(), "lampreceiver");
  assert.deepEqual(moments.map((moment) => moment.version), ["0.3.0", "0.2.1"]);
  assert.match(moments[0]!.events.join(" "), /Settings gone: old_way.*no longer on by default: lamp.light.*now on by default: lamp.glow/);
});

test("a page can't bring its own HTML or scripts, and its links stay on its release", () => {
  const html = render('<img src=x onerror=alert(1)> [a](javascript:alert(1)) [b](./testdata/config.yaml) [c](#setup) ![d](http://x/y.png)\n\n> [!NOTE]\n> careful', "https://github.com/o/r/blob/v1/receiver/x/README.md");
  assert.doesNotMatch(html, /<img|href="javascript/);
  assert.match(html, /href="https:\/\/github.com\/o\/r\/blob\/v1\/receiver\/x\/testdata\/config.yaml"/);
  assert.match(html, /README.md#setup/);
  assert.match(html, /<strong>Note.<\/strong>/);
});
