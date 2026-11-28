/**
 * The shell of the page, remembered by the plugin's components (viewer, grid cell): the render worker calls
 * `renderThumbnail(asset, source)` without one, and a thumbnail made with the library's LookDev (ADR-075 §11) needs
 * to read the library's files and settings.
 */
import type { ShellApi } from '@bowerbird/plugin-sdk/web'

let remembered: ShellApi | null = null

export function rememberShell(shell: ShellApi): void { remembered = shell }
export function currentShell(): ShellApi | null { return remembered }
