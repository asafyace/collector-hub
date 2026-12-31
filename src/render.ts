import MarkdownIt from "markdown-it";

/** The pages come from the internet, so any HTML in them is shown as text and never run. */
const markdown = new MarkdownIt({ html: false, linkify: false });
markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index]!.content);

const LABELS: Record<string, string> = { NOTE: "Note", TIP: "Tip", IMPORTANT: "Important", WARNING: "Warning", CAUTION: "Caution" };

export function render(text: string, source: string): string {
  const env = {};
  const tokens = markdown.parse(text.replace(/<br\s*\/?>/gi, " ").replace(/\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/g, (_, kind: string) => `**${LABELS[kind]}.**`), env);
  for (const token of tokens.flatMap((token) => [token, ...(token.children ?? [])])) {
    if (token.type !== "link_open") continue;
    const target = String(token.attrGet("href") ?? "");
    // Links inside the repository lead to the same release, not to the newest state.
    if (!/^[a-z][a-z0-9+.-]*:/i.test(target)) token.attrSet("href", target.startsWith("#") ? source + target : new URL(target, source).href);
    token.attrSet("rel", "noopener noreferrer");
    token.attrSet("target", "_blank");
  }
  return markdown.renderer.render(tokens, markdown.options, env);
}
