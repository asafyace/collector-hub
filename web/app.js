/** @typedef {{name: string, date: string}} Release */
/** @type {Release[]} */
let versions = [];
/** The pasted configuration stays in this variable and goes nowhere else but this hub. */
let pasted = "";
let pinned = "";
let turn = 0;

const page = /** @type {HTMLElement} */ (document.getElementById("page"));
const picker = /** @type {HTMLSelectElement} */ (document.getElementById("version"));

/**
 * @param {string} tag
 * @param {Record<string, any>} [props]
 * @param {...(Node | string | null | undefined | false)} children
 */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key in node && key !== "list") /** @type {any} */ (node)[key] = value;
    else if (value !== undefined) node.setAttribute(key, value);
  }
  node.append(...children.filter((child) => child !== null && child !== undefined && child !== false).map((child) => /** @type {Node | string} */ (child)));
  return node;
}

/** @param {string} path @param {unknown} [body] */
async function api(path, body) {
  const response = await fetch(path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.error);
  return answer;
}

const query = (/** @type {Record<string, string | undefined>} */ values) => new URLSearchParams(/** @type {any} */ (Object.fromEntries(Object.entries(values).filter(([, value]) => value)))).toString();
const outside = (/** @type {string} */ href, /** @type {string} */ text) => el("a", { href, target: "_blank", rel: "noopener noreferrer" }, text);
const inside = (/** @type {string} */ id, /** @type {string} */ text) => el("a", { href: `#/i/${id}` }, text);
const tag = (/** @type {string} */ kind, /** @type {string} */ text) => el("span", { className: `tag ${kind}` }, text);
const code = (/** @type {string} */ text) => el("code", {}, text);
const versionPicker = (/** @type {string} */ value, /** @type {string} */ label, /** @type {(value: string) => void} */ change) =>
  el("select", { "aria-label": label, onchange: (/** @type {any} */ event) => change(event.target.value) }, ...versions.map(({ name }) => el("option", { value: name, selected: name === value }, name)));

const PULSE = /** @type {Record<string, [string, string]>} */ ({ flowing: ["good", "Data arrives"], stopped: ["bad", "Went quiet"], empty: ["bad", "Gets nothing"], refused: ["bad", "Loses data"], waiting: ["none", "Waiting"] });
const STATE = /** @type {Record<string, [string, string]>} */ ({ ok: ["good", "Settings exist"], problem: ["bad", "Will not work"], unclear: ["warn", "Can't tell"] });

/** @param {any} check */
function checkView(check) {
  const quiet = check.problems.length && check.notes.some((/** @type {string} */ note) => note.includes("say nothing"));
  const [kind, text] = quiet ? ["bad", "Ignored setting"] : /** @type {[string, string]} */ (STATE[check.state]);
  return [
    el("p", {}, tag(kind, text), " ", ...check.notes.flatMap((/** @type {string} */ note) => [note, " "])),
    ...check.problems.slice(0, 8).map((/** @type {any} */ problem) => el("p", { className: "small" }, code(problem.path), ` on line ${problem.line} `, problem.verdict === "unclear" ? "can't be confirmed from what this version publishes." : "is not a setting of this version.", problem.maybe ? ` Did you mean ${problem.maybe}?` : "")),
  ];
}

/** @param {any[]} receivers */
const receiverList = (receivers) => el("ul", { className: "list" }, ...receivers.map(({ name, health, check }) => {
  const pulse = health && PULSE[health.pulse];
  return el("li", { className: "item" },
    el("div", { className: "name" }, check?.id ? inside(check.id, name) : name, check ? el("div", { className: "line" }, `line ${check.line}`) : null),
    el("div", {}, pulse && el("p", {}, tag(pulse[0], pulse[1]), " ", health.text), ...(check ? checkView(check) : [])));
}));

const EFFECTS = /** @type {[string, string, string, string][]} */ ([
  ["stops", "bad", "Stops the collector", "stop the collector"],
  ["quiet", "warn", "Changes your data", "change your data without an error"],
  ["read", "none", "Read before you go", "notes to read"],
]);

