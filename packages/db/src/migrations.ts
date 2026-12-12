export interface Migration {
  id: string
  sql: string
}

/** Migrações em ordem. Nunca edite uma já aplicada: crie outra. */
export const MIGRATIONS: Migration[] = [
  {
    id: '001_pricing',
    sql: `
CREATE TABLE offers (
  listing_key            text PRIMARY KEY,
  store_id               text        NOT NULL,
  url                    text        NOT NULL,
  version                integer     NOT NULL CHECK (version >= 1),
  product_id             text,
  price_from_cents       integer     NOT NULL CHECK (price_from_cents > 0),
  price_to_cents         integer     NOT NULL CHECK (price_to_cents > 0 AND price_to_cents <= price_from_cents),
  pix_price_cents        integer     CHECK (pix_price_cents IS NULL OR (pix_price_cents > 0 AND pix_price_cents <= price_to_cents)),
  available              boolean     NOT NULL,
  observed_at            timestamptz NOT NULL,
  last_event_at          timestamptz NOT NULL,
  lowest_effective_cents integer     CHECK (lowest_effective_cents IS NULL OR lowest_effective_cents > 0),
  consecutive_failures   integer     NOT NULL CHECK (consecutive_failures >= 0),
  incarnation            bigint      NOT NULL CHECK (incarnation >= 0),
  last_notified_cents    integer     CHECK (last_notified_cents IS NULL OR last_notified_cents > 0),
  updated_at             timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX offers_product_idx ON offers (product_id, available, price_to_cents) WHERE product_id IS NOT NULL;

CREATE TABLE price_points (
  listing_key      text        NOT NULL REFERENCES offers (listing_key),
  at               timestamptz NOT NULL,
  available        boolean     NOT NULL,
  price_from_cents integer     NOT NULL,
  price_to_cents   integer     NOT NULL,
  pix_price_cents  integer,
  PRIMARY KEY (listing_key, at, available)
);

CREATE TABLE outbox (
  seq          bigserial PRIMARY KEY,
  event_id     text        NOT NULL UNIQUE,
  listing_key  text        NOT NULL,
  type         text        NOT NULL,
  payload      jsonb       NOT NULL,
  occurred_at  timestamptz NOT NULL,
  published_at timestamptz,
  dead_at      timestamptz
);
CREATE INDEX outbox_unpublished_idx ON outbox (seq) WHERE published_at IS NULL AND dead_at IS NULL;
`,
  },
  {
    id: '002_crawl_targets',
    sql: `
CREATE TABLE crawl_targets (
  store_id           text        NOT NULL,
  url                text        NOT NULL,
  tier               text        NOT NULL CHECK (tier IN ('HOT', 'WARM', 'COLD')),
  next_run_at        timestamptz NOT NULL,
  last_modified      timestamptz,
  consecutive_errors integer     NOT NULL DEFAULT 0 CHECK (consecutive_errors >= 0),
  claimed_until      timestamptz,
  PRIMARY KEY (store_id, url)
);
CREATE INDEX crawl_targets_due_idx ON crawl_targets (next_run_at);
`,
  },
  {
    id: '003_outbox_delivery',
    sql: `
ALTER TABLE outbox ADD COLUMN claimed_until timestamptz;
ALTER TABLE outbox ADD COLUMN claim_token text;
ALTER TABLE outbox ADD COLUMN attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0);
CREATE INDEX outbox_listing_idx ON outbox (listing_key, seq) WHERE published_at IS NULL AND dead_at IS NULL;
`,
  },
  {
    id: '004_crawl_targets_lifecycle',
    sql: `
ALTER TABLE crawl_targets ADD COLUMN claim_token text;
ALTER TABLE crawl_targets ADD COLUMN status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'GONE', 'PAUSED'));
ALTER TABLE crawl_targets ADD COLUMN consecutive_not_found integer NOT NULL DEFAULT 0 CHECK (consecutive_not_found >= 0);
DROP INDEX crawl_targets_due_idx;
CREATE INDEX crawl_targets_due_idx ON crawl_targets (next_run_at) WHERE status = 'ACTIVE';
`,
  },
]
