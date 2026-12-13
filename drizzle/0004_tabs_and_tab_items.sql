CREATE TABLE tabs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'watch',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE tab_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tab_id INTEGER NOT NULL REFERENCES tabs(id),
  symbol TEXT NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  shares INTEGER,
  cost_price REAL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  added_at INTEGER NOT NULL,
  UNIQUE(tab_id, symbol)
);
--> statement-breakpoint
INSERT INTO tabs (name, kind, sort_order, created_at) VALUES ('庫存清單', 'holdings', 0, CAST(strftime('%s','now') AS INTEGER) * 1000);
--> statement-breakpoint
INSERT INTO tabs (name, kind, sort_order, created_at) VALUES ('自選清單', 'watch', 1, CAST(strftime('%s','now') AS INTEGER) * 1000);
--> statement-breakpoint
INSERT INTO tabs (name, kind, sort_order, created_at) VALUES ('台股指數', 'watch', 2, CAST(strftime('%s','now') AS INTEGER) * 1000);
--> statement-breakpoint
INSERT INTO tabs (name, kind, sort_order, created_at) VALUES ('美股指數', 'watch', 3, CAST(strftime('%s','now') AS INTEGER) * 1000);
--> statement-breakpoint
INSERT INTO tab_items (tab_id, symbol, code, name, shares, cost_price, sort_order, added_at)
SELECT
  (SELECT id FROM tabs WHERE kind = 'holdings'),
  COALESCE((SELECT json_extract(q.payload, '$.symbol') FROM quote_snapshots q WHERE q.code = s.code), s.code || '.TW'),
  s.code, s.name, s.shares, s.cost_price, s.id, s.added_at
FROM stocks s;
--> statement-breakpoint
INSERT INTO tab_items (tab_id, symbol, code, name, shares, cost_price, sort_order, added_at) VALUES
  ((SELECT id FROM tabs WHERE name = '台股指數'), '^TWII', '^TWII', '加權指數', NULL, NULL, 0, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ((SELECT id FROM tabs WHERE name = '台股指數'), '^TWOII', '^TWOII', '櫃買指數', NULL, NULL, 1, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ((SELECT id FROM tabs WHERE name = '台股指數'), '^TFNI', '^TFNI', '金融類指數', NULL, NULL, 2, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ((SELECT id FROM tabs WHERE name = '美股指數'), '^DJI', '^DJI', '道瓊工業', NULL, NULL, 0, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ((SELECT id FROM tabs WHERE name = '美股指數'), '^IXIC', '^IXIC', '那斯達克', NULL, NULL, 1, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ((SELECT id FROM tabs WHERE name = '美股指數'), '^GSPC', '^GSPC', 'S&P 500', NULL, NULL, 2, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ((SELECT id FROM tabs WHERE name = '美股指數'), '^SOX', '^SOX', '費城半導體', NULL, NULL, 3, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ((SELECT id FROM tabs WHERE name = '美股指數'), '^VIX', '^VIX', 'VIX 恐慌指數', NULL, NULL, 4, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ((SELECT id FROM tabs WHERE name = '美股指數'), '^RUT', '^RUT', '羅素 2000', NULL, NULL, 5, CAST(strftime('%s','now') AS INTEGER) * 1000);
--> statement-breakpoint
CREATE TABLE quote_snapshots_new (
  symbol TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);
--> statement-breakpoint
INSERT OR REPLACE INTO quote_snapshots_new (symbol, payload, fetched_at)
SELECT json_extract(payload, '$.symbol'), payload, fetched_at FROM quote_snapshots
WHERE json_extract(payload, '$.symbol') IS NOT NULL;
--> statement-breakpoint
DROP TABLE quote_snapshots;
--> statement-breakpoint
ALTER TABLE quote_snapshots_new RENAME TO quote_snapshots;
--> statement-breakpoint
DROP TABLE stocks;
