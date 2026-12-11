/**
 * The shell of the page, remembered by the plugin's components (viewer, grid cell) and `bb render`, for plain
 * functions that are handed none. The render worker passes its own (`ThumbnailOptions.shell`); this one stands in
 * only when an older shell does not.
 */
import type { ShellApi } from '@bowerbird/plugin-sdk/web'

let remembered: ShellApi | null = null

export function rememberShell(shell: ShellApi): void { remembered = shell }
export function currentShell(): ShellApi | null { return remembered }
