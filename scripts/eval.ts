/**
 * Asks the 99 questions in eval/questions.json on three releases and counts the right answers.
 * The 65 marked "tune" were used to choose the limits in src/ask.ts. The 34 marked "held" were written
 * before the last round of tuning, without looking at the answers, and only measured after it.
 */
import { readFileSync } from "node:fs";
import { Library } from "../src/ask.ts";
import { Catalog } from "../src/catalog.ts";

const RIGHT = 17;
const INVENTED = 1;

interface Question { set: "tune" | "held"; q: string; id: string | null; has?: string }
const questions: Question[] = JSON.parse(readFileSync(new URL("../eval/questions.json", import.meta.url), "utf8"));
const catalog = Catalog.load();
const releases = process.argv.length > 2 ? process.argv.slice(2) : ["0.150", "0.160", "0.167"];
export const results: Record<string, Record<string, number>> = {};
for (const release of releases) {
  const version = catalog.version(release);
  const library = new Library(catalog, version);
  for (const { set, q, id, has } of questions) {
  const answer = library.ask(q);
  const row = (results[`${set} ${release}`] ??= { "answered, first passage right": 0, "answered, second or third right": 0, "answered wrongly": 0, "stayed silent, had an answer": 0, "stayed silent, rightly": 0, "answered, nothing to answer": 0 });
  if (id && !new RegExp(has!).test(catalog.get(id, version)?.doc + JSON.stringify(catalog.get(id, version)?.metrics))) throw new Error(`Bad question: ${q}`);
  const right = answer.passages.findIndex((passage) => passage.id === id && new RegExp(has!).test(`${passage.heading} ${passage.text}`));
  const kind = !answer.answered ? (id ? "stayed silent, had an answer" : "stayed silent, rightly") : !id ? "answered, nothing to answer" : right === 0 ? "answered, first passage right" : right > 0 ? "answered, second or third right" : "answered wrongly";
  row[kind]!++;
  if (process.env.SHOW === set && !/first passage|rightly/.test(kind)) console.log(`${kind}: ${q}\n    ${answer.passages.map((passage) => `${passage.id}/${passage.heading}`).join(" | ") || answer.about.map((item) => item.type).join()}`);
}
}
console.table(results);
// The floor, a little under what was measured, so that a change that makes it worse stops the build.
const sum = (kinds: string[]) => Object.entries(results).filter(([set]) => set.startsWith("held")).reduce((total, [, row]) => total + kinds.reduce((part, kind) => part + row[kind]!, 0), 0) / releases.length;
const [right, invented] = [sum(["answered, first passage right", "answered, second or third right"]), sum(["answered, nothing to answer"])];
if (right < RIGHT || invented > INVENTED) throw new Error(`Worse than before on the held set: ${right} right, ${invented} answers to questions without one`);
