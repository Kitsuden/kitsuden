/**
 * The sitemap's posts, in files of 5,000
 * ============================================================================
 *
 * A sitemap file holds up to 50,000 URLs. Listing that many posts in one
 * response would take 500 API reads of 100 (the API's page cap), and the API
 * allows 300 reads a minute per route and client: past about 30,000 posts the
 * sitemap would fail. So posts go in files of 5,000 (50 reads each), up to
 * 50,000 posts:
 *
 *   · up to 5,000 posts, `/sitemap.xml` is one file with every page and post;
 *   · past that, `/sitemap.xml` is a sitemap index of `/sitemap/1.xml` (the
 *     pages and the newest 5,000 posts), `/sitemap/2.xml`… `/sitemap/10.xml`.
 */
import type { PageSummary, Post, PostList } from "./kitsuden";

/** The API returns at most 100 posts per page. */
export const POSTS_PER_REQUEST = 100;
export const POSTS_PER_FILE = 5_000;
export const MAX_POSTS = 50_000;
const REQUESTS_PER_FILE = POSTS_PER_FILE / POSTS_PER_REQUEST;
export const MAX_FILES = MAX_POSTS / POSTS_PER_FILE;

/** What the sitemap reads from the API client (`locals.kitsuden`). */
export interface SitemapSource {
  pages: { listAll(): Promise<PageSummary[]> };
  posts: {
    list(opts: { page?: number; limit?: number; locale?: string }): Promise<PostList | null>;
  };
}

export interface SitemapEntry {
  loc: string;
  lastmod?: string | null;
}

export const isoDate = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

const escapeXml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * How many post files the blog needs (at least 1), from the first page's
 * `totalPages`; 0 when the API has no blog. The first page comes back too, so
 * file 1 does not read it twice.
 */
export async function postFiles(
  source: SitemapSource,
  locale?: string
): Promise<{ files: number; first: PostList | null }> {
  const first = await source.posts.list({ page: 1, limit: POSTS_PER_REQUEST, locale });
  if (!first) return { files: 0, first: null };
  const pages = Math.max(1, first.totalPages || 1);
  return { files: Math.min(MAX_FILES, Math.ceil(pages / REQUESTS_PER_FILE)), first };
}

/** The posts of file `n` (1-based): API pages (n-1)·50+1 to n·50, and no further. */
export async function postsOfFile(
  source: SitemapSource,
  n: number,
  locale?: string,
  firstPage?: PostList | null
): Promise<Post[]> {
  const from = (n - 1) * REQUESTS_PER_FILE + 1;
  const to = n * REQUESTS_PER_FILE;
  const posts: Post[] = [];
  for (let page = from; page <= to; page++) {
    const list =
      page === 1 && firstPage
        ? firstPage
        : await source.posts.list({ page, limit: POSTS_PER_REQUEST, locale });
    if (!list) break;
    posts.push(...list.docs);
    if (!list.hasNextPage) break;
  }
  return posts;
}

/** The home page, the other pages and `/blog`: what file 1 (or the single file) starts with. */
export function pageEntries(pages: PageSummary[], posts: Post[], hasBlog: boolean): SitemapEntry[] {
  return [
    { loc: "/", lastmod: isoDate(pages.find((p) => p.isHomepage || p.slug === "home")?.updatedAt) },
    ...pages
      .filter((p) => !p.isHomepage && p.slug !== "home")
      .map((p) => ({ loc: `/${p.slug}`, lastmod: isoDate(p.updatedAt) })),
    ...(hasBlog ? [{ loc: "/blog", lastmod: isoDate(posts[0]?.publishedAt) }] : []),
  ];
}

export const postEntries = (posts: Post[]): SitemapEntry[] =>
  posts.map((p) => ({ loc: `/blog/${p.slug}`, lastmod: isoDate(p.updatedAt ?? p.publishedAt) }));

export function urlsetXml(entries: SitemapEntry[], base: URL): string {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    entries
      .map(
        (e) =>
          `  <url><loc>${escapeXml(new URL(e.loc, base).href)}</loc>${e.lastmod ? `<lastmod>${e.lastmod}</lastmod>` : ""}</url>`
      )
      .join("\n") +
    `\n</urlset>\n`
  );
}

export function sitemapIndexXml(files: number, base: URL): string {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    Array.from(
      { length: files },
      (_, i) =>
        `  <sitemap><loc>${escapeXml(new URL(`/sitemap/${i + 1}.xml`, base).href)}</loc></sitemap>`
    ).join("\n") +
    `\n</sitemapindex>\n`
  );
}

export const xmlResponse = (body: string) =>
  new Response(body, {
    headers: {
      "content-type": "application/xml; charset=utf-8",
      "cache-control": "public, max-age=600",
    },
  });
