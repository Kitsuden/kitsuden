/**
 * `/sitemap/<n>.xml`: one file of the sitemap index, when the blog has more than
 * 5,000 posts. File 1 also carries the pages; every file has up to 5,000 posts.
 * A number the index does not list answers 404.
 */
import type { APIRoute } from "astro";

import { site as settings } from "../../lib/site";
import {
  pageEntries,
  postEntries,
  postFiles,
  postsOfFile,
  urlsetXml,
  xmlResponse,
} from "../../lib/sitemap";

export const GET: APIRoute = async ({ locals, params, site, url }) => {
  const n = /^[1-9][0-9]?$/.test(params.n ?? "") ? Number(params.n) : 0;
  if (!n) return new Response(null, { status: 404 });

  const base = site ?? new URL(url.origin);
  const { kitsuden } = locals;
  const { files, first } = await postFiles(kitsuden, settings.locale);
  if (n > files) return new Response(null, { status: 404 });

  const posts = await postsOfFile(kitsuden, n, settings.locale, first);
  const head = n === 1 ? pageEntries(await kitsuden.pages.listAll(), posts, true) : [];
  return xmlResponse(urlsetXml([...head, ...postEntries(posts)], base));
};
