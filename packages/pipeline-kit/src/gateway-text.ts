const MASK = '[redacted]'
const sensitiveParam = /^(?:key|api[_-]?key|(?:access[_-]?|security[_-]?|refresh[_-]?)?token|sig(?:nature)?|x-(?:amz|goog)-(?:signature|credential|security-token)|googleaccessid|awsaccesskeyid|key-pair-id)$/i

/** Only for display. Keep the original URLs and credentials for the actual request. */
export function redactGatewayText(text: string, key = '', field = ''): string {
  if (/^(?:authorization|(?:x-(?:goog-)?)?api-key)$/i.test(field) || sensitiveParam.test(field)) return MASK
  const structured = text
    // Drop the entire signed query, including companion fields in any order (e.g. Azure SAS).
    .replace(/\?([^\s#"'<>）。，；！？]+)/g, (match, query: string) => {
      for (const name of new URLSearchParams(query).keys()) {
        if (sensitiveParam.test(name)) return '?' + MASK
      }
      return match
    })
    // Digest and AWS put multiple comma-separated fields on one header line.
    .replace(/(\bauthorization[ \t]*:[ \t]*)(?:digest|aws4-hmac-sha256)[ \t]+(?:[^\r\n\\]|\\(?![rn]))+/gi, '$1' + MASK)
    .replace(/(\b(?:authorization|(?:x-(?:goog-)?)?api-key)["']?[ \t]*:[ \t]*)(?:"[^"\r\n]*"|'[^'\r\n]*'|(?:(?:basic|bearer|token|oauth|negotiate)[ \t]+)?[^\s\\"',;)，）。；]+)/gi, '$1' + MASK)
    .replace(/(\bbearer[ \t]+["']?)[\w.~+/-]+=*/gi, '$1' + MASK)
  const safe = key ? structured.replaceAll(key, MASK) : structured
  return safe
    .replace(/\b(?:sk-|AIza|tsk_)[\w-]+/g, MASK)
    // JWTs normally start with a JSON header. Require longer segments otherwise to spare domains and versions.
    .replace(/(?<![\w-])(?:eyJ[\w-]+\.[\w-]+\.[\w-]+|[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,})(?![\w-])/g, MASK)
}

/** SDK and fetch failures can include the request URL or an echoed header. */
export function gatewayError(error: unknown, key: string): unknown {
  const message = error instanceof Error ? error.message : String(error)
  const safe = redactGatewayText(message, key)
  if (safe === message) return error
  const clean = new Error(safe)
  if (error instanceof Error) {
    clean.name = redactGatewayText(error.name, key)
    if ('code' in error && (typeof error.code === 'string' || typeof error.code === 'number')) {
      Object.assign(clean, { code: typeof error.code === 'string' ? redactGatewayText(error.code, key) : error.code })
    }
  }
  return clean
}
