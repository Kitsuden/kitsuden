/**
 * Rendering a kon-wiki page: Markdown with `[[Page]]` and `[[Page|label]]` links.
 *
 * Shared by the gaming and worlds templates (templates/_wiki in the CLI). A wiki is
 * open to editors, and kon-wiki stores what they write as it is: raw HTML is escaped,
 * and only http(s), mailto and site links survive. Slugs follow the same rule as
 * kon-wiki (`wikiPageSlug` in @kitsuden/shared), so a link reaches the page it names.
 */
import { Marked } from "marked";

import type { KitsudenClient } from "./kitsuden";
import { escapeHtml, safeHref } from "./text";

export interface WikiPageSummary {
  slug: string;
  title: string;
  currentRevision: number;
  updatedAt?: string;
}

export interface Wiki {
  id: string;
  slug: string;
  title: string;
  description?: string;
  game?: string | null;
}

export interface WikiPage {
  wiki: Wiki;
  data: { slug: string; title: string; updatedAt?: string };
  content: string;
  backlinks: string[];
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const isWikiSlug = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 120 && SLUG.test(v);

/** kon-wiki's slug rule: "Baldur's Gate" → `baldurs-gate`. */
export function wikiSlug(title: string): string {
  return title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .replace(/-+$/, "")
    .slice(0, 120);
}

const markdown = new Marked({
  gfm: true,
  async: false,
  renderer: {
    html({ text }) {
      return escapeHtml(text);
    },
    link({ href, title, tokens }) {
      const inner = this.parser.parseInline(tokens);
      const safe = safeHref(href);
      if (!safe) return inner;
      const t = title ? ` title="${escapeHtml(title)}"` : "";
      return `<a href="${escapeHtml(safe)}"${t}>${inner}</a>`;
    },
    image({ href, text }) {
      const safe = safeHref(href);
      return safe && /^https?:|^\//.test(safe)
        ? `<img src="${escapeHtml(safe)}" alt="${escapeHtml(text)}" loading="lazy">`
        : escapeHtml(text);
    },
  },
});

const LINK = /\[\[([^[\]|]+)(?:\|([^[\]]+))?\]\]/g;

/** The page's HTML; `hrefFor` gives the site path of another page of the same wiki. */
export function renderWiki(content: string, hrefFor: (slug: string) => string): string {
  const linked = content.replace(LINK, (whole, target: string, label?: string) => {
    const slug = wikiSlug(target.trim());
    if (!slug) return whole;
    const text = (label ?? target).trim().replace(/[[\]\\]/g, "\\$&");
    return `[${text}](${hrefFor(slug)})`;
  });
  return markdown.parse(linked) as string;
}

export async function listWikis(api: KitsudenClient, game?: string): Promise<Wiki[] | null> {
  const query = game ? `?game=${encodeURIComponent(game)}` : "";
  const data = await api.json<{ docs?: Wiki[] }>(`/api/wiki/wikis${query}`);
  return Array.isArray(data?.docs) ? data.docs : null;
}

export async function listPages(api: KitsudenClient, wiki: string): Promise<WikiPageSummary[]> {
  if (!isWikiSlug(wiki)) return [];
  const data = await api.json<{ docs?: WikiPageSummary[] }>(`/api/wiki/wikis/${wiki}/pages`);
  const docs = Array.isArray(data?.docs) ? data.docs : [];
  return [...docs].sort((a, b) => a.title.localeCompare(b.title));
}

export async function getPage(
  api: KitsudenClient,
  wiki: string,
  page: string
): Promise<WikiPage | null> {
  if (!isWikiSlug(wiki) || !isWikiSlug(page)) return null;
  const data = await api.json<WikiPage>(`/api/wiki/wikis/${wiki}/pages/${page}`);
  return data && typeof data.content === "string" ? data : null;
}
