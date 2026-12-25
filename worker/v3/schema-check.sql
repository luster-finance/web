-- Fails when a table or a column the Worker uses is missing. Reads no row and writes nothing.
SELECT key, value FROM v3_meta WHERE 0;
SELECT serial, id, minted, owner, in_escrow, name, uri, collection, metadata, metadata_uri, metadata_error, updated_slot, last_signature, metadata_retry_at FROM v3_assets WHERE 0;
SELECT signature, slot, block_time, ok, kind, assets, indexed_at FROM v3_events WHERE 0;
SELECT signature, asset, serial, from_owner, to_owner, kind, slot, block_time FROM v3_transfers WHERE 0;
SELECT signature, slot, address, misses FROM v3_queue WHERE 0;
