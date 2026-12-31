-- Requeue unread transactions while keeping their event rows until the index reads them.
-- Running this again leaves an existing retry and its attempt count in place.
INSERT INTO v3_queue (signature, slot, address)
  SELECT signature, slot, 'requeue' FROM v3_events WHERE kind IN ('unsupported-version', 'unavailable')
  ON CONFLICT(signature) DO UPDATE SET address = excluded.address, misses = 0
  WHERE v3_queue.address != excluded.address;
