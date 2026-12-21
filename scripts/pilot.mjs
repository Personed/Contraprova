import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

// A pessoa que acompanha a sessão registra cada tentativa em uma posição, mesmo em caso de erro.
export function summarize(attempts) {
  if (!Array.isArray(attempts) || attempts.length !== 5) throw Error('A amostra exige cinco tentativas.')
  let correct = 0,
    timely = 0
  for (const row of attempts) {
    if (
      !row ||
      Object.keys(row).sort().join(',') !== 'correct,seconds' ||
      typeof row.correct !== 'boolean' ||
      !Number.isFinite(row.seconds) ||
      row.seconds <= 0
    )
      throw Error('Forneça apenas correct (booleano) e seconds (segundos positivos).')
    if (row.correct) {
      correct++
      if (row.seconds <= 30) timely++
    }
  }
  return { sample: 5, correct, within30s: timely, meetsTarget: timely >= 4 }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const result = summarize(JSON.parse(readFileSync(0, 'utf8')))
    console.log(JSON.stringify(result))
    if (!result.meetsTarget) process.exitCode = 1
  } catch {
    console.error('Amostra inválida ou incompleta. Confira o roteiro em docs/v1.1/PILOTO.md.')
    process.exitCode = 2
  }
}
