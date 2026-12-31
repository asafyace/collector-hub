/**
 * Asks the 65 questions in eval/questions.json and counts the right answers.
 * The "tune" half was used to choose the limits in src/ask.ts. The "held" half was written at the same time and only measured.
 */
import { readFileSync } from "node:fs";
import { Library } from "../src/ask.ts";
import { Catalog } from "../src/catalog.ts";

interface Question { set: "tune" | "held"; q: string; id: string | null; has?: string }
const questions: Question[] = JSON.parse(readFileSync(new URL("../eval/questions.json", import.meta.url), "utf8"));
const catalog = Catalog.load();
const version = catalog.version(process.argv[2] ?? "0.160");
const library = new Library(catalog, version);
export const results: Record<string, Record<string, number>> = {};
for (const { set, q, id, has } of questions) {
  const answer = library.ask(q);
  const row = (results[set] ??= { "answered, first passage right": 0, "answered, second or third right": 0, "answered wrongly": 0, "stayed silent, had an answer": 0, "stayed silent, rightly": 0, "answered, nothing to answer": 0 });
  if (id && !new RegExp(has!).test(catalog.get(id, version)?.doc + JSON.stringify(catalog.get(id, version)?.metrics))) throw new Error(`Bad question: ${q}`);
  const right = answer.passages.findIndex((passage) => passage.id === id && new RegExp(has!).test(`${passage.heading} ${passage.text}`));
  const kind = !answer.answered ? (id ? "stayed silent, had an answer" : "stayed silent, rightly") : !id ? "answered, nothing to answer" : right === 0 ? "answered, first passage right" : right > 0 ? "answered, second or third right" : "answered wrongly";
  row[kind]!++;
  if (process.env.SHOW && (process.env.SHOW === set) && !/first passage|rightly/.test(kind)) console.log(`${kind}: ${q}\n    ${answer.passages.map((passage) => `${passage.id}/${passage.heading}`).join(" | ") || answer.about.map((item) => item.type).join()}`);
}
console.table(Object.fromEntries(Object.entries(results).map(([set, row]) => [set, row])));
