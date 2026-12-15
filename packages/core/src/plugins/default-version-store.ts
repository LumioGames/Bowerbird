import type { LibraryJson } from '@bowerbird/schema'

export function setDefaultEnabled(lib: LibraryJson, id: string, enabled: boolean): void {
  delete lib.plugins[id]
  const disabled = new Set(lib.disabledDefaultPlugins)
  if (enabled) disabled.delete(id)
  else disabled.add(id)
  if (disabled.size) lib.disabledDefaultPlugins = [...disabled]
  else delete lib.disabledDefaultPlugins
}
