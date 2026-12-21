import { readFileSync } from 'node:fs'

let request
try {
  request = JSON.parse(readFileSync(0, 'utf8'))
} catch {
  process.exit(1)
}
if (
  request?.version !== 2 ||
  typeof request.ruleRevision !== 'string' ||
  !/^[a-f0-9]{64}$/.test(request.ruleRevision) ||
  !Object.hasOwn(request, 'input') ||
  Object.keys(request).length !== 3
)
  process.exit(1)

const { version, ruleRevision, input } = request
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
