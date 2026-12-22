export const delivery = (overrides = {}) => ({
  service: 'ledger',
  target: 'r1',
  version: 1,
  sentMs: 0,
  ...overrides,
})
export const planOf = (deliveries, write = 'check', webhook = 'arrival', seed = 55) => ({
  format: 'counter/deliveries/1',
  kind: 'synthetic',
  seed,
  policy: { write, webhook },
  deliveries,
})
export const race = (fixed = false) =>
  planOf(
    [
      delivery({ target: 'r2' }),
      delivery({ barrier: 'b1', sentMs: 5 }),
      delivery({ barrier: 'b1', sentMs: 5, delayMs: 10 }),
      delivery({ target: 'r3', sentMs: 35 }),
    ],
    fixed ? 'atomic' : 'check',
  )
export const late = (fixed = false) =>
  planOf(
    [
      delivery({ service: 'webhook', version: 1, delayMs: 1200 }),
      delivery({ service: 'webhook', version: 2, sentMs: 30 }),
      delivery({ target: 'r4', sentMs: 40 }),
    ],
    'atomic',
    fixed ? 'version' : 'arrival',
  )
