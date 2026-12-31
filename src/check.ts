import { bare, type Catalog, type Receiver } from "./catalog.ts";
import { find, readConfig, type Shape, type Used } from "./config.ts";
import type { Setting } from "./types.ts";

export interface Problem {
  path: string;
  line: number;
  /** "unknown": the published schema and the documentation both miss it. "unclear": there is no way to tell from what is published. */
  verdict: "unknown" | "unclear";
  /** A setting that does exist at the same place and looks alike. */
  maybe?: string;
}

export type State = "ok" | "problem" | "unclear";

export interface Checked {
  name: string;
  line: number;
  /** Null when no release in the catalog has it. */
  id: string | null;
  title: string;
  state: State;
  /** What the reader should know, most important first. */
  notes: string[];
  problems: Problem[];
  signals: string[];
}

/** How far apart two names are, counted in changed letters. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1]! + 1, row[j]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

export function similar(name: string, names: string[]): string | undefined {
  const best = names.map((other) => ({ other, far: distance(bare(name), bare(other)) })).sort((a, b) => a.far - b.far)[0];
  return best && best.far <= Math.floor(name.length / 4) ? best.other : undefined;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** True when the documentation shows this name in code or as a YAML key. */
export const documented = (doc: string, name: string) => new RegExp(`\`${escape(name)}\`|^[\\s#>-]*"?${escape(name)}"?\\s*:`, "m").test(doc);

/** What one name means at one place in the tree of settings. */
export function judge(node: Setting, name: string, doc: string): "known" | "unknown" | "unclear" {
  if (node.refused?.includes(name)) return "unknown";
  if (node.keys?.[name] || node.any) return "known";
  if (node.open) return "unclear";
  return documented(doc, name) ? "unclear" : "unknown";
}

export function findProblems(settings: Setting, body: Shape, doc: string, path: string[] = []): Problem[] {
  if (body.kind === "list") return settings.items ? body.items.flatMap((item) => findProblems(settings.items!, item, doc, path)) : [];
  if (body.kind !== "map") return [];
  return body.entries.flatMap(({ name, line, value }): Problem[] => {
    const verdict = judge(settings, name, doc);
    const next = settings.keys?.[name] ?? settings.any;
    if (verdict === "known") return next ? findProblems(next, value, doc, [...path, name]) : [];
    const maybe = similar(name, Object.keys(settings.keys ?? {}));
    return [{ path: [...path, name].join("."), line, verdict, ...(maybe ? { maybe } : {}) }];
  });
}

/** The names in one configuration that this release doesn't take, or that can't be judged. */
export function problemsOf(catalog: Catalog, receiver: Receiver, body: Shape): Problem[] {
  if (!receiver.settings) return [];
  const found = findProblems(receiver.settings, body, receiver.doc);
  if (!receiver.silent) return found;
  // This program never refuses a name at the top level, so there it can't settle anything.
  const ever = catalog.everySetting(receiver.id).keys ?? {};
  return found.flatMap((problem): Problem[] => {
    if (problem.path.includes(".")) return [problem];
    if (problem.verdict === "unclear" && documented(receiver.doc, problem.path)) return []; // The page is the only witness, and its word is enough.
    // A setting on its way out often still works for a while after it left the published list.
    return [problem.verdict === "unknown" && ever[problem.path] ? { ...problem, verdict: "unclear" } : problem];
  });
}

/** In which releases an integration exists, in words. */
export function lifetime(catalog: Catalog, id: string, version: number): string {
  const exists = catalog.versions.map((_, index) => catalog.get(id, index) !== null);
  const later = exists.indexOf(true, version);
  const earlier = exists.lastIndexOf(true, version);
  if (later > version) return `arrived in ${catalog.versions[later]!.name}`;
  return `was removed in ${catalog.versions[earlier + 1]!.name}`;
}

