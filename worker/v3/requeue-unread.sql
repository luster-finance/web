-- Queues the transactions recorded without their contents again: those of a version the Worker could not read, and
-- those the RPC did not return. An event is deleted only while its queue row exists, so an index run in between
-- loses nothing.
INSERT OR IGNORE INTO v3_queue (signature, slot, address)
  SELECT signature, slot, 'requeue' FROM v3_events WHERE kind IN ('unsupported-version', 'unavailable');
DELETE FROM v3_events
  WHERE kind IN ('unsupported-version', 'unavailable') AND signature IN (SELECT signature FROM v3_queue);