/** @param {string} from @param {string | undefined} config */
function upgradeView(from, config) {
  const box = el("section");
  const draw = async (/** @type {string} */ to) => {
    const head = el("h2", {}, "If you upgrade to ", versionPicker(to, "Upgrade to", draw));
    try {
      const plan = await api("/api/upgrade", { ...(config ? { config } : {}), from, to });
      const all = plan.receivers.flatMap((/** @type {any} */ item) => item.findings.map((/** @type {any} */ finding) => ({ ...finding, item })));
      const parts = EFFECTS.map(([effect, kind, title]) => {
        const found = all.filter((/** @type {any} */ finding) => finding.effect === effect);
        if (!found.length) return null;
        const items = el("ul", { className: "list" }, ...found.map((/** @type {any} */ { item, text, line, since, link, breaking }) => el("li", { className: "item" },
          el("div", { className: "name" }, item.id ? inside(item.id, item.name) : item.name, el("div", { className: "line" }, `since ${since}${line ? `, line ${line}` : ""}`)),
          el("p", {}, breaking ? el("strong", {}, "Breaking. ") : null, `${text} `, link ? outside(link, "Issue") : null))));
        return effect === "read" ? el("details", {}, el("summary", {}, tag(kind, `${title}: ${found.length}`)), items) : el("div", {}, el("h3", {}, tag(kind, `${title}: ${found.length}`)), items);
      });
      box.replaceChildren(head, from === to ? el("p", {}, "That is the version you have.") : el("p", {}, `${plan.changes.all.toLocaleString("en")} changes were published between ${plan.from} and ${plan.to}. ${plan.changes.yours} are about something in this configuration.`), ...parts.filter((part) => part !== null),
        !parts.some(Boolean) && from !== to ? el("p", {}, tag("good", "Nothing found that concerns this configuration.")) : "");
    } catch (error) {
      box.replaceChildren(head, el("p", { className: "error" }, /** @type {Error} */ (error).message));
    }
  };
  draw(versions.at(-1)?.name ?? from);
  return box;
}

async function yourCollector() {
  const live = await api("/api/collector");
  if (live.connected) {
    if (live.covered && live.covered !== pinned && !picker.dataset.chosen) pin(live.covered);
    const list = el("div", {}, receiverList(live.receivers));
    // Only the list is drawn again, so an open upgrade report stays as it is. It stops when the page changes.
    const timer = setInterval(async () => {
      if (!list.isConnected) return clearInterval(timer);
      const next = await api("/api/collector").catch(() => null);
      if (next?.connected) list.replaceChildren(next.trouble ? el("p", { className: "error" }, next.trouble) : "", receiverList(next.receivers));
    }, 10_000);
    return [
      el("h1", {}, live.version ? `Your collector runs ${live.version}` : "Your collector"),
      live.trouble ? el("p", { className: "error" }, live.trouble) : el("p", { className: "muted" }, live.version && !live.covered ? "This catalog doesn't cover that version, so only the health is shown." : "Read from the collector itself, every ten seconds."),
      list,
      live.hasConfig && live.covered ? upgradeView(live.covered, undefined) : "",
    ];
  }
  const input = /** @type {HTMLTextAreaElement} */ (el("textarea", { value: pasted, spellcheck: false, "aria-label": "Collector configuration", placeholder: "receivers:\n  redis:\n    endpoint: localhost:6379" }));
  const result = el("div", { "aria-live": "polite" });
  const go = async () => {
    pasted = input.value;
    if (!pasted.trim()) return result.replaceChildren(el("p", { className: "error" }, "Paste a configuration first."));
    try {
      const checked = await api("/api/check", { config: pasted, version: pinned });
      result.replaceChildren(el("h2", {}, `On ${checked.version}`), receiverList(checked.receivers.map((/** @type {any} */ check) => ({ name: check.name, check }))), upgradeView(checked.version, pasted));
    } catch (error) {
      result.replaceChildren(el("p", { className: "error" }, /** @type {Error} */ (error).message));
    }
  };
  if (pasted) go();
  return [
    el("h1", {}, "What does your collector run?"),
    el("p", {}, "Paste its configuration. You see whether every integration in it works on your version, and what an upgrade does to it."),
    input,
    el("div", { className: "row" },
      el("button", { className: "main", onclick: go }, "Check it"),
      el("button", { onclick: async () => { input.value = await (await fetch("example.yaml")).text(); go(); } }, "Use an example"),
      el("span", { className: "muted small" }, "Only names are read, never values. Nothing is stored.")),
    result,
  ];
}

