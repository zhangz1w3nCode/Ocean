import { Document, parseDocument } from 'yaml'

export type Side = 'pi' | 'claude'

const SHARED_KEYS = ['name', 'description'] as const

export interface ComposedAgentView {
  shared: Record<string, unknown>
  own: Record<string, unknown>
  nested: boolean
}

function isNestedDoc(obj: Record<string, unknown>): boolean {
  for (const key of ['pi', 'claude']) {
    const value = obj[key]
    if (value && typeof value === 'object' && !Array.isArray(value)) return true
  }
  return false
}

export function composeAgentView(
  metadata: Record<string, unknown>,
  side: Side,
): ComposedAgentView {
  const shared: Record<string, unknown> = {}
  for (const key of SHARED_KEYS) {
    if (key in metadata) shared[key] = metadata[key]
  }

  if (isNestedDoc(metadata)) {
    const block = metadata[side]
    const own = block && typeof block === 'object' && !Array.isArray(block)
      ? { ...(block as Record<string, unknown>) }
      : {}
    return { shared, own, nested: true }
  }

  const own: Record<string, unknown> = {}
  if (side === 'pi') {
    for (const [key, value] of Object.entries(metadata)) {
      if (!(SHARED_KEYS as readonly string[]).includes(key)) own[key] = value
    }
  }
  return { shared, own, nested: false }
}

export function buildSubAgentMarkdown(
  doc: Record<string, unknown>,
  side: Side,
  edited: { name: string; description: string; own: Record<string, unknown> },
  body: string,
): string {
  const yamlDoc = new Document({})
  const nested = isNestedDoc(doc)

  if (nested) {
    for (const key of SHARED_KEYS) {
      if (key in doc) yamlDoc.set(key, doc[key])
    }
    for (const s of ['pi', 'claude'] as const) {
      if (doc[s] !== undefined) yamlDoc.set(s, yamlDoc.createNode(doc[s]))
    }
    yamlDoc.set('name', edited.name)
    yamlDoc.set('description', edited.description)
    for (const [key, value] of Object.entries(edited.own)) {
      yamlDoc.setIn([side, key], value)
    }
  } else {
    for (const [key, value] of Object.entries(doc)) {
      yamlDoc.set(key, value)
    }
    yamlDoc.set('name', edited.name)
    yamlDoc.set('description', edited.description)
    if (side === 'pi') {
      for (const [key, value] of Object.entries(edited.own)) {
        yamlDoc.set(key, value)
      }
    }
  }

  return `---\n${yamlDoc.toString().trimEnd()}\n---\n\n${body}`
}
