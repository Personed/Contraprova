import { isolatedPostgres } from './postgres.mjs'

export const identity = { workspaceId: 'space', projectId: 'a', agent: 'ana', role: 'coordinator' }
export const vector = (values, model = 'local') => ({ model, dimensions: values.length, values })

export function call(store, command, data, who = {}) {
  return store.tx(async (db) => {
    const brain = await db.brain({ ...identity, ...who })
    return brain[command](data)
  })
}

export async function fixture(t) {
  const sandbox = await isolatedPostgres(t)
  const store = await sandbox.connect()
  await store.tx(async (db) => {
    for (const [w, id] of [
      ['space', 'a'],
      ['space', 'b'],
      ['other', 'a'],
    ])
      await db.put('project', w, id, { w, id, name: 'Mesmo nome' })
  })
  const run = (command, data, who) => call(store, command, data, who)
  return { ...sandbox, store, run }
}
