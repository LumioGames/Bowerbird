/**
 * The modeling plugin's words in every shell language, on the SDK helper (ADR-061): each folder of the web part keeps
 * its own dictionary (`./<folder>/i18n.ts`) and this file merges them. Components read the shell's language (`useT`);
 * plain functions the shell calls outside React read the page language (`t`). A language the dictionaries do not have
 * yet falls back to English, then Chinese.
 */
import { defineMessages, pageLocale, translate as lookUp, useMessages } from '@bowerbird/plugin-sdk/web'
import { EN as AGENT_EN, ZH as AGENT_ZH } from './agent/i18n'
import { EN as EDITOR_EN, ZH as EDITOR_ZH } from './editor/i18n'
import { EN as PANELS_EN, ZH as PANELS_ZH } from './panels/i18n'
import { EN as REFERENCE_EN, ZH as REFERENCE_ZH } from './reference/i18n'
import { EN as SANDBOX_EN, ZH as SANDBOX_ZH } from './sandbox/i18n'
import { EN as SCENE_EN, ZH as SCENE_ZH } from './scene/i18n'

const ZH = { ...SANDBOX_ZH, ...SCENE_ZH, ...PANELS_ZH, ...AGENT_ZH, ...EDITOR_ZH, ...REFERENCE_ZH }
export type Key = keyof typeof ZH
const EN: Record<Key, string> = { ...SANDBOX_EN, ...SCENE_EN, ...PANELS_EN, ...AGENT_EN, ...EDITOR_EN, ...REFERENCE_EN }

export const DICTS: { readonly 'zh-CN': Record<Key, string>; readonly en: Record<Key, string> } = { 'zh-CN': ZH, en: EN }
export const messages = defineMessages<Key>(DICTS)

export type T = (key: Key, params?: Record<string, string | number>) => string

/** One key in a language (falls back to English, then Chinese). */
export function translate(locale: string, key: Key, params?: Record<string, string | number>): string { return lookUp(messages, locale, key, params) }

/** The page language (outside React). */
export const t: T = (key, params) => translate(pageLocale(), key, params)

/** The shell's language in components. */
export function useT(): T { return useMessages(messages) }
