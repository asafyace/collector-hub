/**
 * Takes the examples out of the documentation of one release and tries them on another one, with the hub
 * and with the real collector, and counts how often the two agree. None of this was used to build the catalog.
 *
 *   node scripts/examples.ts 0.151.0=/path/to/otelcol 0.159.0=/path/to/otelcol 0.167.0=/path/to/otelcol
 */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { parse, stringify } from "yaml";
import { Catalog } from "../src/catalog.ts";
import { check } from "../src/check.ts";

const run = promisify(execFile);
const catalog = Catalog.load();
const folder = mkdtempSync(join(tmpdir(), "examples-"));
const collectors = process.argv.slice(2).map((argument) => argument.split("=") as [string, string]);
const count: Record<string, number> = { "both accept": 0, "both refuse": 0, "hub misses it": 0, "hub is wrong": 0, "hub says it can't tell": 0 };
const cases: { text: string; name: string; from: string; to: string; binary: string }[] = [];

for (const [from] of collectors) {
  const seen = new Set<string>();
  for (const receiver of catalog.all(catalog.version(from))) {
    if (!receiver.meta.distributions.includes("contrib")) continue;
    for (const [, block] of receiver.doc.matchAll(/```ya?ml\s*\n([\s\S]*?)```/g)) {
      let receivers: Record<string, unknown> | undefined;
      try {
        receivers = parse(block!, { logLevel: "silent" })?.receivers;
      } catch {
        continue; // Some examples hold "..." or two documents, and nobody could paste those.
      }
      for (const [name, body] of Object.entries(receivers ?? {})) {
        const signal = Object.keys(receiver.meta.stability)[0]!;
        const text = stringify({ receivers: { [name]: body }, exporters: { debug: null }, service: { pipelines: { [signal]: { receivers: [name], exporters: ["debug"] } } } });
        if (seen.has(text)) continue;
        seen.add(text);
        for (const [to, binary] of collectors) cases.push({ text, name, from, to, binary });
      }
    }
  }
}
const total = cases.length;
const notes: string[] = [];
await Promise.all(Array.from({ length: 4 }, async (_, worker) => {
  for (let item = cases.pop(); item; item = cases.pop()) {
    const file = join(folder, `${worker}.yaml`);
    writeFileSync(file, item.text);
    const output = await run(item.binary, ["validate", "--config", file]).then((ok) => ok.stderr, (error) => String(error.stderr));
    const reasons = [...output.matchAll(/^.*(?:has invalid keys|unknown type|telemetry type is not supported|invalid character).*$/gm)].map((match) => match[0]!.trim().slice(0, 160));
    const [result] = check(catalog, item.text, catalog.version(item.to));
    const refuses = result!.state === "problem";
    const kind = result!.state === "unclear" && reasons.length ? "hub says it can't tell" : reasons.length ? (refuses ? "both refuse" : "hub misses it") : refuses ? "hub is wrong" : "both accept";
    count[kind]!++;
    if (!["both accept", "both refuse"].includes(kind)) notes.push(`${kind}: ${item.name}, docs of ${item.from}, collector ${item.to}: ${reasons[0] ?? [...result!.notes, ...result!.problems.map((problem) => problem.path)].join(" ")}`);
  }
}));
rmSync(folder, { recursive: true, force: true });
console.log(`${total} cases`, count);
if (process.env.SHOW) console.log([...new Set(notes)].sort().slice(0, Number(process.env.SHOW)).join("\n"));
