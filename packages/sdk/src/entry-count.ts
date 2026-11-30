/**
 * Where an entry query's `count: 'capped'` stops counting: a `total` above this means "more than
 * this many", whatever the real number is.
 */
export const ENTRY_COUNT_CAP = 10_000
