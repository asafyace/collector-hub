/**
 * Builds the catalog from the public source of the OpenTelemetry Collector.
 * Reads release tags with git, keeps only what differs between releases, and writes catalog/.
 *
 *   npm run sync              every release since 0.150, the first with a settings schema for nearly every integration
 *   npm run sync -- 0.160     every release since 0.160
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import type { Change, ChangeKind, Meta, Metric, ReceiverFile, Revision, Setting, Version } from "../src/types.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CACHE = process.env.SYNC_CACHE ?? join(ROOT, ".cache");
const CORE_MODULE = "go.opentelemetry.io/collector/";
const REPOS = {
  contrib: "https://github.com/open-telemetry/opentelemetry-collector-contrib",
  core: "https://github.com/open-telemetry/opentelemetry-collector",
} as const;
type Repo = keyof typeof REPOS;
const RELEASES = "https://github.com/open-telemetry/opentelemetry-collector-releases";

const git = (repo: Repo, ...args: string[]) => execFileSync("git", ["-C", join(CACHE, repo), ...args], { maxBuffer: 1 << 30 });
const number = (version: string) => version.split(".").map(Number);
const compare = (a: string, b: string) => {
  const [x, y] = [number(a), number(b)];
  return x[0]! - y[0]! || x[1]! - y[1]! || x[2]! - y[2]!;
};

const list = (url: string) => execFileSync("git", ["ls-remote", "--tags", "--refs", url, "refs/tags/v0.*"], { maxBuffer: 1 << 28 }).toString().split("\n").flatMap((line) => /refs\/tags\/v(0\.\d+\.\d+)$/.exec(line)?.[1] ?? []).sort(compare);
const minor = (version: string) => version.split(".").slice(0, 2).join(".");

/**
 * The programs people download have their own version numbers: 0.163.2 was built from the sources tagged 0.163.0,
 * and the sources tagged 0.164.1 were never released as a program. So the list starts from the programs.
 */
function findReleases(since: string): { name: string; contrib: string; core: string }[] {
  const programs = new Map(list(RELEASES).filter((version) => compare(version, `${since}.0`) >= 0).map((version) => [minor(version), version]));
  const [contrib, core] = [list(REPOS.contrib), list(REPOS.core)];
  return [...programs.values()].flatMap((name) => {
    const source = (tags: string[]) => tags.filter((tag) => minor(tag) === minor(name) && compare(tag, name) <= 0).at(-1);
    const [one, two] = [source(contrib), source(core)];
    return one && two ? [{ name, contrib: `v${one}`, core: `v${two}` }] : [];
  });
}

function fetchTags(repo: Repo, tags: string[]): void {
  const folder = join(CACHE, repo);
  if (!existsSync(folder)) {
    mkdirSync(folder, { recursive: true });
    git(repo, "init", "-q");
    git(repo, "remote", "add", "origin", REPOS[repo]);
    git(repo, "config", "remote.origin.promisor", "true");
    git(repo, "config", "remote.origin.partialclonefilter", "blob:none");
  }
  const have = new Set(git(repo, "tag").toString().split("\n"));
  const missing = tags.filter((tag) => !have.has(tag)).map((tag) => `refs/tags/${tag}:refs/tags/${tag}`);
  if (missing.length) git(repo, "fetch", "-q", "--filter=blob:none", "--depth", "1", "origin", ...missing);
}

/** Unpacks the few files we read from one release. */
function unpack(repo: Repo, version: string, target: string): void {
  const patterns = ["receiver/*/README.md", "**/metadata.yaml", "**/config.schema.*"].map((glob) => `:(glob)${glob}`);
  mkdirSync(target, { recursive: true });
  execFileSync("tar", ["x", "-C", target], { input: git(repo, "archive", `v${version}`, "--", ...patterns), maxBuffer: 1 << 30 });
}

const clean = (text: unknown) => String(text ?? "").replace(/\s+/g, " ").trim();
const readYaml = (path: string): any => (existsSync(path) ? parse(readFileSync(path, "utf8")) : undefined);

