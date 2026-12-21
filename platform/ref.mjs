import { line, requireThat as check } from './common.mjs'
export function ref(v) {
  const s = line(v, 64)
  check(/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(s), 'Use o SHA completo do commit.')
  return s
}