function checkOne(catalog: Catalog, used: Used, version: number): Checked {
  const base = { name: used.name, line: used.line, signals: used.signals, problems: [] };
  const id = catalog.named(used.type);
  const release = catalog.versions[version]!.name;
  if (!id) {
    const near = similar(used.type, catalog.all(version).map((receiver) => receiver.meta.type));
    return { ...base, id: null, title: used.type, state: "problem", notes: [`No receiver called ${used.type} exists in any release of this catalog.${near ? ` Did you mean ${near}?` : " It may come from a custom build."}`] };
  }
  const receiver = catalog.get(id, version);
  const latest = receiver ?? [...catalog.versions.keys()].reverse().map((index) => catalog.get(id, index)).find(Boolean)!;
  if (!receiver) return { ...base, id, title: latest.meta.title, state: "problem", notes: [`It doesn't exist in ${release}. It ${lifetime(catalog, id, version)}.`] };

  const { meta } = receiver;
  const notes: string[] = [];
  let state: State = "ok";
  const worse = (next: State) => {
    if (next === "problem" || state === "ok") state = next;
  };
  if (used.type !== meta.type && used.type !== meta.oldType) {
    worse("problem");
    notes.push(`The name ${used.type} doesn't work in ${release}. Use ${meta.type}.`);
  } else if (used.type === meta.oldType) notes.push(`${used.type} is an old name that still works. The new one is ${meta.type}.`);
  for (const signal of used.signals) {
    if (meta.stability[signal]) continue;
    worse("problem");
    notes.push(`It is in a ${signal} pipeline, but in ${release} it only gives ${Object.keys(meta.stability).join(" and ")}.`);
  }
  const problems = problemsOf(catalog, receiver, used.body);
  const unknown = problems.filter((problem) => problem.verdict === "unknown");
  if (unknown.length) {
    worse("problem");
    const effect = !receiver.silent ? "The collector will refuse to start." : unknown.every((problem) => !problem.path.includes(".")) ? "The collector will start, ignore it and say nothing." : "The collector may ignore it and say nothing.";
    notes.push(`${unknown.length === 1 ? "One setting doesn't" : `${unknown.length} settings don't`} exist in ${release}. ${effect}`);
  }
  if (!receiver.settings) {
    worse("unclear");
    notes.push(`${release} publishes no list of settings for it, so the names below it were not checked.`);
  } else if (problems.length > unknown.length) worse("unclear");
  if (!used.signals.length) notes.push("No pipeline uses it, so it does nothing.");
  if (receiver.absent) {
    worse("unclear");
    notes.push(`The ready made contrib collector for Linux doesn't include it in ${release}.`);
  } else if (!meta.distributions.includes("contrib")) {
    worse("unclear");
    notes.push(`It is not part of the ready made contrib collector in ${release}. ${meta.distributions.length ? `It is in ${meta.distributions.join(", ")}.` : "It needs a custom build."}`);
  }
  const shaky = Object.entries(meta.stability).filter(([signal, level]) => used.signals.includes(signal) && /^(development|unmaintained|deprecated)$/.test(level));
  for (const [signal, level] of shaky) notes.push(`Its ${signal} are marked ${level} in ${release}.`);
  return { ...base, id, title: meta.title, state, notes, problems };
}

export const check = (catalog: Catalog, config: string, version: number): Checked[] => readConfig(config).map((used) => checkOne(catalog, used, version));

/** Which metrics arrive with this configuration, after its own switches. */
export function metricsOf(receiver: Receiver, body: Shape): Set<string> {
  const scrapers = find(body, "scrapers");
  const names = new Set<string>();
  const read = (from: Shape | undefined, scraper?: string) => {
    const switches = find(from, "metrics");
    for (const [name, metric] of Object.entries(receiver.metrics)) {
      if (metric.scraper !== scraper) continue;
      const own = find(find(switches, name), "enabled");
      if (own?.kind === "switch" ? own.on : metric.on) names.add(name);
    }
  };
  read(body);
  if (scrapers?.kind === "map") for (const { name, value } of scrapers.entries) read(value, name);
  return names;
}
