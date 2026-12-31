import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CatalogFile, Change, Confirmed, Meta, Metric, ReceiverFile, Revision, Setting, Version } from "./types.ts";

const FOLDER = fileURLToPath(new URL("../catalog", import.meta.url));

/** One integration as it was in one release. */
export interface Receiver {
  id: string;
  meta: Meta;
  doc: string;
  /** Null when this release published no schema, so its settings can't be checked. */
  settings: Setting | null;
  metrics: Record<string, Metric>;
  /** Both come from trying the real collector of this release. See Confirmation. */
  silent: boolean;
  absent: boolean;
  /** The page on GitHub, at the tag of this release. */
  source: string;
}

function at<T>(revisions: Revision<T>[], version: number): T | null {
  let found: T | null = null;
  for (const revision of revisions) {
    if (revision.from > version) break;
    found = revision.value;
  }
  return found;
}

/** "sql_query", "sqlquery" and "sqlqueryreceiver" are the same integration. */
export const bare = (name: string) => name.toLowerCase().replace(/receiver$/, "").replace(/[^a-z0-9]/g, "");

export class UnknownVersion extends Error {}

export class Catalog {
  readonly versions: Version[];
  readonly files: ReadonlyMap<string, ReceiverFile>;
  private readonly changes: Change[];
  private readonly counts: number[];
  /** Every name an integration was ever configured with, in any release. */
  private readonly names = new Map<string, string>();
  private readonly confirmed: Confirmed;
  private readonly corrected = new Map<string, Setting>();

  constructor(catalog: CatalogFile, files: ReceiverFile[], confirmed: Confirmed = {}) {
    this.confirmed = confirmed;
    this.versions = catalog.versions;
    this.changes = catalog.changes;
    this.counts = catalog.counts;
    this.files = new Map(files.map((file) => [file.id, file]));
    for (const file of files) {
      for (const { value } of file.meta) for (const name of [value?.type, value?.oldType]) if (name) this.names.set(name, file.id);
    }
  }

  static load({ folder = FOLDER, confirmed = true } = {}): Catalog {
    const read = (path: string) => JSON.parse(readFileSync(join(folder, path), "utf8"));
    const files = readdirSync(join(folder, "receivers")).filter((name) => name.endsWith(".json")).sort();
    const corrections = confirmed && existsSync(join(folder, "confirmed.json")) ? read("confirmed.json") : {};
    return new Catalog(read("catalog.json"), files.map((name) => read(join("receivers", name))), corrections);
  }

  get latest(): number {
    return this.versions.length - 1;
  }

  /** Accepts 0.151, 0.151.0, v0.151.0 or "latest", and any patch of a release. */
  version(name: string): number {
    if (name === "latest") return this.latest;
    const release = /^v?(0\.\d+)(?:\.\d+)?$/.exec(name.trim())?.[1];
    const index = this.versions.findIndex((version) => release !== undefined && version.name.startsWith(`${release}.`));
    if (index < 0) throw new UnknownVersion(`This catalog covers ${this.versions[0]!.name} to ${this.versions[this.latest]!.name}, not "${name.slice(0, 40)}"`);
    return index;
  }

  get(id: string, version: number): Receiver | null {
    const file = this.files.get(id);
    const meta = file && at(file.meta, version);
    if (!file || !meta) return null;
    const facts = this.facts(file, version);
    const { oldType: _oldType, ...withoutOldName } = meta;
    const { contrib, core } = this.versions[version]!;
    const [repo, tag] = file.repo === "core" ? ["opentelemetry-collector", core] : ["opentelemetry-collector-contrib", contrib];
    return {
      id,
      meta: facts?.noOldName ? withoutOldName : meta,
      doc: at(file.doc, version) ?? "",
      settings: this.settings(file, version),
      metrics: at(file.metrics, version) ?? {},
      silent: facts?.silent === true,
      absent: facts?.absent === true,
      source: `https://github.com/open-telemetry/${repo}/blob/${tag}/receiver/${id}/README.md`,
    };
  }

  /** All the settings an integration had in any release, as published. */
  everySetting(id: string): Setting {
    const merge = (trees: Setting[]): Setting => {
      const { keys: _keys, ...first } = trees.at(-1) ?? {};
      const names = [...new Set(trees.flatMap((tree) => Object.keys(tree.keys ?? {})))];
      const keys = names.map((name) => [name, merge(trees.flatMap((tree) => tree.keys?.[name] ?? []))]);
      return { ...first, ...(names.length ? { keys: Object.fromEntries(keys) } : {}) };
    };
    return merge((this.files.get(id)?.settings ?? []).flatMap((revision) => revision.value ?? []));
  }

  private facts(file: ReceiverFile, version: number) {
    return this.confirmed[this.versions[version]!.name]?.[file.id];
  }

  /** The published schema, corrected where the real collector of that release said otherwise. */
  private settings(file: ReceiverFile, version: number): Setting | null {
    const published = at(file.settings, version);
    const facts = this.facts(file, version);
    if (!facts?.accepted.length && !facts?.refused.length) return published;
    const key = `${file.id}@${version}`;
    const done = this.corrected.get(key);
    if (done) return done;
    const tree = structuredClone(published ?? {});
    const every = this.everySetting(file.id);
    const place = (root: Setting, path: string[]) => path.reduce<Setting | undefined>((node, name) => node?.keys?.[name], root);
    for (const path of facts.refused) {
      const parent = place(tree, path.slice(0, -1));
      if (!parent) continue;
      delete parent.keys?.[path.at(-1)!];
      (parent.refused ??= []).push(path.at(-1)!);
    }
    const added = new Set(facts.accepted.map((path) => path.join("\n")));
    for (const path of facts.accepted) {
      const parent = place(tree, path.slice(0, -1));
      if (!parent) continue;
      const { keys, ...node } = place(every, path) ?? {};
      // Settings below it are only listed when the collector confirmed them too.
      const below = Object.keys(keys ?? {}).some((name) => added.has([...path, name].join("\n")));
      (parent.keys ??= {})[path.at(-1)!] = keys && !below ? { ...node, open: true } : node;
    }
    this.corrected.set(key, tree);
    return tree;
  }

  all(version: number): Receiver[] {
    return [...this.files.keys()].map((id) => this.get(id, version)).filter((receiver) => receiver !== null);
  }

  /** The integration behind a name in a configuration file, whatever the release. */
  named(name: string): string | undefined {
    return this.names.get(name) ?? (this.files.has(name) ? name : undefined);
  }

  /** Changelog entries about one integration, or about a package it is built on, after `from` and up to `to`. */
  changesFor(id: string, from: number, to: number): (Change & { shared: boolean })[] {
    const file = this.files.get(id);
    if (!file) return [];
    const uses = new Set(file.uses.map((use) => use.replace(/^\w+:/, "")));
    const matches = (change: Change): "own" | "shared" | null => {
      for (const component of change.component.split(/,\s*/)) {
        const [group, ...rest] = component.split("/");
        const name = rest.join("/");
        if (group === "receiver" && bare(rest[0] ?? "") === bare(id)) return "own";
        if ([...uses].some((use) => use === component || use.startsWith(`${component}/`) || (change.repo === "core" && name && use.split("/").at(-1) === name))) return "shared";
      }
      return null;
    };
    return this.changes
      .filter((change) => change.version > from && change.version <= to)
      .flatMap((change) => {
        const match = matches(change);
        return match ? [{ ...change, shared: match === "shared" }] : [];
      });
  }

  countChanges(from: number, to: number): number {
    return this.counts.slice(from + 1, to + 1).reduce((sum, count) => sum + count, 0);
  }
}
