/**
 * The store's public catalogue, from kon-ecommerce (`/api/shop`).
 *
 * Only the two public reads: the active products, and one product by slug. Prices
 * come in cents, on the variant; a product always has at least one variant.
 */
import type { KitsudenClient } from "./kitsuden";

export interface Variant {
  id: string;
  name: string;
  sku?: string | null;
  priceCents: number;
  currency: string;
  /** `null` is unlimited stock (a download), not "none left". */
  stock: number | null;
}

export interface Product {
  id: string;
  slug: string;
  name: string;
  description?: string | null;
  kind: "digital" | "physical";
  variants: Variant[];
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** `null` when kon-ecommerce is not on in the API. */
export async function listProducts(api: KitsudenClient): Promise<Product[] | null> {
  const data = await api.json<{ products?: Product[] }>("/api/shop/products?limit=100");
  return Array.isArray(data?.products) ? data.products : null;
}

export async function getProduct(api: KitsudenClient, slug: string): Promise<Product | null> {
  if (!SLUG.test(slug) || slug.length > 200) return null;
  const data = await api.json<{ product?: Product }>(`/api/shop/products/${slug}`);
  return data?.product ?? null;
}

/** "From $12.00" for several prices, "$12.00" for one. */
export function priceLabel(product: Product, locale: string): string {
  const prices = product.variants.filter((v) => Number.isInteger(v.priceCents));
  if (prices.length === 0) return "";
  const lowest = prices.reduce((a, b) => (b.priceCents < a.priceCents ? b : a));
  const text = formatPrice(lowest.priceCents, lowest.currency, locale);
  return new Set(prices.map((v) => v.priceCents)).size > 1 ? `From ${text}` : text;
}

export function formatPrice(cents: number, currency: string, locale: string): string {
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}
