/**
 * The page is assembled from feature modules under src/client/, each a factory
 * that takes what it cannot import: React from the loader, the engine API and
 * the modules before it. Nothing else checks that wiring — eslint's no-undef
 * is off in this repo, and a name a factory destructures but the page never
 * passes fails only at the line that calls it, which the render test may not
 * reach. So this reads the sources instead:
 *
 * - every name the page and the modules reference is declared or imported
 *   (a design token called `CSS` must not hide behind the browser's `CSS`), and
 * - every name a factory destructures is among the keys the page hands it, and
 *   every name the page destructures from a factory is one the factory returns.
 *
 *   node tools/test-client-wiring.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import globals from 'globals'

const require = createRequire(import.meta.url)
// espree and eslint-scope ship with eslint, which this repo depends on.
const fromEslint = createRequire(require.resolve('eslint'))
const espree = fromEslint('espree')
const eslintScope = fromEslint('eslint-scope')

const ROOT = new URL('..', import.meta.url).pathname
const sources = [
  ['src/client.js', readFileSync(`${ROOT}src/client.js`, 'utf8')],
  ...readdirSync(`${ROOT}src/client`)
    .filter(name => name.endsWith('.js'))
    .map(name => [`src/client/${name}`, readFileSync(`${ROOT}src/client/${name}`, 'utf8')]),
]
const trees = new Map(
  sources.map(([name, text]) => [
    name,
    espree.parse(text, { ecmaVersion: 'latest', sourceType: 'module', loc: true, range: true }),
  ]),
)

/**
 * Every node of the tree, depth first. `own` stops at nested functions, so a
 * factory's own statements can be told from the components it declares.
 */
function* walk(node, own = false) {
  if (!node || typeof node !== 'object') return
  if (typeof node.type === 'string') yield node
  if (own && /^(?:ArrowFunctionExpression|Function(?:Declaration|Expression))$/.test(node.type)) return
  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc' || key === 'range') continue
    if (Array.isArray(value)) for (const item of value) yield* walk(item, own)
    else yield* walk(value, own)
  }
}

// ── every referenced name is declared or imported ──
const designExports = new Set(
  [...walk(trees.get('src/client/design.js'))]
    .filter(node => node.type === 'ExportNamedDeclaration')
    .flatMap(node => (node.declaration ? [...walk(node.declaration)] : []))
    .filter(node => node.type === 'VariableDeclarator' && node.id.type === 'Identifier')
    .map(node => node.id.name),
)
assert.ok(designExports.has('CSS'), 'design.js is read for its exports')
const known = new Set([
  ...Object.keys(globals.builtin),
  ...Object.keys(globals.es2026),
  ...Object.keys(globals.browser).filter(name => !designExports.has(name)),
])
for (const [name, tree] of trees) {
  const { globalScope } = eslintScope.analyze(tree, { ecmaVersion: 2024, sourceType: 'module', optimistic: true })
  const missing = [...new Set(globalScope.through.map(ref => ref.identifier.name))].filter(n => !known.has(n))
  assert.deepEqual(missing, [], `${name} references names that are neither declared nor imported`)
}

// ── the factories and what the page hands them ──
const keyOf = property =>
  property.type === 'Property' && !property.computed ? (property.key.name ?? property.key.value) : null

/** The factory each `./client/*.js` export is, with what it takes and returns. */
const factories = new Map()
for (const [name, tree] of trees) {
  if (name === 'src/client.js') continue
  for (const node of tree.body) {
    if (node.type !== 'ExportNamedDeclaration' || node.declaration?.type !== 'FunctionDeclaration') continue
    const [first] = node.declaration.params
    if (first?.type !== 'ObjectPattern') continue
    // A property with a default is optional, so the page may leave it out.
    const wants = first.properties.filter(p => p.type === 'Property' && p.value.type === 'Identifier').map(keyOf)
    const returns = [...walk(node.declaration.body, true)].filter(n => n.type === 'ReturnStatement')
    const plain = returns.length > 0 && returns.every(r => r.argument?.type === 'ObjectExpression')
    const gives = plain
      ? new Set(returns.flatMap(r => r.argument.properties.filter(p => p.type === 'Property').map(keyOf)))
      : null
    factories.set(`${name}#${node.declaration.id.name}`, { wants, gives })
  }
}

const pageTree = trees.get('src/client.js')
const imported = new Map()
for (const node of pageTree.body) {
  if (node.type !== 'ImportDeclaration' || !/^\.\/client\/[\w-]+\.js$/.test(node.source.value)) continue
  for (const specifier of node.specifiers) {
    if (specifier.imported) imported.set(specifier.local.name, `src/${node.source.value.slice(2)}`)
  }
}

// `const x = createY({ a, ...z })` binds `x` to what `createY` returns.
const locals = new Map()
const calls = []
for (const node of walk(pageTree)) {
  if (node.type !== 'VariableDeclarator' || node.id.type !== 'Identifier') continue
  const { init } = node
  if (init?.type !== 'CallExpression' || init.callee.type !== 'Identifier') continue
  const file = imported.get(init.callee.name)
  const factory = factories.get(`${file}#${init.callee.name}`)
  if (!factory) continue
  calls.push({ node, factory })
  locals.set(node.id.name, `${file}#${init.callee.name}`)
}

/** The keys a call's object literal provides, or null when that cannot be told. */
function keysOf(object) {
  const keys = new Set()
  for (const property of object.properties) {
    if (property.type === 'SpreadElement') {
      if (property.argument.type !== 'Identifier') return null
      const spread = locals.get(property.argument.name)
      if (!spread) return null
      const gives = factories.get(spread).gives
      if (!gives) return null
      for (const key of gives) keys.add(key)
    } else {
      const key = keyOf(property)
      if (!key) return null
      keys.add(key)
    }
  }
  return keys
}

for (const { node, factory } of calls) {
  const [argument] = node.init.arguments
  if (argument?.type !== 'ObjectExpression') continue
  const given = keysOf(argument)
  if (!given) continue
  const missing = factory.wants.filter(name => !given.has(name))
  assert.deepEqual(
    missing,
    [],
    `src/client.js line ${node.loc.start.line}: ${node.init.callee.name} takes { ${missing.join(', ')} } but is not given ${missing.length > 1 ? 'them' : 'it'}`,
  )
}

for (const node of walk(pageTree)) {
  if (node.type !== 'VariableDeclarator' || node.id.type !== 'ObjectPattern' || node.init?.type !== 'Identifier')
    continue
  const local = locals.get(node.init.name)
  if (!local) continue
  const { gives } = factories.get(local)
  if (!gives) continue
  const unknown = node.id.properties.map(keyOf).filter(key => key && !gives.has(key))
  assert.deepEqual(
    unknown,
    [],
    `src/client.js line ${node.loc.start.line}: ${node.init.name} does not return { ${unknown.join(', ')} }`,
  )
}

console.log(`client wiring: ${trees.size} files, ${factories.size} factories and ${calls.length} calls consistent`)
