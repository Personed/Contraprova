import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { analyze } from '../lib/matrix.mjs'
import { combineProfile } from '../lib/profiles.mjs'
import { readMeasurement } from '../lib/measurement.mjs'
import { contractOf } from '../platform/evidence.mjs'
import { visualRule } from './profile-fixtures.mjs'

// O runner Linux do GitHub tem Chrome. Fora da CI, informe o binário local
// para incluir o ensaio com renderização além dos testes determinísticos.
const chrome = process.env.CP_TEST_CHROME || (process.env.GITHUB_ACTIONS && 'google-chrome')
test(
  '#42 · Chrome mede duas vezes o deslocamento de 1 px no CSS',
  { skip: chrome ? false : 'Defina CP_TEST_CHROME' },
  (t) => {
    const home = mkdtempSync(join(tmpdir(), 'counter-chrome-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const launch = (...args) =>
      execFileSync(chrome, args, {
        encoding: 'utf8',
        timeout: 20000,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { HOME: home, PATH: process.env.PATH, LANG: 'C.UTF-8' },
      })
    const version = launch('--version').match(/\d+\.\d+\.\d+\.\d+/)[0]
    const environment = {
      platform: process.platform + '-' + process.arch,
      browser: 'chrome-' + version,
      scale: 1,
      fonts: createHash('sha256').update('[]').digest('hex'), // A cena só usa formas.
    }
    const expected = { ...visualRule.expected, environment }
    const rule = { ...visualRule, expected }
    const report = {
      rule: rule.name,
      unit: rule.unit,
      contract: rule.contract,
      expected,
      ruleRevision: contractOf(rule),
      branches: ['css'],
      format: 'counter/2',
      repeat: 2,
      rows: [],
    }
    const run = (name, ...args) =>
      launch(
        '--headless',
        '--disable-background-networking',
        '--disable-gpu',
        '--no-first-run',
        '--user-data-dir=' + join(home, 'profile'),
        '--window-size=800,600',
        '--force-device-scale-factor=1',
        ...args,
        pathToFileURL(join(home, name)).href,
      )
    const pictures = []
    // A base e a candidata têm a mesma geometria, exceto pelo deslocamento.
    for (const left of [0, 1, 0, 1]) {
      writeFileSync(
        join(home, 'layout.html'),
        `<!doctype html><style>
      body{margin:0;background:black}div{position:absolute;left:${left}px;top:0;background:white;width:1px;height:2px}
      </style><div></div>`,
      )
      const path = join(home, 'frame-' + pictures.length + '.png')
      const start = performance.now()
      run('layout.html', '--screenshot=' + path)
      pictures.push({
        src: readFileSync(path).toString('base64'),
        duration: Math.round(performance.now() - start),
      })
    }
    // O próprio navegador decodifica os PNG locais. Só os seis pixels entram na medição.
    writeFileSync(
      join(home, 'read.html'),
      `<!doctype html><body>
    ${pictures.map(({ src }) => '<img src="data:image/png;base64,' + src + '">').join('')}
    <script>window.onload=()=>{
      const ctx=document.createElement('canvas').getContext('2d')
      const frames=Array.from(document.images,img=>{
        ctx.drawImage(img,0,0)
        return Array.from(ctx.getImageData(0,0,3,2).data).filter((_,i)=>i%4!==3).map(c=>(c>>4).toString(16)).join('')
      })
      document.body.textContent=frames.join(',')
    }</script>`,
    )
    const output = run('read.html', '--dump-dom')
    const frames = output.match(/<body>([0-9a-f,]+)<\/body>/)[1].split(',')
    assert.equal(frames.length, 4)
    for (const mask of [0, 1]) {
      const values = [mask, mask + 2].map((i) =>
        readMeasurement(
          JSON.stringify({
            version: 2,
            ruleRevision: report.ruleRevision,
            value: { environment, pixels: frames[i], durationsMs: [pictures[i].duration] },
          }),
          report,
        ),
      )
      report.rows.push({ mask, value: combineProfile(values, 'visual') })
    }
    const s = analyze(report)
    assert.equal(s.comparison, 'regression')
    assert.deepEqual(
      s.metrics.map((m) => m.value),
      [0, 4],
    )
    t.diagnostic(environment.browser + ' · 4 capturas sintéticas · 0 → 4 de 5 pixels')
  },
)
