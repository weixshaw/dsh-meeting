/**
 * The capability cache /state reads through: answers are reused inside the TTL,
 * refreshed after it, and invalidated on demand.
 *
 * The engine smoke test exercises this end to end over HTTP, but with the full
 * 2s TTL and a real background model download it could only ever be a timing
 * race. This pins the contract directly against a throwaway models directory:
 * a model that disappears stays reported until the TTL runs out, and a model
 * that appears is reported immediately after `invalidate()`.
 *
 *   node tools/test-capability-cache.mjs
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CAPABILITY_TTL_MS, createCapabilities } from '../engine/capability-cache.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-meeting-capabilities-'))
const models = join(root, 'models')
const cache = join(root, 'cache')
const senseDir = join(models, 'sensevoice')
const vadDir = join(models, 'vad')

try {
  mkdirSync(senseDir, { recursive: true })
  mkdirSync(vadDir, { recursive: true })
  mkdirSync(cache, { recursive: true })
  writeFileSync(join(senseDir, 'tokens.txt'), '')
  writeFileSync(join(vadDir, 'silero_vad.onnx'), '')
  const senseModel = join(senseDir, 'model.int8.onnx')
  writeFileSync(senseModel, '')

  const ttl = 200
  const capabilities = createCapabilities(models, cache, ttl)

  assert.equal(capabilities.read().models.core, true, 'a complete install is reported ready')

  rmSync(senseModel)
  assert.equal(capabilities.read().models.core, true, 'a model removed inside the TTL keeps the cached answer')

  await new Promise(resolve => setTimeout(resolve, ttl + 60))
  assert.equal(capabilities.read().models.core, false, 'the first probe after the TTL sees the missing model')

  writeFileSync(senseModel, '')
  assert.equal(capabilities.read().models.core, false, 'a model restored inside the TTL keeps the cached answer too')

  capabilities.invalidate()
  assert.equal(capabilities.read().models.core, true, 'invalidate() makes a finished download visible immediately')

  assert.equal(CAPABILITY_TTL_MS, 2000, 'the engine keeps the production TTL at two seconds')
  console.log('capability cache: TTL reuse, expiry and invalidation passed')
} finally {
  rmSync(root, { recursive: true, force: true })
}
