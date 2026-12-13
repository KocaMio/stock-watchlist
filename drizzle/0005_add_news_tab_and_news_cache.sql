CREATE TABLE news_cache (
  id INTEGER PRIMARY KEY,
  payload TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE news_read (
  url TEXT PRIMARY KEY,
  read_at INTEGER NOT NULL
);
--> statement-breakpoint
INSERT INTO tabs (name, kind, sort_order, created_at)
SELECT '新聞', 'news', COALESCE((SELECT MAX(sort_order) FROM tabs), -1) + 1, CAST(strftime('%s','now') AS INTEGER) * 1000
WHERE NOT EXISTS (SELECT 1 FROM tabs WHERE kind = 'news');
