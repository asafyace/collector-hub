/**
 * Runs one configuration through every real collector and compares the first release that refuses each
 * integration with the release the upgrade report names.
 *
 *   node scripts/check_since.ts web/example.yaml /folder/with/otelcol-0.151.0/and/the/others
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { Hub } from "../src/hub.ts";

const [file, folder] = process.argv.slice(2);
const hub = new Hub();
const binaries = new Set(readdirSync(folder!));
const releases = hub.catalog.versions.map((version) => version.name);
const text = readFileSync(file!, "utf8");
const work = mkdtempSync(join(tmpdir(), "since-"));
const plan = hub.upgrade(text, releases[0]!, "latest");
let wrong = 0;
for (const { name, findings } of plan.receivers) {
  const stops = findings.filter((finding) => finding.effect === "stops").map((finding) => finding.since);
  const said = releases.find((release) => stops.includes(release)) ?? "never";
  const config = parse(text);
  const signal = Object.keys(config.service.pipelines).find((key) => config.service.pipelines[key].receivers.includes(name))!;
  writeFileSync(join(work, "one.yaml"), stringify({ receivers: { [name]: config.receivers[name] }, exporters: { debug: null }, service: { pipelines: { [signal]: { receivers: [name], exporters: ["debug"] } } } }));
  const seen = releases.find((release) => {
    if (!binaries.has(`otelcol-${release}`)) throw new Error(`No collector for ${release}`);
    try {
      execFileSync(join(folder!, `otelcol-${release}`), ["validate", "--config", join(work, "one.yaml")], { stdio: "pipe", env: { KAFKA_PASSWORD: "x" } });
      return false;
    } catch (error) {
      return /has invalid keys|unknown type|not supported/.test(String((error as { stderr: Buffer }).stderr));
    }
  }) ?? "never";
  if (seen !== said) wrong++;
  console.log(`${seen === said ? "same     " : "DIFFERENT"} ${name}: the hub says ${said}, the collector refuses it from ${seen}`);
}
rmSync(work, { recursive: true, force: true });
process.exitCode = wrong ? 1 : 0;
