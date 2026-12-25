-- Edition V3 index. Every statement keeps an existing table and its rows, so a database that the Worker
-- created itself before this file existed takes it unchanged.
CREATE TABLE IF NOT EXISTS v3_meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS v3_assets (serial INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, minted INTEGER NOT NULL DEFAULT 0,
     owner TEXT, in_escrow INTEGER NOT NULL DEFAULT 0, name TEXT, uri TEXT, collection TEXT, metadata TEXT, metadata_uri TEXT,
     metadata_error TEXT, updated_slot INTEGER, last_signature TEXT, metadata_retry_at INTEGER);
CREATE INDEX IF NOT EXISTS v3_assets_owner ON v3_assets (owner);
CREATE TABLE IF NOT EXISTS v3_events (signature TEXT PRIMARY KEY, slot INTEGER NOT NULL, block_time INTEGER, ok INTEGER NOT NULL,
     kind TEXT NOT NULL, assets TEXT NOT NULL DEFAULT '[]', indexed_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS v3_events_slot ON v3_events (slot DESC);
CREATE TABLE IF NOT EXISTS v3_transfers (signature TEXT NOT NULL, asset TEXT NOT NULL, serial INTEGER NOT NULL, from_owner TEXT,
     to_owner TEXT, kind TEXT NOT NULL, slot INTEGER NOT NULL, block_time INTEGER, PRIMARY KEY (signature, asset));
CREATE INDEX IF NOT EXISTS v3_transfers_asset ON v3_transfers (asset, slot DESC);
CREATE TABLE IF NOT EXISTS v3_queue (signature TEXT PRIMARY KEY, slot INTEGER NOT NULL, address TEXT NOT NULL, misses INTEGER NOT NULL DEFAULT 0);
