import { readFileSync } from 'node:fs'

const { version, ruleRevision, input } = JSON.parse(readFileSync(0, 'utf8'))
const quantity = input?.quantity
let result = { error: 'invalid_output' }
try {
  const prices = readFileSync('unit-price.txt', 'utf8').replace(/\n$/, '').split('\n')
  if (
    Number.isInteger(quantity) &&
    quantity >= 1 &&
    quantity <= 1000 &&
    prices.length <= 2 &&
    prices.every((p) => /^[1-9][0-9]{0,5}$/.test(p))
  ) {
    const index = Number(process.env.COUNTER_REPETITION || 0) % prices.length
    result = { value: quantity * Number(prices[index]) }
  }
} catch {}
console.log(JSON.stringify({ version, ruleRevision, ...result }))
