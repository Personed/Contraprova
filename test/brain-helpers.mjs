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

export const lease = ({ taskId, version, generation }) => ({ taskId, version, generation })
export const reviewer = { role: 'reviewer', agent: 'revisor' }

export async function expire(admin, taskId) {
  await admin.query(
    "UPDATE brain_locks SET expires_at=clock_timestamp()-interval '1 second' WHERE workspace_id='space' AND project_id='a' AND task_id=$1",
    [taskId],
  )
}

export async function failAudit(admin, run) {
  await admin.query("ALTER TABLE cp_items ADD CONSTRAINT stop_audit CHECK (kind <> 'activity') NOT VALID")
  try {
    await run()
  } finally {
    await admin.query('ALTER TABLE cp_items DROP CONSTRAINT stop_audit')
  }
}
