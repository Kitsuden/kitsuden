# Backend in 15 Minutes — Kitsuden Demo

> **Prerequisite:** Node.js 22.12+, Bun 1.3+, pnpm 9, Docker Desktop and a clone of
> Kitsuden (`git clone https://github.com/Kitsuden/kitsuden.git`).  
> **Goal:** Go from zero to a working backend with auth, database, admin panel, a
> website that shows your content, and a typed client.
>
> **Note:** the `kitsuden` CLI is on npm as `@kitsuden/cli` (and `kitsuden`), in beta:
> `npx @kitsuden/cli@beta …`. From the Kitsuden repository you can also build it
> (`pnpm --filter @kitsuden/cli build`) and run `pnpm kitsuden`;
> this page calls it `kitsuden`. `kitsuden new`, `kitsuden make` and
> `kitsuden init --template` are tested (`packages/cli/README.md`); the other
> commands used here are experimental. For a tested installation, follow `docs/install/`.

---

## Minute 0–2: Initialize

```bash
kitsuden init my-store --template commerce --kitsuden ../kitsuden
```

`--kitsuden` names your Kitsuden clone. You can leave it out when you run the
command inside the clone or one of its folders. The template comes from the
[kons repository](https://github.com/Kitsuden/kitsuden-kons/tree/main/templates): a
`kitsuden-kons` folder next to the clone, or the official one.

**What happens:**

- Creates `my-store/` with a Docker Compose file for the infrastructure (Postgres; Valkey behind `--profile replicas`), a `.env` with generated secrets, `grimoire.json`, a README and `scripts/kitsuden.mjs` (setup, api, site, doctor)
- Template `commerce`: the `grimoire-commerce` grimoire (`kon-ecommerce` + `kon-payments`), three sample products in `seed.sql`, and a website in `site/` with a `/store` page
- The other templates: `gaming` (games and a wiki per game, at `/games`), `tournaments` (a bracket, at `/tournaments`), `worlds` (a world wiki with a map, at `/world`). `default` is the infrastructure with no grimoire

```bash
cd my-store
```

---

## Minute 2–5: Start Services

```bash
docker compose up -d                 # Postgres, on 127.0.0.1 only
node scripts/kitsuden.mjs setup      # the kons, the migrations, the sample content
node scripts/kitsuden.mjs api        # the API on http://localhost:3000
```

`setup` takes the kons from a `kitsuden-kons` folder next to your clone, or
clones the official repository into `.kitsuden/kons`. The API runs from your
Kitsuden clone with **this folder's** `.env`: nothing is written into the clone.
The admin panel runs from the clone with `pnpm dev:admin`.

In another terminal:

```bash
node scripts/kitsuden.mjs site       # the website: http://localhost:4321/store
```

**Verify:**

```bash
curl http://localhost:3000/api/health
curl http://localhost:3000/api/shop/products     # the three sample products
node scripts/kitsuden.mjs doctor                 # what is missing, one line each
```

---

## Minute 5–7: Enable Auth (Optional but Recommended)

**Email/password** is already enabled by default. Add Google OAuth:

```bash
kitsuden auth add google \
  --client-id YOUR_GOOGLE_CLIENT_ID \
  --client-secret YOUR_GOOGLE_CLIENT_SECRET
```

Restart the API so it picks the provider up.

---

## Minute 7–10: Create Data (Two Ways)

### Way A — Via Admin UI

1. Open the admin panel (`pnpm dev:admin` in the clone; http://localhost:5173 by default)
2. Complete the first-run setup to create the initial admin (see `docs/install/first-run.md`)
3. Open the **Shop** kon's **Products** view and add a product
4. In its **Variants** view, give it a price: the store shows each product with its active variants

### Way B — Via API / MCP

With an agent key that has the `ecommerce` scope, create the product, then its
price (a variant):

```bash
curl -X POST http://localhost:3000/api/shop/admin/products \
  -H "Authorization: Bearer $KITSUDEN_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "slug": "hello-kitsuden",
    "name": "Hello Kitsuden",
    "description": "My first product",
    "kind": "digital"
  }'
# 201 { "product": { "id": "…", … } }

curl -X POST http://localhost:3000/api/shop/admin/products/<product id>/variants \
  -H "Authorization: Bearer $KITSUDEN_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{ "name": "Standard", "priceCents": 900, "currency": "USD" }'
```

Reload http://localhost:4321/store: the new product is there. The same
operations are MCP tools (`ecommerce__create-product`, `ecommerce__create-variant`),
described in `GET /api/llms.txt`.

---

## Minute 10–13: Generate a Typed Client

```bash
kitsuden generate-sdk --output ./site/src/lib/kitsuden-sdk --base-url http://localhost:3000/api
```

The client is built from the API's OpenAPI (`/api/docs/openapi.json`), which
includes the operations of every kon that is on, so the store is in it.

For datasets and core tables there is also a per-collection generator of types,
hooks and components (`POST /api/generate-code`, or the MCP tool
`kitsuden_generate_frontend_hook`; `framework` is `react`, `vue` or `svelte`).
It does not cover kon tables such as `shop_products`.

---

## Minute 13–15: Wire It Up

The website in `site/` (Astro) is already wired: `site/src/lib/store.ts` reads
`/api/shop/products`, and `site/src/pages/store/` shows the list and one page
per product. Change those pages to make the store yours.

From any other frontend, the catalogue is a public read:

```tsx
import { useEffect, useState } from "react";

export default function StorePage() {
  const [products, setProducts] = useState<{ slug: string; name: string }[]>([]);

  useEffect(() => {
    fetch("http://localhost:3000/api/shop/products")
      .then((r) => r.json())
      .then((data) => setProducts(data.products));
  }, []);

  return (
    <ul>
      {products.map((p) => (
        <li key={p.slug}>{p.name}</li>
      ))}
    </ul>
  );
}
```

Add your frontend's origin to `ALLOWED_ORIGINS` in `.env` so the browser may call the API.

**Done.** You now have:

- Auth (email + optional OAuth)
- Database (PostgreSQL with RLS)
- Admin panel
- REST API (http://localhost:3000/api)
- A store with sample content and a website that shows it (http://localhost:4321/store)
- A typed client
- MCP server for AI agents (`http://localhost:3000/api/mcp`)

---

## Next Steps

```bash
# Deploy to Railway
kitsuden deploy --provider railway

# Or add more features
kitsuden kon add booking    # appointment scheduling
kitsuden kon add crm        # contacts & pipelines

# Or let Cursor/Claude do it via MCP
kitsuden mcp --ide cursor
```

---

## Troubleshooting

| Problem                           | Solution                                                                    |
| --------------------------------- | --------------------------------------------------------------------------- |
| Port 3000 already in use          | Edit `.env` → change `API_PORT=3002`, and `KITSUDEN_API_URL` in `site/.env` |
| Database connection failed        | Wait 10s for Postgres to start, then restart the API                        |
| `/store` says the store is not on | The API is not running, or `site/.env` points at another one                |
| `/api/health` answers 503         | Run `node scripts/kitsuden.mjs doctor`; keep the role `kitsuden_app`        |
| Auth redirect fails               | Check `BETTER_AUTH_URL` matches your localhost port                         |
| Typed client out of date          | Generate it again after turning kons on or off                              |
