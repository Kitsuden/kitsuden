// Inline types to avoid $types dependency
interface PaginatedResponse<T> {
  docs: T[];
  totalDocs: number;
  limit: number;
  totalPages: number;
  page: number;
  pagingCounter: number;
  hasPrevPage: boolean;
  hasNextPage: boolean;
  prevPage: number | null;
  nextPage: number | null;
}

interface Media {
  id: string;
  filename: string;
  url: string;
  alt?: string;
  mimeType: string;
  size: number;
  width?: number;
  height?: number;
  createdAt: string;
  updatedAt: string;
}

interface SiteSettings {
  id: string;
  siteName: string;
  siteDescription?: string;
  logo?: string;
  favicon?: string;
  primaryColor?: string;
  socialLinks?: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

interface AuthResponse {
  user: {
    id: string;
    email: string;
    displayName: string;
    role: string;
  };
  token: string;
}

// In production (Docker): VITE_API_URL is "" — relative URLs, proxied by nginx.
// In development: VITE_API_URL is "http://localhost:3001" (set in packages/admin/.env)
const API = import.meta.env.VITE_API_URL ?? "";

export interface ApiError extends Error {
  status?: number;
  body?: Record<string, unknown>;
}

class ApiClient {
  private token: string | null = null;

  setToken(token: string) {
    this.token = token;
    localStorage.setItem("kitsuden_token", token);
  }

  getToken(): string | null {
    if (!this.token) this.token = localStorage.getItem("kitsuden_token");
    return this.token;
  }

  clearToken() {
    this.token = null;
    localStorage.removeItem("kitsuden_token");
  }

  private async request<T>(path: string, options: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = {
      ...((options.headers as Record<string, string>) || {}),
    };

    if (!(options.body instanceof FormData)) {
      headers["Content-Type"] = "application/json";
    }

    const token = this.getToken();
    if (token) headers["Authorization"] = `Bearer ${token}`;

    // The `/api` prefix is added by this client, but HALF of the admin passes
    // routes that already carry it: the explorer builds `/api/blog`,
    // `/api/explorer/games`... and each kon's configuration also
    // includes it. The result was `/api/api/blog`, a 404 that in the interface showed
    // up as «Failed to Load» with no further clue.
    //
    // It is normalized here, at the single point all
    // requests pass through, instead of going over each caller: there are dozens, some with
    // the prefix and some without, and several read the route from data —the kons'
    // manifests— where a typecheck does not reach.
    const route = path.startsWith("/api/") || path === "/api" ? path : `/api${path}`;

    const res = await fetch(`${API}${route}`, { ...options, headers, credentials: "include" });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));

