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
  {
    id: '005_catalog',
    sql: `
CREATE TABLE products (
  id          text        PRIMARY KEY,
  slug        text        NOT NULL CONSTRAINT products_slug_key UNIQUE,
  name        text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  kind        text        NOT NULL CHECK (kind IN ('BASE', 'EXPANSION')),
  name_search text        NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX products_search_idx ON products USING gin (to_tsvector('simple', name_search));
CREATE TABLE product_gtins (
  gtin       text NOT NULL CHECK (gtin ~ '^[0-9]{14}$'),
  product_id text NOT NULL REFERENCES products (id),
  PRIMARY KEY (gtin, product_id)
);
CREATE INDEX product_gtins_product_idx ON product_gtins (product_id);
`,
  },
  {
    id: '006_matching_review',
    sql: `
CREATE TABLE manual_mappings (
  store_id   text        NOT NULL,
  url        text        NOT NULL,
  product_id text        NOT NULL,
  decided_by text,
  decided_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, url)
);
CREATE TABLE review_items (
  store_id   text        NOT NULL,
  url        text        NOT NULL,
  title      text        NOT NULL,
  status     text        NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  result     jsonb       NOT NULL,
  product_id text,
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, url),
  CHECK ((status = 'PENDING') = (decided_at IS NULL))
);
CREATE INDEX review_items_pending_idx ON review_items (created_at) WHERE status = 'PENDING';
`,
  },
  {
    id: '007_review_applied',
    sql: `
ALTER TABLE review_items ADD COLUMN applied_at timestamptz;
CREATE INDEX review_items_unapplied_idx ON review_items (decided_at) WHERE status = 'APPROVED' AND applied_at IS NULL;
`,
  },
  {
    id: '008_affiliate',
    sql: `
ALTER TABLE offers ADD COLUMN public_id text GENERATED ALWAYS AS (substr(md5(listing_key), 1, 24)) STORED;
CREATE UNIQUE INDEX offers_public_id_idx ON offers (public_id);
CREATE TABLE affiliate_clicks (
  id         bigserial   PRIMARY KEY,
  store_id   text        NOT NULL,
  url        text        NOT NULL,
  product_id text,
  clicked_at timestamptz NOT NULL,
  ip_hash    text        NOT NULL,
  user_agent text
);
CREATE INDEX affiliate_clicks_at_idx ON affiliate_clicks (clicked_at);
`,
  },
  {
    id: '009_review_attempts',
    sql: `
ALTER TABLE review_items ADD COLUMN last_attempt_at timestamptz;
`,
  },
]
