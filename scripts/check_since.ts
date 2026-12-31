/**
 * Takes the examples in the documentation of the first release and runs each one through the real program of
 * every later release. Then it compares the release that first refuses it with the one in the upgrade report.
 *
 *   node scripts/check_since.ts /folder/with/otelcol-0.150.1/and/the/others
 */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { examples } from "./examples_in_docs.ts";
import { Hub } from "../src/hub.ts";

const run = promisify(execFile);
const folder = process.argv[2]!;
const hub = new Hub();
const releases = hub.catalog.versions.map((version) => version.name);
const work = mkdtempSync(join(tmpdir(), "since-"));
const cases = examples(hub.catalog, 0);
const count: Record<string, number> = { "still works, both say so": 0, "stops, same release": 0, "stops, another release": 0, "only the program refuses": 0, "only the hub says it stops": 0, "never worked": 0 };
const notes: string[] = [];

async function refuses(file: string, release: string): Promise<boolean> {
  const output = await run(join(folder, `otelcol-${release}`), ["validate", "--config", file]).then(() => "", (error) => String(error.stderr));
  if (!output) return false;
  return /has invalid keys|unknown type|not supported|invalid character/.test(output);
}

await Promise.all(Array.from({ length: 4 }, async (_, worker) => {
  for (let item = cases.pop(); item; item = cases.pop()) {
    const file = join(work, `${worker}.yaml`);
    writeFileSync(file, item.text);
    let seen = "never";
    for (const release of releases) {
      if (!(await refuses(file, release))) continue;
      seen = release;
      break;
    }
    const stops = hub.upgrade(item.text, releases[0]!, "latest").receivers[0]!.findings.filter((finding) => finding.effect === "stops").map((finding) => finding.since);
    const said = releases.find((release) => stops.includes(release)) ?? "never";
    const kind = seen === releases[0] ? "never worked" : seen === said ? (seen === "never" ? "still works, both say so" : "stops, same release") : said === "never" ? "only the program refuses" : seen === "never" ? "only the hub says it stops" : "stops, another release";
    count[kind]!++;
    if (/only|another/.test(kind)) notes.push(`${kind}: ${item.name}, the hub says ${said}, the program ${seen}`);
  }
}));
rmSync(work, { recursive: true, force: true });
console.log(count);
console.log(notes.sort().join("\n"));
