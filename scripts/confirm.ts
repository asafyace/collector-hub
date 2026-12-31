/**
 * Asks the real collector which setting names it accepts, and writes down where that differs from the
 * schema published with the same release.
 *
 *   node scripts/confirm.ts 0.151.0 /path/to/otelcol-contrib            compare only
 *   node scripts/confirm.ts 0.151.0 /path/to/otelcol-contrib --write    and save the differences
 *
 * Every setting that existed in any release is tried, so the ones that arrived later or were removed are
 * tried too. Each group also gets one made up name. If the collector doesn't complain about that one, it
 * wasn't looking there, and nothing is concluded about the group.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { stringify } from "yaml";
import { Catalog } from "../src/catalog.ts";
import { judge } from "../src/check.ts";
import type { Confirmed, Setting } from "../src/types.ts";

const FILE = fileURLToPath(new URL("../catalog/confirmed.json", import.meta.url));
const run = promisify(execFile);
const [name, binary, write] = process.argv.slice(2);
if (!name || !binary) throw new Error("Give a version and the path of that collector");
const catalog = Catalog.load({ confirmed: false });
const version = catalog.version(name);
const folder = mkdtempSync(join(tmpdir(), "confirm-"));

interface Group {
  path: string[];
  names: string[];
  fake: string;
  /** Names the collector refused here, once it is certain that it looked. */
  refused?: Set<string>;
}

function groupsOf(tree: Setting, path: string[] = [], groups: Group[] = []): Group[] {
  if (!tree.keys) return groups;
  groups.push({ path, names: Object.keys(tree.keys), fake: `made_up_${groups.length}` });
  if (path.length < 6) for (const [key, child] of Object.entries(tree.keys)) groupsOf(child, [...path, key], groups);
  return groups;
}

let files = 0;
async function ask(type: string, signal: string, groups: Group[]): Promise<string> {
  const body: Record<string, any> = {};
  for (const group of groups) {
    let place = body;
    for (const key of group.path) place = place[key] ??= {};
    for (const key of [...group.names, group.fake]) place[key] ??= null;
  }
  const file = join(folder, `${files++}.yaml`);
  writeFileSync(file, stringify({ receivers: { [type]: body }, exporters: { debug: null }, service: { pipelines: { [signal]: { receivers: [type], exporters: ["debug"] } } } }));
  const output = await run(binary!, ["validate", "--config", file]).then((ok) => ok.stderr, (error) => String(error.stderr));
  for (const line of output.matchAll(/has invalid keys: (.+)$/gm)) {
    const refused = line[1]!.split(", ");
    for (const group of groups) if (refused.includes(group.fake)) group.refused = new Set(refused);
  }
  return output;
}

const count: Record<string, number> = { "accepted, hub agrees": 0, "refused, hub agrees": 0, "accepted, hub says no": 0, "refused, hub says yes": 0, "hub is not sure": 0, "groups not visible": 0, "silent about unknown names": 0, "not in the program": 0, "old names it doesn't know": 0 };
const found: Confirmed[string] = {};
const jobs = catalog.all(version).filter((receiver) => receiver.meta.distributions.includes("contrib"));
const receivers = jobs.length;
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let receiver = jobs.pop(); receiver; receiver = jobs.pop()) {
    const { id, meta, settings, doc } = receiver;
    const signal = Object.keys(meta.stability)[0]!;
    const groups = groupsOf(catalog.everySetting(id));
    // Only a made up name, and nothing else that could fail first.
    const alone = await ask(meta.type, signal, [{ path: [], names: [], fake: "made_up" }]);
    if (/unknown type/.test(alone)) {
      count["not in the program"]!++;
      found[id] = { accepted: [], refused: [], absent: true };
      continue;
    }
    const silent = !alone.includes("made_up");
    if (silent) count["silent about unknown names"]!++;
    const noOldName = meta.oldType !== undefined && /unknown type/.test(await ask(meta.oldType, signal, [{ path: [], names: [], fake: "made_up" }]));
    if (noOldName) count["old names it doesn't know"]!++;
    await ask(meta.type, signal, groups);
    // A type error in one group can hide another, so the ones that stayed silent are asked alone.
    for (const group of groups) if (!group.refused) await ask(meta.type, signal, [group]);
    const accepted: string[][] = [];
    const refused: string[][] = [];
    for (const group of groups) {
      if (!group.refused) {
        count["groups not visible"]!++;
        continue;
      }
      let node = settings ?? undefined;
      for (const key of group.path) node = node?.keys?.[key];
      for (const key of group.names) {
        const no = group.refused.has(key);
        const verdict = node ? judge(node, key, doc) : "unclear";
        if (verdict === "unclear") count["hub is not sure"]!++;
        else count[`${no ? "refused" : "accepted"}, hub ${(verdict === "unknown") === no ? "agrees" : no ? "says yes" : "says no"}`]!++;
        if (no && verdict !== "unknown") refused.push([...group.path, key]);
        if (!no && !node?.keys?.[key]) accepted.push([...group.path, key]);
      }
    }
    if (accepted.length || refused.length || silent || noOldName) found[id] = { accepted, refused, ...(silent ? { silent } : {}), ...(noOldName ? { noOldName } : {}) };
  }
}));
rmSync(folder, { recursive: true, force: true });
console.log(JSON.stringify({ version: catalog.versions[version]!.name, receivers, ...count }));
if (write === "--write") {
  const all: Confirmed = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};
  all[catalog.versions[version]!.name] = Object.fromEntries(Object.entries(found).sort());
  const lines = Object.entries(all).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${JSON.stringify(key)}:${JSON.stringify(value)}`);
  writeFileSync(FILE, `{\n${lines.join(",\n")}\n}\n`);
}
