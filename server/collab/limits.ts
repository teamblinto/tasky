// Collaboration limits (architecture.md §7.8, security.md §6.3, O10), in
// their own module so mutations (note.create) can read them without
// loading the collaboration server.
export const LIMITS = {
  /** WebSocket frame (crossws/ws maxPayload). */
  maxPayload: 1024 * 1024,
  /** Encoded document state (O10). */
  maxDoc: 2 * 1024 * 1024,
  /** Awareness update per message. */
  maxAwareness: 2 * 1024,
  /** Token bucket per document connection. */
  burst: 60,
  perSecond: 20,
  socketsPerUser: 10,
  /** New sockets per user: a burst, then this many a second (a reconnect loop, many tabs reloading). */
  connectBurst: 30,
  connectsPerSecond: 1,
  docsPerUser: 20,
  recheckMs: 5 * 60_000,
};
