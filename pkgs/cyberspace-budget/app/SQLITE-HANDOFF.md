SQLite event persistence

SQLiteEventRepository uses Node's built-in node:sqlite DatabaseSync (Node 22+) and creates the events and operation_receipts tables. Appends run under BEGIN IMMEDIATE, verify the expected revision while holding the write lock, and commit events plus the immutable operation receipt together. Event batches are canonicalized for deterministic retry comparison; identical retries return the stored receipt. UPDATE and DELETE are blocked by triggers.

The two-connection revision test is sequential checking, not a truly overlapped/barrier-driven race: connection A commits revision 1, then connection B attempts the stale revision and receives a conflict. It verifies persistence and cross-connection visibility, but does not claim simultaneous contention coverage. Busy timeout is 3000 ms.

This repository persists generic JSON event objects; it validates JSON-safe data, required IDs, batch uniqueness, operation identity, and safe expected revisions. Domain-specific event semantics remain the caller's responsibility.
