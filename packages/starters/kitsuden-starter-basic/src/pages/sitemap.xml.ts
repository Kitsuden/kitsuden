/**
 * sitemap.xml, built on request from the API
 * ============================================================================
 *
 * `@astrojs/sitemap` is not used: with `output: "server"` it only sees the
 * static routes, so it would list `/` and `/blog` and none of the content.
 * Here the URLs come from the published pages and posts, with their real
 * `lastmod`, against `SITE_URL` (Astro's `site`).
 *
 * Up to 5,000 posts this is one file. Past that it is a sitemap index of
 * `/sitemap/<n>.xml`, 5,000 posts each, up to 50,000 (see `lib/sitemap.ts`).
 */
import type { APIRoute } from "astro";

import { site as settings } from "../lib/site";
import {
  pageEntries,
  postEntries,
  postFiles,
  postsOfFile,
  sitemapIndexXml,
  urlsetXml,
  xmlResponse,
} from "../lib/sitemap";

export const GET: APIRoute = async ({ locals, site, url }) => {
  const base = site ?? new URL(url.origin);
  const { kitsuden } = locals;

  const { files, first } = await postFiles(kitsuden, settings.locale);
  if (files > 1) return xmlResponse(sitemapIndexXml(files, base));

  const pages = await kitsuden.pages.listAll();
  const posts = first ? await postsOfFile(kitsuden, 1, settings.locale, first) : [];
  return xmlResponse(
    urlsetXml([...pageEntries(pages, posts, files > 0), ...postEntries(posts)], base)
  );
};