async function allIntegrations() {
  const all = await api(`/api/receivers?${query({ version: pinned })}`);
  const search = /** @type {HTMLInputElement} */ (el("input", { type: "search", placeholder: "Filter by name", "aria-label": "Filter by name" }));
  const signal = /** @type {HTMLSelectElement} */ (el("select", { "aria-label": "Kind of data" }, el("option", { value: "" }, "All data"), ...["metrics", "logs", "traces", "profiles"].map((name) => el("option", { value: name }, name))));
  const list = el("ul", { className: "list" });
  const count = el("p", { className: "muted", "aria-live": "polite" });
  const draw = () => {
    const wanted = search.value.toLowerCase().replace(/[^a-z0-9]/g, "");
    const shown = all.filter((/** @type {any} */ item) => (!signal.value || item.stability[signal.value]) && `${item.title}${item.type}${item.oldType ?? ""}`.toLowerCase().replace(/[^a-z0-9]/g, "").includes(wanted));
    count.textContent = `${shown.length} of ${all.length} integrations in ${pinned}`;
    list.replaceChildren(...shown.map((/** @type {any} */ item) => el("li", { className: "item" },
      el("div", { className: "name" }, inside(item.id, item.title)),
      el("div", {}, el("p", {}, code(item.type), " ", Object.entries(item.stability).map(([name, level]) => `${name} ${level}`).join(", "), item.ready ? "" : ". Not in the ready made collector")))));
  };
  search.addEventListener("input", draw);
  signal.addEventListener("change", draw);
  draw();
  return [el("h1", {}, "All integrations"), el("div", { className: "row" }, search, signal), count, list];
}

/** @param {string} id */
async function integration(id) {
  const { receiver, history, changes } = await api(`/api/receivers/${encodeURIComponent(id)}?${query({ version: pinned })}`);
  const past = history.length ? el("ul", { className: "list" }, ...history.map((/** @type {any} */ moment) => el("li", { className: "item" }, el("div", { className: "name" }, moment.version), el("div", {}, ...moment.events.map((/** @type {string} */ event) => el("p", {}, event)))))) : el("p", {}, "Its settings and default metrics are the same in every version of this catalog.");
  if (!receiver) return [el("h1", {}, id), el("p", {}, `It doesn't exist in ${pinned}.`), el("h2", {}, "What happened to it"), past];
  const { meta, metrics, html, source } = receiver;
  const on = Object.entries(metrics);
  const question = /** @type {HTMLInputElement} */ (el("input", { type: "search", placeholder: `Ask about ${meta.title}`, "aria-label": `Ask about ${meta.title}` }));
  const doc = el("div", { className: "doc" });
  doc.innerHTML = html; // Made by the server from Markdown, with any HTML in it switched off.
  return [
    el("h1", {}, meta.title),
    el("p", {}, code(meta.type), meta.oldType ? ` (was ${meta.oldType})` : "", " ", Object.entries(meta.stability).map(([name, level]) => `${name}: ${level}`).join(", "), ". ", outside(source, `Source at ${pinned}`)),
    el("form", { className: "row", onsubmit: (/** @type {Event} */ event) => { event.preventDefault(); location.hash = `#/ask?${query({ q: question.value, id: receiver.id })}`; } }, question, el("button", {}, "Ask")),
    el("h2", {}, "What changed"), past,
    changes.length ? el("p", { className: "small" }, `${changes.length} changelog entries after ${pinned} concern it or a package it is built on.`) : "",
    on.length ? el("details", {}, el("summary", {}, `Metrics: ${on.filter(([, metric]) => /** @type {any} */ (metric).on).length} on by default, ${on.filter(([, metric]) => !(/** @type {any} */ (metric).on)).length} off`),
      el("table", { className: "grid" }, ...on.map(([name, metric]) => el("tr", {}, el("td", {}, code(name)), el("td", {}, /** @type {any} */ (metric).on ? "on" : "off"), el("td", {}, /** @type {any} */ (metric).about))))) : "",
    el("h2", {}, `How to set it up on ${pinned}`), doc,
  ];
}

