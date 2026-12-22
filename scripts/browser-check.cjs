const assert = require('node:assert/strict')
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { chromium } = require('playwright')
;(async () => {
  const bin = process.env.COUNTER_CHROMIUM
  const browser = await chromium.launch({
    headless: true,
    executablePath: bin,
    args: ['--disable-dev-shm-usage', '--disable-background-networking'],
  })
  const { site, rule, sample } = await import('../test/helpers.mjs')
  const { git } = await import('../lib/runner.mjs')
  const { collectImpact } = await import('./impact.mjs')
  const { visualRule, frame, shifted } = await import('../test/profile-fixtures.mjs')
  const teardown = []
  try {
    const folder = mkdtempSync(join(tmpdir(), 'counter-discovery-'))
    teardown.push(() => rmSync(folder, { recursive: true, force: true }))
    mkdirSync(join(folder, 'api'))
    writeFileSync(join(folder, 'package.json'), '{"scripts":{"preinstall":"PRIVATE-SCRIPT"}}')
    writeFileSync(join(folder, 'cart.test.js'), 'expect(total(2)).toBe(1200)')
    writeFileSync(join(folder, 'api/pyproject.toml'), '[project]\nname = "PRIVATE-NAME"')
    writeFileSync(join(folder, 'api/test_total.py'), 'from .price import total\nassert total(2) == 1200')
    writeFileSync(join(folder, 'api/price.py'), 'def total(n):\n    return 600*n')
    git(folder, 'init', '-q')
    git(folder, 'add', '.')
    git(folder, 'commit', '-qm', 'fixture')
    const index = collectImpact(folder)
    for (const width of [390, 1440]) {
      const {
        root,
        action,
        owner,
        p,
        state,
        browser: session,
      } = await site({ after: (f) => teardown.push(f) })
      const page = await browser.newPage({ viewport: { width, height: 844 } })
      page.setDefaultTimeout(8000)
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      await page.route('**/*', (route) =>
        route
          .request()
          .url()
          .startsWith(root + '/')
          ? route.continue()
          : route.abort(),
      )
      const [name, value] = owner.cookie.split('=')
      await page.context().addCookies([{ name, value, url: root }])
      const measure = async (name) => {
        const widths = await page.evaluate(() => [
          document.documentElement.scrollWidth - innerWidth,
          ...[...document.querySelectorAll('dialog[open]')].map((el) => el.scrollWidth - el.clientWidth),
        ])
        console.log(width, name, widths)
        assert.ok(widths.every((n) => n <= 1))
      }
      await page.goto(root)
      await page.getByText('Primeiros passos').first().waitFor()
      await measure('guia')
      await page.goto(root + '/#laboratorio')
      await page.locator('#merge-list .merge-step.failed').click()
      assert.equal(await page.locator('.merge-step').count(), 12)
      assert.match(await page.locator('#merge-proof').innerText(), /2\.500 tokens/)
      await measure('sequências de merge')
      await page.locator('#merge-proof button').press('Enter')
      assert.equal(await page.locator('.cell:focus').getAttribute('data-mask'), '7')
      assert.match(await page.locator('#rollback-summary').innerText(), /Sem plano aprovado/)
      await page.locator('.rollback-step.failed').first().press('Enter')
      assert.match(await page.locator('#rollback-proof').innerText(), /2\.500 tokens/)
      await page.locator('#rollback-proof button').press('Enter')
      assert.equal(await page.locator('.cell:focus').getAttribute('data-mask'), '23')
      await page.locator('#rollback-goal').selectOption('19')
      assert.match(await page.locator('#rollback-summary').innerText(), /retirar C → D/)
      assert.equal(await page.locator('#rollback-list .merge-run').count(), 4)
      await measure('reversões parciais')
      await page.locator('#after').click()
      assert.equal(await page.locator('#rollback-goal').inputValue(), '19')
      assert.equal(await page.locator('#rollback-list .rollback-step.failed').count(), 0)
      await page.goto(root + '/#integracoes')
      await page.getByRole('button', { name: 'IA e políticas' }).click()
      const settings = page.locator('form[data-action=settings]')
      await settings.locator('[name=budget]').selectOption('3')
      await settings.locator('[name=pinned]').fill('#12')
      await settings.locator('[name=excluded]').fill('15, 17')
      await settings.locator('[name=reason]').fill('Conferir o contrato')
      await settings.getByRole('button', { name: 'Salvar configurações' }).click()
      await settings.locator('[name=pinned][value="12"]').waitFor()
      assert.deepEqual((await state()).current.selection, {
        budget: 3,
        pinned: [12],
        excluded: [15, 17],
        reason: 'Conferir o contrato',
      })
      await measure('seleção de PRs')
      const { id: ruleId } = await action('rule', rule)
      await action('decide', { ruleId, status: 'approved' })
      const report = sample(false)
      report.rows.length = 4
      report.branches.length = 2
      report.rows[3].value = 1600
      const before = await action('import', { ruleId, report })
      const issueId = (await state()).analysis[0].id
      await action('regression', { action: 'protect', issueId })
      report.rows[3].value = 1200
      await action('import', { ruleId, report })
      await page.goto(root + '/#execucoes/' + p.id + '/' + before.id)
      await page.reload()
      const open = page.locator('.review-context [data-act=resolve]')
      await open.waitFor()
      await measure('revisão')
      await open.focus()
      await page.keyboard.press('Enter')
      const choice = page.locator('#proofs [data-act=selectProof]')
      await choice.waitFor()
      assert.ok(await page.locator('#proofs').evaluate((e) => document.activeElement === e))
      await choice.focus()
      await page.keyboard.press('Enter')
      await page.getByText('Antes e depois · 4/4 passaram').waitFor()
      await measure('comparação')
      assert.ok(await page.locator('.comparison h3').evaluate((e) => document.activeElement === e))
      assert.match(await page.locator('.comparison').textContent(), /1\.600 tokens1\.200 tokensCorrigida/)
      await page.locator('form[data-action=resolve] button[type=submit]').press('Enter')
      await page.locator('#findings').getByText('Resolvida').waitFor()
      assert.equal((await state()).openTotal, 0)
      // A pasta só existe no cliente. A primeira gravação contém a proposta revisada.
      await page.goto(root + '/#regras')
      await page.locator('[data-act="discover"]').click()
      const writes = []
      const observe = (request) => {
        if (request.method() === 'POST') writes.push([request.url(), request.postData()])
      }
      page.on('request', observe)
      await page.locator('#test-folder').setInputFiles(folder)
      await page.getByText('2 sugestões para revisar').waitFor()
      await measure('sugestões')
      await page.locator('[data-candidate="0"]').click()
      await page.locator('.test-origin').getByText('Python', { exact: true }).waitFor()
      await page.locator('dialog [name=expected]').fill('1400')
      await measure('prévia')
      assert.equal(writes.length, 0)
      await page.getByRole('button', { name: 'Salvar para revisão' }).click()
      await page.locator('#rule-detail .test-origin').waitFor()
      page.off('request', observe)
      assert.equal(writes.length, 1)
      assert.equal(writes[0][0], root + '/api/rule')
      assert.equal(JSON.parse(writes[0][1]).expected, 1400)
      assert.doesNotMatch(writes[0][1], /PRIVATE|counter-discovery-|total\(2\)/)
      await measure('regra sugerida')
      // O índice aponta para o teste e a regra aprovada, sem trechos de código.
      const suggested = (await state()).rules.find((r) => r.discovery)
      await action('decide', { ruleId: suggested.id, status: 'approved' })
      await page.goto(root + '/#auditoria')
      await page.locator('[data-act=impact]').click()
      await page.locator('#impact-upload[open]').waitFor()
      await measure('importar impacto')
      await page.locator('dialog input[name=index]').setInputFiles({
        name: 'indice.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(index)),
      })
      await page.getByRole('button', { name: 'Importar para o projeto' }).click()
      await page.locator('[name=impactFile]').selectOption('api/price.py')
      await page.locator('.impact-path[open]').getByText('Regra aprovada', { exact: false }).waitFor()
      const trace = await page.locator('.impact-path[open]').textContent()
      assert.match(trace, /api\/test_total.py · linha 1/)
      assert.doesNotMatch(trace, /PRIVATE|600\*n/)
      await measure('impacto')
      await page.keyboard.press('Escape')
      // Outra identidade lê o caso de cinco mudanças pelo link permanente.
      const five = (await (await fetch(root + '/demo.json')).json()).find(
        (r) =>
          r.rows.length === 32 &&
          r.rows.find((x) => x.mask === 7)?.value === 2500 &&
          r.rows.find((x) => x.mask === 31)?.value === 1200,
      )
      const entry = await action('import', { report: five })
      const { code } = await action('invite', { role: 'viewer' })
      const reader = session()
      await reader.signup('observador', code)
      await page.context().clearCookies()
      const [key, secret] = reader.cookie.split('=')
      await page.context().addCookies([{ name: key, value: secret, url: root }])
      await page.goto('about:blank')
      await page.goto(root + '/#execucoes/' + p.id + '/' + entry.id)
      const review = page.locator('.review-context')
      await review.waitFor()
      await measure('somente leitura')
      assert.match(await review.textContent(), /30\/120 ordens simuladas/)
      assert.match(await review.textContent(), /Sem decisão vinculada/)
      assert.equal(await review.locator('button').count(), 0)
      assert.ok(await page.locator('dialog').evaluate((e) => e.contains(document.activeElement)))
      await page.keyboard.press('Escape')
      await page.locator('dialog').waitFor({ state: 'hidden' })
      await page.waitForFunction(
        () => document.activeElement !== document.body && location.hash === '#execucoes',
      )
      // As três imagens precisam ficar alinhadas mesmo quando uma legenda ocupa duas linhas.
      const draft = await action('rule', visualRule)
      await action('decide', { ruleId: draft.id, status: 'approved' })
      const { name: ruleName, unit, expected, contract } = visualRule
      const layout = await action('import', {
        ruleId: draft.id,
        report: {
          format: 'counter/2',
          rule: ruleName,
          unit,
          contract,
          expected,
          ruleRevision: draft.ruleRevision,
          repeat: 2,
          branches: ['layout'],
          rows: [
            { mask: 0, value: frame(expected.reference) },
            { mask: 1, value: frame(shifted) },
          ],
        },
      })
      await page.goto(root + '/#execucoes/' + p.id + '/' + layout.id)
      const frames = page.locator('.pixel-review svg')
      await frames.first().waitFor()
      await page.evaluate(() => document.fonts.ready)
      const tops = await frames.evaluateAll((items) => items.map((el) => el.getBoundingClientRect().top))
      assert.equal(tops.length, 3)
      const offset = Math.max(...tops) - Math.min(...tops)
      console.log(width, 'desalinhamento dos quadros em px', offset)
      assert.ok(offset <= 1, 'Imagens desalinhadas em ' + width + ' px • ' + tops)
      await measure('diferença visual')
      assert.deepEqual(errors, [])
      console.log(width, 'resolvida via teclado')
      await page.close()
    }
  } finally {
    for (const f of teardown) await f()
    await browser.close()
  }
})().catch((e) => {
  console.error(e.message.slice(0, 550))
  process.exitCode = 1
})
