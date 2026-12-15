import { t } from './i18n'

export function discardCount(key: 'marked' | 'restored' | 'used' | 'hidden' | 'via' | 'stack' | 'tag' | 'moved' | 'rewired' | 'skipped', n: number): string {
  return t('discard.' + key + (n === 1 ? 'One' : ''), { n })
}