/** @param {any} passage */
function passageView(passage) {
  const text = el("div", { className: "doc" });
  text.innerHTML = passage.html;
  return el("article", { className: "passage" },
    el("header", {}, el("strong", {}, inside(passage.id, passage.title)), passage.heading ? `, ${passage.heading}` : ""), text,
    el("p", { className: "small muted" }, outside(passage.link, "Read it at the source"), passage.newer ? `. In ${passage.newer} this text is different.` : ""));
}

/** @param {URLSearchParams} params */
async function ask(params) {
  const q = params.get("q") ?? "";
  const id = params.get("id") ?? undefined;
  const input = /** @type {HTMLInputElement} */ (el("input", { type: "search", value: q, placeholder: "How do I connect to redis with a username?", "aria-label": "Your question" }));
  const form = el("form", { className: "row", onsubmit: (/** @type {Event} */ event) => { event.preventDefault(); location.hash = `#/ask?${query({ q: input.value })}`; } }, input, el("button", { className: "main" }, "Ask"));
  const head = [el("h1", {}, "Ask the documentation"), el("p", { className: "muted" }, `You get the words of the ${pinned} documentation with a link. No model writes anything, and when the documentation doesn't say, neither does this page.`), form];
  if (!q.trim()) return head;
  const answer = await api(`/api/ask?${query({ q, id, version: pinned })}`);
  if (answer.answered) return [...head, ...answer.passages.map(passageView)];
  return [...head,
    el("p", {}, el("strong", {}, `The ${answer.version} documentation doesn't answer this.`)),
    answer.nearest.length ? el("details", {}, el("summary", {}, `Show what comes nearest on the ${answer.about[0].title} page`), ...answer.nearest.map(passageView))
      : answer.about.length ? el("p", {}, "The question shares some words with ", ...answer.about.flatMap((/** @type {any} */ item, /** @type {number} */ index) => [index ? ", " : "", inside(item.id, item.title)]), ".") : "",
  ];
}

/** @param {string} version */
function pin(version) {
  pinned = version;
  picker.value = version;
}

/** @param {{ quiet?: boolean }} [options] */
async function draw({ quiet = false } = {}) {
  const mine = ++turn;
  const [path = "", search = ""] = location.hash.replace(/^#\/?/, "").split("?");
  for (const link of document.querySelectorAll("nav a")) {
    if (link.getAttribute("href") === `#/${path.startsWith("i/") ? "all" : path}`) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  /** @type {(Node | string)[]} */
  let content;
  try {
    content = path === "all" ? await allIntegrations() : path === "ask" ? await ask(new URLSearchParams(search)) : path.startsWith("i/") ? await integration(decodeURIComponent(path.slice(2))) : await yourCollector();
  } catch (error) {
    content = [el("p", { className: "error" }, /** @type {Error} */ (error).message)];
  }
  if (mine !== turn) return; // A newer page was asked for while this one was loading.
  page.replaceChildren(...content);
  if (!quiet) window.scrollTo(0, 0);
}

versions = await api("/api/versions");
picker.append(...versions.toReversed().map(({ name }) => el("option", { value: name }, name)));
pin(versions.at(-1)?.name ?? "");
picker.addEventListener("change", () => { picker.dataset.chosen = "yes"; pin(picker.value); draw({ quiet: true }); });
window.addEventListener("hashchange", () => draw());
draw();