      /**
       * The code and the body travel with the error.
       *
       * Before, only `err.error` survived, so the caller could not
       * tell a 404 from a 409 or read the explanatory `message` that the API
       * does send. And there are responses where that difference is ALL the content:
       * a 409 for simultaneous editing carries the current version's mark and an
       * explanation that nothing was written — reducing it to a string
       * turns «someone else saved before you» into «error».
       *
       * `message` is left intact so as not to break the dozens of callers
       * that do `err.message`.
       */
      const failure = new Error(err.error || err.detail || `HTTP ${res.status}`) as ApiError;
      failure.status = res.status;
      failure.body = err;
      throw failure;
    }

    return res.json();
  }

  // ── Generic HTTP Methods ──
  async get<T>(path: string, options?: RequestInit): Promise<T> {
    return this.request<T>(path, { ...options, method: "GET" });
  }

  async post<T>(path: string, body?: any, options?: RequestInit): Promise<T> {
    // Don't stringify if body is FormData
    const requestBody = body instanceof FormData ? body : body ? JSON.stringify(body) : undefined;
    return this.request<T>(path, { ...options, method: "POST", body: requestBody });
  }

  async patch<T>(path: string, body?: any, options?: RequestInit): Promise<T> {
    return this.request<T>(path, {
      ...options,
      method: "PATCH",
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  async put<T>(path: string, body?: any, options?: RequestInit): Promise<T> {
    return this.request<T>(path, {
      ...options,
      method: "PUT",
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  async delete<T>(path: string, options?: RequestInit): Promise<T> {
    return this.request<T>(path, { ...options, method: "DELETE" });
  }

  // ── Auth ──
  login(email: string, password: string) {
    return this.request<AuthResponse>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
  }

  register(email: string, password: string, displayName: string) {
    return this.request<any>("/auth/register", {
      method: "POST",
      body: JSON.stringify({ email, password, displayName }),
    });
  }

  // ── Page Builder (Blocks) ──
  // The API responds { docs, totalDocs } (packages/core/blocks/blocks.routes.ts).
  getPages() {
    return this.request<{ docs: any[]; totalDocs: number }>("/page-builder/pages");
  }
  getPage(id: string) {
    return this.request<any>(`/page-builder/pages/${id}`);
  }
  createPage(data: Partial<any>) {
    return this.request<any>("/page-builder/pages", { method: "POST", body: JSON.stringify(data) });
  }
  updatePage(id: string, data: Partial<any>) {
    return this.request<any>(`/page-builder/pages/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  }
  deletePage(id: string) {
    return this.request<{ deleted: boolean }>(`/page-builder/pages/${id}`, { method: "DELETE" });
  }
  clonePage(id: string, data: Partial<any>) {
    return this.request<any>(`/page-builder/pages/${id}/clone`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  }
  getBlocks(pageId: string) {
    return this.request<{ blocks: any[] }>(`/page-builder/pages/${pageId}/blocks`);
  }
  createBlock(pageId: string, data: Partial<any>) {
    return this.request<any>(`/page-builder/pages/${pageId}/blocks`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  }
  // Blocks are edited and deleted by their id, without the page: PATCH/DELETE
  // /page-builder/blocks/:id. The route with the page in front does not exist (404).
  updateBlock(_pageId: string, blockId: string, data: Partial<any>) {
    return this.request<any>(`/page-builder/blocks/${blockId}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  }
  deleteBlock(_pageId: string, blockId: string) {
    return this.request<{ deleted: boolean }>(`/page-builder/blocks/${blockId}`, {
      method: "DELETE",
    });
  }
  renderPage(slug: string) {
    return this.request<any>(`/page-builder/render/${slug}`);
  }

  // ── Datasets ──
  getDatasets(params?: { limit?: number; page?: number; search?: string }) {
    const q = new URLSearchParams();
    if (params?.limit) q.set("limit", String(params.limit));
    if (params?.page) q.set("page", String(params.page));
    if (params?.search) q.set("search", params.search);
    return this.request<
      PaginatedResponse<{
        id: string;
        name: string;
        slug: string;
        description?: string;
        icon?: string;
        schema?: any;
        entryCount?: number;
        createdAt: string;
        updatedAt: string;
      }>
    >(`/data-sets?${q}`);
  }

  getDataset(id: string) {
    return this.request<{
      id: string;
      name: string;
      slug: string;
      description?: string;
      icon?: string;
      schema?: any;
      policyJson?: any;
      workflowJson?: any;
      createdAt: string;
      updatedAt: string;
    }>(`/data-sets/${id}`);
  }

  getDatasetEntries(
    datasetId: string,
    params?: {
      limit?: number;
      page?: number;
      search?: string;
      status?: string;
    }
  ) {
    const q = new URLSearchParams();
    if (params?.limit) q.set("limit", String(params.limit));
    if (params?.page) q.set("page", String(params.page));
    if (params?.search) q.set("search", params.search);
    if (params?.status) q.set("status", params.status);
    return this.request<
      PaginatedResponse<{
        id: string;
        datasetId: string;
        data: Record<string, any>;
        status?: string;
        publishedAt?: string;
        createdAt: string;
        updatedAt: string;
      }>
    >(`/data-sets/${datasetId}/entries?${q}`);
  }

  getDatasetEntry(datasetId: string, entryId: string) {
    return this.request<{
      id: string;
      datasetId: string;
      data: Record<string, any>;
      status?: string;
      publishedAt?: string;
      createdAt: string;
      updatedAt: string;
    }>(`/data-sets/${datasetId}/entries/${entryId}`);
  }

  // ── Media ──
  /**
   * ── TWO THINGS THAT WERE SILENTLY BROKEN ─────────────────────────────────
   *
   * 1. `page` was sent. The endpoint reads `offset` and nothing else
   *    (`Number(c.req.query("offset")) || 0`), so EVERY request returned
   *    the first page. It did not fail: it returned 200 with the same results
   *    over and over, which is the hardest way to notice.
   *
   * 2. `search` and `type` have always existed on the endpoint —it filters by
   *    file name and by image/video/document— and this client never
   *    sent them. The whole library with no way to filter it.
   *
   * `page` is still accepted and translated, so as not to break anyone who uses it.
   */
  getMedia(params?: {
    limit?: number;
    page?: number;
    offset?: number;
    search?: string;
    type?: "image" | "video" | "document";
  }) {
    const q = new URLSearchParams();
    const limit = params?.limit ?? 50;
    q.set("limit", String(limit));

    const offset = params?.offset ?? (params?.page ? (params.page - 1) * limit : 0);
    if (offset > 0) q.set("offset", String(offset));

    if (params?.search) q.set("search", params.search);
    if (params?.type) q.set("type", params.type);

    return this.request<PaginatedResponse<Media>>(`/media?${q}`);
  }

  /**
   * ── THIS FUNCTION HAS NEVER UPLOADED ANYTHING ────────────────────────────
   *
   * It sent the file in a field called `file`. The endpoint reads
   * `body.files` —plural— and with any other name it finds nothing:
   *
   *     if (!files) return c.json({ error: "No files provided" }, 400);
   *
   * That is: 400 on EVERY upload, always. The test that covered it
   * mocked `fetch` and only checked that «a FormData» was sent, without looking at
   * what was inside — it passed green on a function that did not work.
   *
   * The response is `{ success, files: [...] }` and does NOT carry the public URL,
   * so whoever uploads has to reload the list to use it.
   */
  uploadMedia(file: File | File[], alt?: string) {
    const form = new FormData();
    for (const f of Array.isArray(file) ? file : [file]) form.append("files", f);
    if (alt) form.append("alt", alt);

    return this.request<{
      success: boolean;
      files: Array<{
        id?: string;
        filename: string;
        mimeType?: string;
        size?: number;
        /** Public URL of what was just uploaded. Avoids rereading the library. */
        url?: string;
        width?: number;
        height?: number;
        success: boolean;
        error?: string;
      }>;
    }>("/media/upload", { method: "POST", body: form });
  }

  deleteMedia(id: string) {
    return this.request<{ deleted: boolean }>(`/media/${id}`, { method: "DELETE" });
  }

  // ── Settings ──
  getSettings() {
    return this.request<SiteSettings>("/settings");
  }
  updateSettings(data: Partial<SiteSettings>) {
    return this.request<SiteSettings>("/settings", { method: "PATCH", body: JSON.stringify(data) });
  }

  // ── Health ──
  health() {
    return this.request<{ status: string }>("/health");
  }
}

export const api = new ApiClient();
