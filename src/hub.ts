import { Library, type Answer } from "./ask.ts";
import { Catalog } from "./catalog.ts";
import { check } from "./check.ts";
import { history } from "./history.ts";
import { planUpgrade } from "./upgrade.ts";

/** Everything the web page and the assistant tools can do, in one place, so both give the same answers. */
export class Hub {
  readonly catalog: Catalog;
  private readonly libraries = new Map<number, Library>();
  constructor(catalog = Catalog.load()) {
    this.catalog = catalog;
  }

  private library(version: number): Library {
    const library = this.libraries.get(version) ?? new Library(this.catalog, version);
    // The most recently used one goes last. Three releases in memory are enough.
    this.libraries.delete(version);
    this.libraries.set(version, library);
    if (this.libraries.size > 3) this.libraries.delete(this.libraries.keys().next().value!);
    return library;
  }

  list(release: string) {
    const version = this.catalog.version(release);
    return this.catalog.all(version).map(({ id, meta, absent, source }) => ({ id, type: meta.type, oldType: meta.oldType ?? null, title: meta.title, about: meta.about, stability: meta.stability, ready: meta.distributions.includes("contrib") && !absent, source })).sort((a, b) => a.title.localeCompare(b.title, "en", { sensitivity: "base" }));
  }

  details(id: string, release: string) {
    const version = this.catalog.version(release);
    const known = this.catalog.named(id);
    if (!known) return null;
    return { id: known, receiver: this.catalog.get(known, version), history: history(this.catalog, known), changes: this.catalog.changesFor(known, version, this.catalog.latest) };
  }

  ask(question: string, release: string, id?: string): Answer {
    return this.library(this.catalog.version(release)).ask(question.slice(0, 500), id ? this.catalog.named(id) : undefined);
  }

  check(config: string, release: string) {
    const version = this.catalog.version(release);
    return { version: this.catalog.versions[version]!.name, receivers: check(this.catalog, config, version) };
  }

  upgrade(config: string, from: string, to: string) {
    return planUpgrade(this.catalog, config, this.catalog.version(from), this.catalog.version(to));
  }
}
