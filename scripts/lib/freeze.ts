// A frozen clock and seeded randomness, so the prototype's sample data (which
// is relative to "today" and has some random IDs) comes out the same every run.

/** The seed's "now": a Monday morning, UTC. Playwright installs the same clock. */
export const FROZEN_NOW_ISO = "2026-11-30T10:00:00.000Z";
export const FROZEN_NOW = Date.parse(FROZEN_NOW_ISO);
export const FROZEN_TIME_ZONE = "UTC";

/** mulberry32: small, fast, deterministic. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Freezes Date (no-argument `new Date()` and `Date.now()`), Math.random and
 * crypto.getRandomValues for the rest of the process. Call before importing
 * the prototype. Needs TZ=UTC in the environment so local dates are UTC.
 */
export function freezeTimeAndRandomness(seed = 20261130): void {
  if (process.env.TZ !== FROZEN_TIME_ZONE) {
    throw new Error(`Run with TZ=${FROZEN_TIME_ZONE} (local dates in the seed depend on it)`);
  }
  const RealDate = Date;
  class FrozenDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(FROZEN_NOW);
      else super(...(args as [string | number | Date]));
    }
    static now() {
      return FROZEN_NOW;
    }
  }
  globalThis.Date = FrozenDate as DateConstructor;

  const random = mulberry32(seed);
  Math.random = random;
  const bytes = mulberry32(seed ^ 0x5eed);
  crypto.getRandomValues = (<T extends ArrayBufferView | null>(array: T): T => {
    if (array) {
      const view = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
      for (let i = 0; i < view.length; i++) view[i] = Math.floor(bytes() * 256);
    }
    return array;
  }) as typeof crypto.getRandomValues;
}
