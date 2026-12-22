const { randomUUID } = require('node:crypto')

// O pacote contém só código do Counter. Nada é importado da pasta aberta no editor.
async function register(vscode, context, env) {
  const { commands, window, workspace, Uri } = vscode
  const {
    online,
    offline,
    comparisonText,
    reproduction,
    counterOrigin,
    safeError,
    compareDeliveries,
    comparisonTitle,
    changesText,
  } = await import('./lib/inspect-client.mjs')
  const documents = new Map()
  const scheme = 'counter-inspection'
  context.subscriptions.push(
    workspace.registerTextDocumentContentProvider(scheme, {
      provideTextDocumentContent: (uri) =>
        documents.get(uri.toString())?.text ?? 'Consulta encerrada. Inspecione a revisão novamente.',
    }),
    workspace.onDidCloseTextDocument((doc) => documents.delete(doc.uri.toString())),
  )
  function command(name, action) {
    context.subscriptions.push(
      commands.registerCommand('counter.' + name, async () => {
        try {
          await action()
        } catch (error) {
          await window.showErrorMessage(safeError(error).message)
        }
      }),
    )
  }
  async function display(view, origin, pair) {
    const prefix = scheme + ':/' + randomUUID() + '/'
    const left = Uri.parse(prefix + 'referencia.txt')
    const right = Uri.parse(prefix + 'medicao.txt')
    const model = (item, text) => ({
      review: origin && item.reviewPath ? origin + item.reviewPath : null,
      view: item,
      text,
    })
    const title = pair
      ? 'Counter · ' + comparisonTitle(pair)
      : 'Counter · Referência e matriz ↔ Medição · ' + (view.revision?.run ?? 'offline')
    try {
      documents.set(
        left.toString(),
        model(pair?.before ?? view, pair ? changesText(pair, 'before') : comparisonText(view, true)),
      )
      documents.set(right.toString(), model(view, pair ? changesText(pair, 'after') : comparisonText(view)))
      await commands.executeCommand('vscode.diff', left, right, title, { preview: false })
    } catch (error) {
      documents.delete(left.toString())
      documents.delete(right.toString())
      throw error
    }
  }
  const active = () => documents.get(window.activeTextEditor?.document.uri.toString())
  async function remote(compare) {
    const value = env.CP_URL || (await window.showInputBox({ prompt: 'Origem HTTPS do Counter' }))
    if (!value) return
    const origin = counterOrigin(value)
    const input = (title) =>
      window.showInputBox({ title, prompt: 'ID, link da revisão, pr:N, sha:SHA ou case:ID' })
    const previous = compare && (await input('Counter · Entrega anterior'))
    if (compare && !previous) return
    const ref = await input(compare ? 'Counter · Entrega atual' : 'Counter · Inspecionar entrega')
    if (!ref) return
    const token =
      (env.CP_URL && env.CP_INSPECT_TOKEN) ||
      (await window.showInputBox({
        prompt: 'Token de leitura do projeto em ' + origin,
        password: true,
      }))
    if (!token) return
    const access = { CP_URL: origin, CP_INSPECT_TOKEN: token }
    if (!compare) return display(await online(ref, access), origin)
    const pair = await compareDeliveries(previous, ref, access)
    await display(pair.after, origin, pair)
  }
  async function selectFile(title) {
    const [file] =
      (await window.showOpenDialog({
        title,
        canSelectMany: false,
        canSelectFolders: false,
        filters: { 'Relatório Counter': ['json'] },
      })) ?? []
    if (!file) return
    if (file.scheme !== 'file') {
      await window.showErrorMessage('Escolha um relatório local.')
      return
    }
    return file.fsPath
  }
  command('inspect', () => remote(false))
  command('offline', async () => {
    const file = await selectFile('Counter · Conferir relatório offline')
    if (file) await display(await offline(file))
  })
  command('compare', async () => {
    const mode = await window.showQuickPick(
      [
        { label: 'Revisões no Counter', offline: false },
        { label: 'Relatórios locais', offline: true },
      ],
      { title: 'Counter · Comparar entregas' },
    )
    if (!mode) return
    if (!mode.offline) return remote(true)
    const before = await selectFile('Counter · Entrega anterior')
    if (!before) return
    const after = await selectFile('Counter · Entrega atual')
    if (!after) return
    const pair = await compareDeliveries(before, after, null)
    await display(pair.after, null, pair)
  })
  command('openReview', async () => {
    const url = active()?.review
    if (!url) return window.showInformationMessage('Selecione uma revisão online do Counter.')
    await vscode.env.openExternal(Uri.parse(url))
  })
  command('reproduce', async () => {
    const doc = active()
    const line = doc && reproduction(doc.view)
    if (!line)
      return window.showInformationMessage(
        'Sem comando local equivalente. Use o relatório offline ou consulte o executor da revisão.',
      )
    const copy = 'Copiar comando'
    const choice = await window.showInformationMessage(
      'Confira os commits e indique o repositório e o teste confiável em --repo e --probe antes de executar.',
      copy,
    )
    if (choice === copy) await vscode.env.clipboard.writeText(line)
  })
}

exports.register = register
exports.activate = (context) => register(require('vscode'), context, process.env)
