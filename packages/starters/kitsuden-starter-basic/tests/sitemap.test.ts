/**
 * The sitemap's posts in files of 5,000, up to 50,000 (src/lib/sitemap.ts)
 */
import { describe, expect, it } from "vitest";

import type { PostList } from "../src/lib/kitsuden";
import {
  MAX_FILES,
  MAX_POSTS,
  pageEntries,
  postFiles,
  postsOfFile,
  sitemapIndexXml,
  urlsetXml,
  type SitemapSource,
} from "../src/lib/sitemap";

/** An API with `totalPosts` posts, 100 per page; records which pages were read. */
function api(totalPosts: number | null) {
  const read: number[] = [];
  const source: SitemapSource = {
    pages: { listAll: async () => [{ id: "h", title: "Home", slug: "home", isHomepage: true }] },
    posts: {
      list: async ({ page = 1, limit = 100 }): Promise<PostList | null> => {
        read.push(page);
        if (totalPosts === null) return null;
        const totalPages = Math.max(1, Math.ceil(totalPosts / limit));
        const start = (page - 1) * limit;
        const count = Math.max(0, Math.min(limit, totalPosts - start));
        return {
          docs: Array.from({ length: count }, (_, i) => ({
            id: `p${start + i}`,
            title: "",
            slug: `post-${start + i}`,
          })),
          totalDocs: totalPosts,
          totalPages,
          page,
          hasNextPage: page < totalPages,
          hasPrevPage: page > 1,
        };
      },
    },
  };
  return { source, read };
}

const BASE = new URL("https://example.com");

describe("sitemap files", () => {
  it("up to 5,000 posts there is one file", async () => {
    const { source } = api(4_999);
    expect((await postFiles(source)).files).toBe(1);
  });

  it("one file per 5,000 posts, capped at 10 (50,000 posts)", async () => {
    expect((await postFiles(api(5_001).source)).files).toBe(2);
    expect((await postFiles(api(12_000).source)).files).toBe(3);
    expect((await postFiles(api(80_000).source)).files).toBe(MAX_FILES);
    expect(MAX_FILES * 5_000).toBe(MAX_POSTS);
    expect(MAX_POSTS).toBe(50_000);
  });

  it("no blog, no post files", async () => {
    expect(await postFiles(api(null).source)).toEqual({ files: 0, first: null });
  });

  it("a file reads only its own 50 API pages", async () => {
    const { source, read } = api(12_000);
    const posts = await postsOfFile(source, 2);
    expect(read[0]).toBe(51);
    expect(Math.max(...read)).toBe(100);
    expect(posts).toHaveLength(5_000);
    expect(posts[0]?.slug).toBe("post-5000");
  });

  it("the last file stops at the last page, and file 1 reuses the first page it was given", async () => {
    const { source, read } = api(12_000);
    expect(await postsOfFile(source, 3)).toHaveLength(2_000);
    expect(Math.max(...read)).toBe(120);

    const second = api(300);
    const { first } = await postFiles(second.source);
    second.read.length = 0;
    expect(await postsOfFile(second.source, 1, undefined, first)).toHaveLength(300);
    expect(second.read).toEqual([2, 3]);
  });

  it("writes the index and the files against the site's address", async () => {
    expect(sitemapIndexXml(2, BASE)).toContain("<sitemapindex");
    expect(sitemapIndexXml(2, BASE)).toContain("<loc>https://example.com/sitemap/2.xml</loc>");
    const xml = urlsetXml(pageEntries(await api(0).source.pages.listAll(), [], true), BASE);
    expect(xml).toContain("<loc>https://example.com/</loc>");
    expect(xml).toContain("<loc>https://example.com/blog</loc>");
  });
});
