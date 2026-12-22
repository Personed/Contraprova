import assert from 'node:assert/strict'
import { analyzeDeliveries } from '../lib/deliveries.mjs'
import { race } from './delivery-fixtures.mjs'
import { capabilities, proof } from './replay-fixtures.mjs'

export const bad = 'a'.repeat(40)
export const fix = 'b'.repeat(40)
export const verifier = { protocol: 1, contracts: [2], incidentProof: 1 }
export const observed = { writes: ['applied', 'applied'] }
export const corrected = { writes: ['applied', 'ignored'] }

export async function reproduce(f, plan = race(), trials) {
  const source = await f.authorize(plan)
  const queued = await f.schedule(source, 'replay-' + source.id)
  const job = await f.runner('claim', { ...capabilities, deliveries: 1 })
  assert.equal(job.id, queued.id)
  if (!trials) {
    const model = analyzeDeliveries(plan)
    const effects = (result) => result.sequence.map((s) => s.effect)
    const trial = { effects: effects(model), reduced: model.reduction ? effects(model.reduction) : null }
    trials = [trial, trial]
  }
  const result = await f.runner('complete', { ...proof(job), trials })
  return { source, job, status: result.status }
}
export const promotion = ({ job, source }, broken = bad) => ({
  action: 'promote',
  jobId: job.id,
  revision: source.revision,
  broken,
  confirmed: true,
})
export const promote = (f, example, broken) => f.action('incident-case', promotion(example, broken))
export const approve = (f, c) => f.action('decide', { ruleId: c.ruleId, status: 'approved' })
export const verify = (c, requestId, corrected = fix) => ({
  action: 'verify',
  issueId: c.id,
  sequence: c.sequence,
  fix: corrected,
  requestId,
})
export const resolve = (c, job) => ({
  action: 'resolve',
  issueId: c.id,
  sequence: c.sequence,
  jobId: job.id,
})
export function measurement(job, before = observed, after = corrected) {
  const [r] = job.rules
  const row = (mask, value) => (value === null ? { mask, value, error: 'unstable' } : { mask, value })
  return {
    id: job.id,
    lease: job.lease,
    reports: [
      {
        format: 'counter/2',
        rule: r.name,
        ruleRevision: r.ruleRevision,
        unit: r.unit,
        contract: r.contract,
        expected: r.expected,
        branches: ['A'],
        repeat: 2,
        commits: [job.base, job.heads[0].sha],
        adapter: 'f'.repeat(64),
        rows: [row(0, before), row(1, after)],
      },
    ],
  }
}
