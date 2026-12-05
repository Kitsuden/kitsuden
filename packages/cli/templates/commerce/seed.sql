-- Sample content for the commerce template: three products, each with one
-- variant (kon-ecommerce keeps price and stock on the variant). Prices are in
-- cents. Delete them from the panel when your own products are in.
--
-- Applied by `node scripts/kitsuden.mjs setup` with the migration role, after the
-- kons' migrations. Safe to run again: existing rows are left as they are.

INSERT INTO shop_products (id, slug, name, description, kind, active)
VALUES
  ('sample-notebook', 'field-notes-notebook', 'Field Notes Notebook',
   'A pocket notebook with 48 dot-grid pages, stitched by hand.', 'physical', true),
  ('sample-icons', 'pixel-icon-pack', 'Pixel Icon Pack',
   'Two hundred 16 px icons as SVG and PNG. A download link arrives after payment.', 'digital', true),
  ('sample-mug', 'enamel-camp-mug', 'Enamel Camp Mug',
   'A 350 ml enamel mug, made to order in about a week.', 'physical', true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO shop_variants (id, product_id, name, sku, price_cents, currency, stock, active)
VALUES
  ('sample-notebook-std', 'sample-notebook', 'Standard', 'NOTE-48', 1200, 'USD', 25, true),
  ('sample-icons-std', 'sample-icons', 'Personal licence', 'ICON-200', 1900, 'USD', NULL, true),
  ('sample-mug-std', 'sample-mug', 'White', 'MUG-350', 2400, 'USD', 6, true)
ON CONFLICT (id) DO NOTHING;
