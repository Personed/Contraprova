// Exemplo reproduzível com dados sintéticos. Nenhuma captura sai da máquina.
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const { createHash } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')

async function main() {
  const { site } = await import('../test/helpers.mjs')
  const { qualityStats, sampleFrame } = await import('../lib/quality.mjs')
  const font = readFileSync(join(__dirname, '../client/fonts/inter-latin-400-normal.woff2'))
  const fonts = createHash('sha256').update(font).digest('hex')
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.COUNTER_CHROMIUM,
    args: ['--disable-dev-shm-usage', '--disable-gpu', '--disable-background-networking'],
  })
  const cleanup = []
  try {
    assert.equal(browser.version(), '158.0.8127.0', 'Revisar a versão antes de trocar a referência')
    assert.equal(fonts, '8909904ab6c872eb994093482a88a28eca2cd95912d7b6fecd72103b0dc07edc')
    const { action, root, p, owner } = await site({ after: (fn) => cleanup.push(fn) })
    const platform = process.platform + '-' + process.arch
    const upload = async (type, expected, before, after) => {
      const contract = { version: 2, type }
      const rule = type === 'latency' ? 'Tempo de resposta' : 'Posição do botão ' + expected.environment.width
      const unit = type === 'latency' ? 'µs' : 'células'
      const { id: ruleId, ruleRevision } = await action('rule', {
        name: rule,
        unit,
        input: { synthetic: true },
        contract,
        expected,
      })
      await action('decide', { ruleId, status: 'approved' })
      const report = {
        format: 'counter/2',
        rule,
        unit,
        contract,
        expected,
        ruleRevision,
        branches: ['A'],
        repeat: 2,
        rows: [
          { mask: 0, value: before },
          { mask: 1, value: after },
        ],
      }
      const result = await action('import', { ruleId, report })
      assert.deepEqual(result.summary.minimal, ['A'])
      console.log(type, JSON.stringify([qualityStats(before, report), qualityStats(after, report)]))
      return root + '/#execucoes/' + p.id + '/' + result.id
    }
    const latency = {
      environment: platform + '-node' + process.versions.node,
      warmup: 2,
      samples: 20,
      p50Us: 18000,
      p95Us: 22000,
      maxSpreadPct: 50,
    }
    const measure = async (delay) => {
      const series = []
      for (let i = 0; i < 2; i++) {
        const samples = []
        for (let j = 0; j < latency.warmup + latency.samples; j++) {
          const start = performance.now()
          await sleep(delay)
          samples.push(Math.round(1000 * (performance.now() - start)))
        }
        series.push(samples)
      }
      return { environment: latency.environment, series }
    }
    const timing = await upload('latency', latency, await measure(12), await measure(30))
    for (const width of [390, 1440]) {
      const height = 844
      const page = await browser.newPage({
        viewport: { width, height },
        deviceScaleFactor: 1,
        reducedMotion: 'reduce',
      })
      page.setDefaultTimeout(8000)
      const errors = []
      page.on('pageerror', (err) => errors.push(err.message))
      await page.route('**/*', (route) =>
        route
          .request()
          .url()
          .startsWith(root + '/')
          ? route.continue()
          : route.abort(),
      )
      await page.setContent(`<style>
        @font-face{font-family:Inter;src:url(data:font/woff2;base64,${font.toString('base64')})}
        body{background:#101010;margin:0}
        div{position:fixed;top:25%;left:12.5%;width:37.5%;height:25%;background:#ff7300;
          display:grid;place-items:center;font:24px Inter;color:black}
        span{position:fixed;top:0;left:0;width:15px;height:15px;background:white}
        </style><div>Revisar</div><span></span>`)
      await page.evaluate(async () => {
        await document.fonts.ready
        if (!document.fonts.check('24px Inter')) throw Error('Fonte ausente')
      })
      const environment = {
        platform,
        browser: 'chromium-' + browser.version(),
        width,
        height,
        fonts,
        scale: await page.evaluate(() => devicePixelRatio),
      }
      const policy = {
        environment,
        columns: width === 390 ? 8 : 16,
        rows: width === 390 ? 16 : 8,
        masks: [{ x: 0, y: 0, width: 1, height: 1 }],
        tolerance: 2,
        maxChanged: 0,
      }
      const capture = async () => {
        const png = await page.screenshot({ animations: 'disabled', scale: 'device' })
        const rgba = await page.evaluate(async (encoded) => {
          const img = new Image()
          img.src = 'data:image/png;base64,' + encoded
          await img.decode()
          const canvas = document.createElement('canvas')
          canvas.width = img.width
          canvas.height = img.height
          const ctx = canvas.getContext('2d')
          ctx.drawImage(img, 0, 0)
          const bytes = ctx.getImageData(0, 0, img.width, img.height).data
          let raw = ''
          for (let i = 0; i < bytes.length; i += 8192)
            raw += String.fromCharCode(...bytes.subarray(i, i + 8192))
          return btoa(raw)
        }, png.toString('base64'))
        return { environment, pixels: sampleFrame(Buffer.from(rgba, 'base64'), width, height, policy) }
      }
      const before = await capture()
      await page.locator('span').evaluate((el) => (el.style.background = 'blue'))
      assert.deepEqual(await capture(), before, 'A máscara deve ocultar o indicador')
      await page.locator('div').evaluate((el) => (el.style.left = '50%'))
      const after = await capture()
      assert.deepEqual(await capture(), after)
      const layout = await upload('visual', { ...policy, pixels: before.pixels }, before, after)
      const [name, value] = owner.cookie.split('=')
      await page.context().addCookies([{ name, value, url: root }])
      for (const url of [timing, layout]) {
        await page.goto(url)
        await page.locator('.quality-review details[open]').waitFor()
        if (url === layout) await page.locator('.quality-review rect[stroke]').first().waitFor()
        const overflow = await page.evaluate(() =>
          [
            document.documentElement,
            document.querySelector('dialog'),
            document.querySelector('.quality-review'),
          ].map((el) => el.scrollWidth - el.clientWidth),
        )
        assert.ok(
          overflow.every((n) => n <= 1),
          width + 'px • ' + overflow.join(','),
        )
        await page.goto('about:blank')
      }
      assert.deepEqual(errors, [])
      console.log('Revisão verificada', width, height)
      await page.close()
    }
  } finally {
    await browser.close()
    for (const close of cleanup) await close()
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
