import { JSDOM } from 'jsdom'
import assert from 'node:assert/strict'
import { mountLab } from '../web/app.mjs'
import * as results from '../client/results.mjs'
import * as discovery from '../lib/discovery.mjs'
import * as incidents from '../lib/incidents.mjs'
import * as profiles from '../lib/profiles.mjs'
import * as contracts from '../lib/measurement.mjs'
import * as matrix from '../lib/matrix.mjs'
import { setTimeout as delay } from 'node:timers/promises'

export async function until(cb) {
  for (let i = 0; i < 100; i++) {
    if (cb()) return
    await delay(20)
  }
  assert.fail('Estado esperado ausente · ' + String(cb))
}

// O documento usa a URL de retorno. Toda requisição fica no servidor descartável.
export async function openPanel(t, root, owner, url = root, prepare = () => {}) {
  const data = await fetch(root).then((r) => r.text())
  const dom = new JSDOM(data, { url, runScripts: 'outside-only' })
  const w = dom.window,
    doc = w.document,
    q = (s) => doc.querySelector(s)
  t.after(() => w.close())
  w.scrollTo = () => {}
  w.HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  w.HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  // O fetch do Node só aceita sinais do AbortController do mesmo ambiente.
  w.AbortController = AbortController
  w.fetch = (path, opts = {}) =>
    fetch(root + path, { ...opts, headers: { ...opts.headers, cookie: owner.cookie } })
  Object.assign(w, matrix, contracts, discovery, profiles, incidents, results, { mountLab })
  prepare(w)
  const code = await fetch(root + '/console.mjs').then((r) => r.text())
  w.eval(code.replace(/^import [^\n]+/gm, ''))
  await until(() => q('#view'))
  return { w, q }
}
