import { DEFAULT_LOCALE, parseAcceptLanguage, SOURCE_LOCALE, type Locale } from '@bowerbird/schema'
import type { FastifyReply, FastifyRequest } from 'fastify'

/** Origin and access checks can fail before the call context is available. */
export function requestLocale(request: FastifyRequest): Locale {
  return request.bb?.locale ?? parseAcceptLanguage(request.headers['accept-language']) ?? SOURCE_LOCALE
}

/** Keep the requested locale for the kernel. Server messages currently have Chinese and English text. */
export function setContentLanguage(reply: FastifyReply, locale: Locale): void {
  reply.header('Content-Language', locale === SOURCE_LOCALE ? SOURCE_LOCALE : DEFAULT_LOCALE)
}

/** Preserve CORS and any other cache keys, including a wildcard. */
export function varyByLanguage(reply: FastifyReply): void {
  const vary = String(reply.getHeader('Vary') ?? '')
  if (vary.split(',').some(value => ['*', 'accept-language'].includes(value.trim().toLowerCase()))) return
  reply.header('Vary', vary ? `${vary}, Accept-Language` : 'Accept-Language')
}