/** Follows references between schema files, including the ones that cross into the other repository. */
class Schemas {
  private readonly files = new Map<string, any>();
  private readonly trees: Record<Repo, string>;
  readonly uses = new Set<string>();
  /** References that lead nowhere. Everything below them stays open instead of being called wrong. */
  readonly lost = new Set<string>();
  constructor(trees: Record<Repo, string>) {
    this.trees = trees;
  }

  load(repo: Repo, folder: string): any {
    const key = `${repo}:${folder}`;
    if (!this.files.has(key)) {
      // Newer releases publish some packages as JSON only, and some as half YAML and half JSON.
      const [yaml, json] = ["yaml", "json"].map((kind) => readYaml(join(this.trees[repo], folder, `config.schema.${kind}`)));
      const main = yaml?.properties || yaml?.allOf ? yaml : { ...json, ...yaml };
      this.files.set(key, yaml || json ? { ...main, $defs: { ...json?.$defs, ...yaml?.$defs } } : undefined);
    }
    return this.files.get(key);
  }

  private follow(ref: string, repo: Repo, folder: string): { schema: any; repo: Repo; folder: string; key: string } | null {
    if (!/[./]/.test(ref)) {
      const file = this.load(repo, folder);
      return { schema: file?.$defs?.[ref] ?? (ref === "config" ? file : undefined), repo, folder, key: `${repo}:${folder}#${ref}` };
    }
    let path = ref;
    let next = repo;
    if (ref.startsWith(CORE_MODULE)) {
      path = ref.slice(CORE_MODULE.length);
      next = "core";
    } else if (ref.startsWith("github.com/open-telemetry/opentelemetry-collector-contrib/")) {
      path = ref.split("/").slice(3).join("/");
      next = "contrib";
    } else if (ref.startsWith("/")) path = ref.slice(1);
    else if (ref.startsWith(".")) path = posix.join(folder, ref);
    else return null;
    const dot = path.lastIndexOf(".");
    const target = path.slice(0, dot);
    const name = path.slice(dot + 1);
    if (/^(pkg|internal|config|scraper)\//.test(target) || next !== repo) this.uses.add(`${next}:${target}`);
    const file = this.load(next, target);
    const schema = file?.$defs?.[name] ?? (name === "config" ? file : undefined);
    return { schema, repo: next, folder: target, key: `${next}:${target}#${name}` };
  }

  build(schema: any, repo: Repo, folder: string, seen: string[] = [], quiet = false): Setting {
    if (!schema || typeof schema !== "object") return { open: true };
    const node: Setting = {};
    const merge = (other: Setting) => {
      if (other.keys) node.keys = { ...node.keys, ...other.keys };
      if (other.items) node.items ??= other.items;
      if (other.any) node.any ??= other.any;
      if (other.open) node.open = true;
      if (other.type) node.type ??= other.type;
      if (other.about) node.about ??= other.about;
    };
    if (schema.description && !quiet) node.about = clean(schema.description);
    if (typeof schema.$ref === "string") {
      const found = this.follow(schema.$ref, repo, folder);
      if (!found?.schema) this.lost.add(schema.$ref);
      if (!found?.schema || seen.includes(found.key)) node.open = true;
      else merge(this.build(found.schema, found.repo, found.folder, [...seen, found.key], quiet));
    }
    for (const part of schema.allOf ?? []) merge(this.build(part, repo, folder, seen, quiet));
    for (const [name, child] of Object.entries(schema.properties ?? {})) {
      // One entry per metric, already described under metrics. Names are enough here.
      const plain = quiet || name === "metrics" || name === "resource_attributes";
      node.keys = { ...node.keys, [name]: this.build(child, repo, folder, seen, plain) };
    }
    if (schema.additionalProperties && typeof schema.additionalProperties === "object") node.any = this.build(schema.additionalProperties, repo, folder, seen, quiet);
    if (schema.items) node.items = this.build(schema.items, repo, folder, seen, quiet);
    if (schema.type && schema.type !== "object") node.type ??= schema.format ?? String(schema.type);
    const said = node.keys || node.items || node.any || node.type;
    if (!said || schema.anyOf || schema.oneOf || schema.additionalProperties === true) node.open = true;
    return node;
  }
}

function readMetrics(folder: string): Record<string, Metric> {
  const metrics: Record<string, Metric> = {};
  const add = (file: string, inside: boolean) => {
    const metadata = readYaml(file);
    for (const [name, metric] of Object.entries<any>(metadata?.metrics ?? {})) {
      metrics[name] = {
        on: metric.enabled === true,
        about: clean(metric.description),
        ...(metric.unit ? { unit: String(metric.unit) } : {}),
        ...(inside ? { scraper: String(metadata.type) } : {}),
      };
    }
  };
  add(join(folder, "metadata.yaml"), false);
  const inside = join(folder, "internal", "scraper");
  if (existsSync(inside)) for (const name of readdirSync(inside).sort()) add(join(inside, name, "metadata.yaml"), true);
  return metrics;
}

function readMeta(metadata: any, id: string): Meta {
  const stability: Record<string, string> = {};
  for (const [level, kinds] of Object.entries<any>(metadata.status?.stability ?? {})) for (const kind of kinds) stability[kind] = level;
  return {
    type: String(metadata.type),
    ...(metadata.deprecated_type ? { oldType: String(metadata.deprecated_type) } : {}),
    title: clean(metadata.display_name ?? id).replace(/ Receiver$/i, ""),
    about: clean(metadata.description),
    stability,
    distributions: metadata.status?.distributions ?? [],
    owners: metadata.status?.codeowners?.active?.length ?? 0,
    seekingOwners: metadata.status?.codeowners?.seeking_new === true,
  };
}

/** The status table is generated from metadata.yaml, which we read directly. */
const readDoc = (path: string) =>
  existsSync(path)
    ? readFileSync(path, "utf8").replace(/<!-- status autogenerated section -->([\s\S]*?)<!-- end autogenerated section -->/, (_all, block: string) => /^# .*$/m.exec(block)?.[0] ?? "").replace(/<!--[\s\S]*?-->/g, "").trim()
    : "";

const KINDS: [RegExp, ChangeKind][] = [
  [/breaking/i, "breaking"],
  [/deprecat/i, "deprecated"],
  [/new component/i, "new"],
  [/enhancement/i, "enhancement"],
  [/bug fix/i, "fix"],
];

function readChanges(repo: Repo, text: string, versions: Version[]): Change[] {
  const changes: Change[] = [];
  const positions = new Map<string, number>(versions.flatMap((version, index) => {
    const [major, minor] = version.name.split(".");
    return Array.from({ length: 20 }, (_, patch) => [`${major}.${minor}.${patch}`, index] as const);
  }));
  let version: number | undefined;
  let kind: ChangeKind | undefined;
  let open: Change | undefined;
  for (const line of text.split("\n")) {
    if (line.startsWith("## ")) {
      version = positions.get(/v(0\.\d+\.\d+)/.exec(line)?.[1] ?? "");
      kind = open = undefined;
    } else if (line.startsWith("### ")) {
      kind = KINDS.find(([pattern]) => pattern.test(line))?.[1];
      open = undefined;
    } else if (version !== undefined && kind) {
      const entry = /^- `([^`]+)`: (.*)$/.exec(line);
      if (entry) {
        const issue = /\(#(\d+)(?:, #\d+)*\)\s*$/.exec(entry[2]!);
        open = { version, repo, kind, component: entry[1]!, text: entry[2]!.replace(/\s*\((?:#\d+(?:, )?)+\)\s*$/, "").trim(), ...(issue ? { issue: issue[1]! } : {}) };
        changes.push(open);
      } else if (open && /^\s{2}\S|^\s*$|^\s{3,}/.test(line)) open.detail = `${open.detail ?? ""}${line.replace(/^ {2}/, "")}\n`;
      else open = undefined;
    }
  }
  for (const change of changes) {
    const detail = change.detail?.trim();
    if (detail) change.detail = detail;
    else delete change.detail;
  }
  return changes;
}

const since = process.argv[2] ?? "0.150";
const releases = findReleases(since);
fetchTags("contrib", releases.map((release) => release.contrib));
fetchTags("core", releases.map((release) => release.core));
const versions: Version[] = releases.map((release) => ({ ...release, date: git("contrib", "log", "-1", "--format=%cs", release.contrib).toString().trim() }));
console.log(`${versions.length} releases, from ${versions[0]!.name} to ${versions.at(-1)!.name}`);

const work = mkdtempSync(join(tmpdir(), "collector-hub-"));
const receivers = new Map<string, ReceiverFile>();
const snapshots: Map<string, { repo: Repo; meta: Meta; doc: string; settings: Setting | null; metrics: Record<string, Metric>; uses: string[] }>[] = [];

for (const version of versions) {
  const trees = { contrib: join(work, version.name, "contrib"), core: join(work, version.name, "core") };
  unpack("contrib", version.contrib.slice(1), trees.contrib);
  unpack("core", version.core.slice(1), trees.core);
  const found: (typeof snapshots)[number] = new Map();
  const lost = new Set<string>();
  const add = (repo: Repo, id: string) => {
    const folder = join(trees[repo], "receiver", id);
    const metadata = readYaml(join(folder, "metadata.yaml"));
    if (metadata?.status?.class !== "receiver") return;
    const schemas = new Schemas(trees);
    const schema = schemas.load(repo, `receiver/${id}`);
    const settings = schema ? schemas.build(schema, repo, `receiver/${id}`) : null;
    for (const ref of schemas.lost) lost.add(ref);
    found.set(id, {
      repo,
      meta: readMeta(metadata, id),
      doc: readDoc(join(folder, "README.md")),
      settings,
      metrics: readMetrics(folder),
      uses: [...schemas.uses].filter((name) => !name.endsWith("/internal/metadata")).sort(),
    });
  };
  for (const id of readdirSync(join(trees.contrib, "receiver"))) add("contrib", id);
  add("core", "otlpreceiver");
  snapshots.push(found);
  console.log(`${version.name}: ${found.size} receivers, ${[...found.values()].filter((item) => item.settings).length} with a settings schema, ${lost.size} references that lead nowhere${lost.size ? `: ${[...lost].join(" ")}` : ""}`);
}

function revisions<T>(values: (T | null)[]): Revision<T>[] {
  const result: Revision<T>[] = [];
  values.forEach((value, from) => {
    if (!result.length || JSON.stringify(result.at(-1)!.value) !== JSON.stringify(value)) result.push({ from, value });
  });
  return result;
}

for (const id of new Set(snapshots.flatMap((snapshot) => [...snapshot.keys()]))) {
  const over = snapshots.map((snapshot) => snapshot.get(id));
  receivers.set(id, {
    id,
    repo: over.find(Boolean)!.repo,
    meta: revisions(over.map((item) => item?.meta ?? null)),
    doc: revisions(over.map((item) => item?.doc ?? null)),
    settings: revisions(over.map((item) => item?.settings ?? null)),
    metrics: revisions(over.map((item) => item?.metrics ?? null)),
    uses: [...new Set(over.flatMap((item) => item?.uses ?? []))].sort(),
  });
}

const last = versions.at(-1)!;
const every = [
  ...readChanges("contrib", git("contrib", "show", `${last.contrib}:CHANGELOG.md`).toString(), versions),
  ...readChanges("core", git("core", "show", `${last.core}:CHANGELOG.md`).toString(), versions),
];
const counts = versions.map((_, index) => every.filter((change) => change.version === index).length);
const changes = every.filter((change) => change.repo === "core" || /\b(receiver|pkg|internal|scraper|config)\//.test(change.component));

const output = join(ROOT, "catalog");
rmSync(join(output, "receivers"), { recursive: true, force: true });
mkdirSync(join(output, "receivers"), { recursive: true });
for (const [id, file] of receivers) writeFileSync(join(output, "receivers", `${id}.json`), JSON.stringify(file) + "\n");
writeFileSync(join(output, "catalog.json"), `{"versions":${JSON.stringify(versions)},"counts":${JSON.stringify(counts)},"changes":[\n${changes.map((change) => JSON.stringify(change)).join(",\n")}\n]}\n`);
rmSync(work, { recursive: true, force: true });
console.log(`${receivers.size} receivers and ${changes.length} changes written to ${dirname(join(output, "x"))}`);
