/** One node in the tree of settings that an integration accepts. */
export interface Setting {
  /** The type as the schema names it. Missing when the node only groups others. */
  type?: string;
  about?: string;
  /** Settings below this one, by name. */
  keys?: Record<string, Setting>;
  /** A list, and what each entry looks like. */
  items?: Setting;
  /** Names the user chooses, and what sits below each of them. */
  any?: Setting;
  /** The schema stops here, so nothing can be said about what is below. */
  open?: true;
  /** Names that the real collector refused here, whatever the documentation says. */
  refused?: string[];
}

export interface Metric {
  on: boolean;
  about: string;
  unit?: string;
  /** Set when the metric belongs to one part of an integration that has to be switched on by name. */
  scraper?: string;
}

export interface Meta {
  /** The name used in a configuration file. */
  type: string;
  /** An older name that still works in this version. */
  oldType?: string;
  title: string;
  about: string;
  /** Stability per kind of data, for example { metrics: "beta" }. */
  stability: Record<string, string>;
  /** Which ready made collectors include it. */
  distributions: string[];
  owners: number;
  seekingOwners: boolean;
}

/** A value and the first version (as a position in the list of versions) where it looked like this. Null means it was not there. */
export interface Revision<T> {
  from: number;
  value: T | null;
}

export interface ReceiverFile {
  /** The folder in the source, which stays the same when the name in the configuration changes. */
  id: string;
  repo: "contrib" | "core";
  meta: Revision<Meta>[];
  doc: Revision<string>[];
  settings: Revision<Setting>[];
  metrics: Revision<Record<string, Metric>>[];
  /** Shared packages this one is built on. Their changes are its changes too. */
  uses: string[];
}

export interface Version {
  /** The version of the program people run, for example 0.163.2. */
  name: string;
  /** The tags of the sources it was built from. */
  contrib: string;
  core: string;
  date: string;
}

export type ChangeKind = "breaking" | "deprecated" | "new" | "enhancement" | "fix";

export interface Change {
  version: number;
  repo: "contrib" | "core";
  kind: ChangeKind;
  /** As written in the changelog, for example receiver/redis. */
  component: string;
  text: string;
  detail?: string;
  issue?: string;
}

export interface CatalogFile {
  versions: Version[];
  /** Only the entries about receivers and the packages they share. */
  changes: Change[];
  /** How many entries each release published in total. */
  counts: number[];
}

/** What the real collector of one release said about one integration, where that adds to the published schema. */
export interface Confirmation {
  /** Settings it takes that the schema doesn't list, and the other way around. */
  accepted: string[][];
  refused: string[][];
  /** It takes any name at the top level and says nothing about the ones it doesn't know. */
  silent?: true;
  /** Listed as part of the contrib collector, but not in the program published for Linux. */
  absent?: true;
  /** The older name is written down in the source, but the program doesn't know it. */
  noOldName?: true;
}
/** By release, then by integration. */
export type Confirmed = Record<string, Record<string, Confirmation>>;
