import type { Catalog } from "./catalog.ts";
import { lifetime, metricsOf, problemsOf } from "./check.ts";
import { readConfig } from "./config.ts";
import type { Change } from "./types.ts";

/** stops: the collector won't start. quiet: it starts, and your data is not the same. read: somebody wrote that you should know. */
export type Effect = "stops" | "quiet" | "read";

export interface Finding {
  effect: Effect;
  text: string;
  line?: number;
  /** The first release where this is true. */
  since: string;
  /** From the changelog, which calls it a breaking change. */
  breaking?: true;
  /** Where to read more. */
  link?: string;
}

export interface UpgradeOf {
  name: string;
  title: string;
  id: string | null;
  findings: Finding[];
}

export interface Upgrade {
  from: string;
  to: string;
  receivers: UpgradeOf[];
  /** Changelog entries in between, and how many of them concern this configuration. */
  changes: { all: number; yours: number };
}

const REPO = { contrib: "opentelemetry-collector-contrib", core: "opentelemetry-collector" };
const link = (change: Change) => (change.issue ? `https://github.com/open-telemetry/${REPO[change.repo]}/issues/${change.issue}` : undefined);
const list = (names: string[]) => (names.length > 4 ? `${names.slice(0, 4).join(", ")} and ${names.length - 4} more` : names.join(", "));

export function planUpgrade(catalog: Catalog, config: string, from: number, to: number): Upgrade {
  const release = (index: number) => catalog.versions[index]!.name;
  const mine = new Set<Change>();
  const receivers = readConfig(config).map((used): UpgradeOf => {
    const id = catalog.named(used.type) ?? null;
    const before = id ? catalog.get(id, from) : null;
    const after = id ? catalog.get(id, to) : null;
    const findings: Finding[] = [];
    /** The first release after `from` where the test holds, and holds from then on. */
    const first = (holds: (version: number) => boolean) => {
      let since = to;
      while (since - 1 > from && holds(since - 1)) since--;
      return release(since);
    };
    if (!id || !before) return { name: used.name, title: before?.meta.title ?? used.type, id, findings };
    // Some receivers leave the ready made program releases before they leave the sources.
    const ready = (version: number) => {
      const receiver = catalog.get(id, version);
      return receiver !== null && !receiver.absent && receiver.meta.distributions.includes("contrib");
    };
    if (ready(from) && !ready(to)) {
      const since = first((version) => !ready(version));
      findings.push({ effect: "stops", line: used.line, text: `The ready made contrib collector for Linux no longer has ${used.type}.${after ? " It needs a custom build." : ` Its source ${lifetime(catalog, id, to)}.`}`, since });
      return { name: used.name, title: before.meta.title, id, findings };
    }
    if (!after) {
      findings.push({ effect: "stops", line: used.line, text: `${used.type} ${lifetime(catalog, id, to)}.`, since: first((version) => !catalog.get(id, version)) });
      return { name: used.name, title: before.meta.title, id, findings };
    }

    const works = (version: number) => {
      const meta = catalog.get(id, version)?.meta;
      return meta?.type === used.type || meta?.oldType === used.type;
    };
    if (works(from) && !works(to)) findings.push({ effect: "stops", line: used.line, text: `The name ${used.type} is gone. Use ${after.meta.type}.`, since: first((version) => !works(version)) });
    else if (after.meta.oldType === used.type) findings.push({ effect: "read", line: used.line, text: `${used.type} is now called ${after.meta.type}. The old name still works.`, since: first((version) => catalog.get(id, version)?.meta.oldType === used.type) });

    const refused = (version: number) => {
      const receiver = catalog.get(id, version);
      return new Map(receiver ? problemsOf(catalog, receiver, used.body).filter((problem) => problem.verdict === "unknown").map((problem) => [problem.path, problem]) : []);
    };
    const already = refused(from);
    for (const [path, problem] of refused(to)) {
      if (already.has(path)) continue;
      findings.push({ effect: after.silent ? "quiet" : "stops", line: problem.line, text: `The setting ${path} is gone.${after.silent ? " The collector may ignore it without a word." : ""}`, since: first((version) => refused(version).has(path)) });
    }

    const had = metricsOf(before, used.body);
    const gets = metricsOf(after, used.body);
    if (!used.signals.length || used.signals.includes("metrics")) {
      const lost = [...had].filter((name) => !gets.has(name));
      const extra = [...gets].filter((name) => !had.has(name));
      if (lost.length) findings.push({ effect: "quiet", text: `${lost.length} ${lost.length === 1 ? "metric stops" : "metrics stop"} arriving: ${list(lost)}. Dashboards and alerts on them go empty.`, since: first((version) => !metricsOf(catalog.get(id, version) ?? before, used.body).has(lost[0]!)) });
      if (extra.length) findings.push({ effect: "quiet", text: `${extra.length} new ${extra.length === 1 ? "metric arrives" : "metrics arrive"} by default: ${list(extra)}. That is more data than today.`, since: first((version) => metricsOf(catalog.get(id, version) ?? before, used.body).has(extra[0]!)) });
    }
    for (const signal of used.signals) {
      const [old, now] = [before.meta.stability[signal], after.meta.stability[signal]];
      if (old && !now) findings.push({ effect: "stops", line: used.line, text: `It no longer gives ${signal}.`, since: first((version) => !catalog.get(id, version)?.meta.stability[signal]) });
      else if (old !== now && /^(deprecated|unmaintained)$/.test(now ?? "")) findings.push({ effect: "read", text: `Its ${signal} are now marked ${now}.`, since: first((version) => catalog.get(id, version)?.meta.stability[signal] === now) });
    }
    // Changes to the integration itself come before changes to a package it shares with others.
    const changes = catalog.changesFor(id, from, to).sort((a, b) => Number(a.shared) - Number(b.shared) || a.version - b.version);
    for (const change of changes) {
      mine.add(change);
      if (change.kind !== "breaking" && change.kind !== "deprecated") continue;
      const url = link(change);
      findings.push({ effect: "read", ...(change.kind === "breaking" ? { breaking: true } : {}), text: `${change.shared ? `In ${change.component}, which it is built on: ` : ""}${change.text}`, since: release(change.version), ...(url ? { link: url } : {}) });
    }
    return { name: used.name, title: after.meta.title, id, findings };
  });
  const unique = new Set([...mine].map((change) => `${change.version}|${change.component}|${change.text}`));
  return { from: release(from), to: release(to), receivers, changes: { all: catalog.countChanges(from, to), yours: unique.size } };
}
