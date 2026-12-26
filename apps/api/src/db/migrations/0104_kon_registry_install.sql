-- Migration 0104: installing a kon from the panel (docs/kons/one-click-install.md)
-- ============================================================================
--
-- An administrator installs a kon from a signed registry without a CLI or an image
-- rebuild. The database holds the truth and each replica's disk is only a cache:
--
-- `kon_packages`: the verified package of a kon version, content-addressed by its SHA-256
-- (the `.tgz`, its minisign signature, the publisher key that signed it, the content hash
-- of its files). Every replica unpacks the kon from here and verifies it again first.
--
-- `kon_install_plans`: what an administrator reviewed: exact versions, hashes,
-- permission diff and checks. It expires after a few minutes, so any replica can carry
-- out the install and an old review cannot be replayed later.
--
-- `kon_registry_state`: the highest signed index `serial` seen per registry, so a host
-- cannot roll the server back to an older index (the CLI keeps it in kitsuden.kons.lock).
--
-- `installed_kons` (0009) gets the source `registry` and the columns that make a row a
-- lockfile entry.
--
-- Under RLS the three new tables are for the system only (rls-system-only.sql): the API
-- reads and writes them without an RLS context, after its own admin checks.
-- Idempotent.

ALTER TYPE kon_source ADD VALUE IF NOT EXISTS 'registry';

ALTER TABLE installed_kons ADD COLUMN IF NOT EXISTS registry text;
ALTER TABLE installed_kons ADD COLUMN IF NOT EXISTS sha256 text;
ALTER TABLE installed_kons ADD COLUMN IF NOT EXISTS content_hash text;
ALTER TABLE installed_kons ADD COLUMN IF NOT EXISTS key_id text;
ALTER TABLE installed_kons ADD COLUMN IF NOT EXISTS requested_range text;

CREATE TABLE IF NOT EXISTS kon_packages (
  sha256 text PRIMARY KEY,
  kon_id text NOT NULL,
  version text NOT NULL,
  tgz bytea NOT NULL,
  signature text NOT NULL,
  key_id text NOT NULL,
  public_key text NOT NULL,
  content_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kon_packages_sha256_hex CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  -- The registry's own limit for a package (20 MiB compressed).
  CONSTRAINT kon_packages_size CHECK (octet_length(tgz) <= 20971520)
);
CREATE INDEX IF NOT EXISTS kon_packages_kon_idx ON kon_packages (kon_id, version);

CREATE TABLE IF NOT EXISTS kon_install_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  -- What was asked: { kon, range }.
  request jsonb NOT NULL,
  -- What the review screen shows and the install carries out (lib/kon-registry/plan.ts).
  plan jsonb NOT NULL,
  -- Set once an install used it: a plan installs once.
  used_at timestamptz
);
CREATE INDEX IF NOT EXISTS kon_install_plans_expires_idx ON kon_install_plans (expires_at);

CREATE TABLE IF NOT EXISTS kon_registry_state (
  registry text PRIMARY KEY,
  url text NOT NULL,
  key_id text,
  serial bigint NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  -- The revocation check of the installed registry kons (lib/kon-registry/catalog.ts).
  revoked jsonb NOT NULL DEFAULT '[]'::jsonb
);
