import assert from 'node:assert/strict'

// Casos de entrada pelo protocolo externo, antes da normalização feita pelo worker.
// Um preço de 600 centavos é comum a todas as chamadas.
export function protocolCases(ruleRevision) {
  const message = (quantity) =>
    '{"version":2,"ruleRevision":"' + ruleRevision + '","input":{"quantity":' + quantity + '}}'
  const valid = message('2')
  return [
    ['inteiro', valid, 1200],
    ['inteiro com casa decimal', message('2.0'), 1200],
    ['inteiro em notação científica', message('2e0'), 1200],
    ['limite inferior', message('1'), 600],
    ['limite superior', message('1000'), 600000],
    ['zero', message('0'), 'invalid_output'],
    ['acima do limite', message('1001'), 'invalid_output'],
    ['fracionária', message('2.5'), 'invalid_output'],
    ['booleana', message('true'), 'invalid_output'],
    ['numérica em texto', message('"2"'), 'invalid_output'],
    ['quantidade ausente', valid.replace('"quantity":2', ''), 'invalid_output'],
    ['entrada com tipo incorreto', valid.replace('{"quantity":2}', '[]'), 'invalid_output'],
    ['versão em texto', valid.replace('"version":2', '"version":"2"'), 'reject'],
    ['entrada ausente', valid.replace(',"input":{"quantity":2}', ''), 'reject'],
    ['versão incompatível', valid.replace('"version":2', '"version":3'), 'reject'],
    ['revisão inválida', valid.replace(ruleRevision, 'a'.repeat(63) + 'Z'), 'reject'],
    ['revisão ausente', valid.replace('"ruleRevision":"' + ruleRevision + '",', ''), 'reject'],
    ['campo com caixa diferente', valid.replace('"version"', '"Version"'), 'reject'],
    ['campo externo extra', valid.replace('{"version"', '{"expected":1200,"version"'), 'reject'],
    ['constante fora do JSON', message('NaN'), 'reject'],
    ['JSON truncado', valid.slice(0, -1), 'reject'],
    ['duas mensagens', valid + '\n' + valid, 'reject'],
  ]
}

// Uma falha da imagem, um timeout ou uma exceção com stack trace não contam
// como uma rejeição controlada da mensagem.
export function checkReply({ error, status, stdout, stderr }, ruleRevision, expected, label) {
  assert.ifError(error)
  assert.equal(status, expected === 'reject' ? 1 : 0, label)
  assert.equal(stderr.length, 0, label + ' • diagnóstico inesperado')
  if (expected === 'reject') {
    assert.equal(stdout.length, 0, label + ' • resposta sem envelope válido')
    return
  }
  const result = typeof expected === 'number' ? { value: expected } : { error: expected }
  assert.deepEqual(JSON.parse(stdout), { version: 2, ruleRevision, ...result }, label)
}
