-- Queues the transactions recorded without their contents again. Run it once the Worker reads their version.
-- An event is deleted only while its queue row exists, so an index run in between loses nothing.
INSERT OR IGNORE INTO v3_queue (signature, slot, address)
  SELECT signature, slot, 'requeue' FROM v3_events WHERE kind = 'unsupported-version';
DELETE FROM v3_events
  WHERE kind = 'unsupported-version' AND signature IN (SELECT signature FROM v3_queue);
