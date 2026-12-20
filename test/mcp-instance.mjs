// Uma aplicação real em processo separado, com porta efêmera e o mesmo PostgreSQL do ensaio.
import { makeServer } from '../server.js'
import { createApi } from '../platform/api.mjs'
const api = await createApi(process.env, { noTimer: true })
const server = makeServer({ api }).listen(0, '127.0.0.1', () => {
  process.send('http://127.0.0.1:' + server.address().port)
})
process.on('disconnect', () => server.close(() => api.close()))
