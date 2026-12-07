/**
 * Plugin settings marked `writeOnly` in the manifest's JSON Schema (access keys) never leave the server in clear:
 * reads replace a stored value with the placeholder `{ "set": true }`; writes that send the placeholder back, or
 * leave the key out, keep the stored value; `null` clears it.
 */
export const SECRET_PLACEHOLDER = Object.freeze({ set: true as const })

type Values = Record<string, unknown>

export function isSecretPlaceholder(v: unknown): boolean {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && (v as { set?: unknown }).set === true && Object.keys(v).length === 1
}

/** Keys whose schema property says `writeOnly: true`; null when the schema is unknown (mask everything). */
export function writeOnlyKeys(schema: Record<string, unknown> | null | undefined): string[] | null {
  if (!schema) return null
  const props = (schema.properties ?? {}) as Record<string, unknown>
  return Object.entries(props)
    .filter(([, p]) => typeof p === 'object' && p !== null && (p as { writeOnly?: unknown }).writeOnly === true)
    .map(([k]) => k)
}

/** Values as returned to clients. `keys === null` (plugin unknown): every stored value is masked. */
export function maskSecrets(values: Values | null | undefined, keys: string[] | null): Values {
  const out: Values = { ...(values ?? {}) }
  for (const k of keys ?? Object.keys(out)) {
    if (!(k in out)) continue
    const v = out[k]
    if (v === undefined || v === null || v === '') delete out[k]
    else out[k] = { ...SECRET_PLACEHOLDER }
  }
  return out
}

/** Values to store: placeholders and omitted secrets keep what is stored; `null` clears. */
export function restoreSecrets(incoming: Values, stored: Values | null | undefined, keys: string[] | null): Values {
  const out: Values = { ...incoming }
  const current = stored ?? {}
  for (const k of keys ?? []) {
    const has = Object.prototype.hasOwnProperty.call(out, k)
    if (!has || isSecretPlaceholder(out[k])) {
      if (current[k] !== undefined && current[k] !== null) out[k] = current[k]
      else delete out[k]
    }
  }
  // Unknown schema: a placeholder can only mean「keep」.
  if (keys === null) for (const [k, v] of Object.entries(out)) if (isSecretPlaceholder(v)) { if (current[k] !== undefined) out[k] = current[k]; else delete out[k] }
  return out
}

type SchemaNode = Record<string, unknown>

function maskNode(val: unknown, schema: SchemaNode | null | undefined): unknown {
  if (!schema || val === undefined || val === null) return val
  if (schema.writeOnly === true) return val === '' ? undefined : { ...SECRET_PLACEHOLDER }
  if (schema.type === 'array' && !Array.isArray(val)) return undefined
  if (schema.type === 'object' && (typeof val !== 'object' || Array.isArray(val))) return undefined
  if (Array.isArray(val) && typeof schema.items === 'object' && schema.items !== null) {
    const itemSchema = schema.items as SchemaNode
    return val.map(el => maskNode(el, itemSchema))
  }
  if (typeof val === 'object' && !Array.isArray(val) && typeof schema.properties === 'object' && schema.properties !== null) {
    const props = schema.properties as Record<string, SchemaNode>
    const out: Values = { ...(val as Values) }
    for (const [k, propSchema] of Object.entries(props)) {
      if (!(k in out)) continue
      const masked = maskNode(out[k], propSchema)
      if (masked === undefined) delete out[k]
      else out[k] = masked
    }
    return out
  }
  return val
}

function restoreNode(incoming: unknown, stored: unknown, schema: SchemaNode | null | undefined): unknown {
  if (!schema) return incoming
  if (schema.writeOnly === true) {
    if (incoming === undefined || isSecretPlaceholder(incoming)) return stored !== undefined && stored !== null ? stored : undefined
    return incoming
  }
  if (Array.isArray(incoming) && typeof schema.items === 'object' && schema.items !== null) {
    const itemSchema = schema.items as SchemaNode
    const storedArr = Array.isArray(stored) ? stored : []
    return incoming.map((el, idx) => {
      const id = typeof el === 'object' && el !== null && typeof (el as Values).id === 'string' ? (el as Values).id : null
      const identified = Boolean((itemSchema.properties as Values | undefined)?.id)
      const prev = id
        ? storedArr.find(x => typeof x === 'object' && x !== null && (x as Values).id === id)
        : identified ? undefined : storedArr[idx]
      // Credentials belong to the configured endpoint as well as the stable profile ID.
      const moved = prev && el && typeof el === 'object' && 'baseUrl' in el && el.baseUrl !== (prev as Values).baseUrl
      return restoreNode(el, moved ? undefined : prev, itemSchema)
    })
  }
  if (typeof incoming === 'object' && incoming !== null && !Array.isArray(incoming) && typeof schema.properties === 'object' && schema.properties !== null) {
    const props = schema.properties as Record<string, SchemaNode>
    const cur = (typeof stored === 'object' && stored !== null && !Array.isArray(stored) ? stored : {}) as Values
    const out: Values = { ...(incoming as Values) }
    for (const [k, propSchema] of Object.entries(props)) {
      const has = Object.prototype.hasOwnProperty.call(out, k)
      if (propSchema.writeOnly === true) {
        if (!has || isSecretPlaceholder(out[k])) {
          const bindings = propSchema['x-credential-bindings']
          const moved = Array.isArray(bindings) && bindings.some((field: unknown) =>
            typeof field === 'string' && Object.hasOwn(out, field) && JSON.stringify(out[field]) !== JSON.stringify(cur[field]))
          // The machine settings store merges patches. An explicit null removes the previous key.
          if (moved && cur[k] != null) out[k] = null
          else if (cur[k] != null) out[k] = cur[k]
          else delete out[k]
        }
      } else if (has) {
        out[k] = restoreNode(out[k], cur[k], propSchema)
      }
    }
    return out
  }
  return incoming
}

/** Schema-aware recursive masking (supports nested objects and object arrays such as gateway `profiles[]`, ADR-049). */
export function maskSecretsWithSchema(values: Values | null | undefined, schema: Record<string, unknown> | null | undefined): Values {
  if (!schema) return maskSecrets(values, null)
  return maskNode(values ?? {}, schema) as Values
}

/** Schema-aware recursive secret restoration (matches array items by `id`, preserves stored secrets for placeholders). */
export function restoreSecretsWithSchema(incoming: Values, stored: Values | null | undefined, schema: Record<string, unknown> | null | undefined): Values {
  if (!schema) return restoreSecrets(incoming, stored, null)
  return restoreNode(incoming, stored ?? {}, schema) as Values
}
