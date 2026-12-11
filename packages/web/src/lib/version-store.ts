import type { SyncResponse, VersionStoreInfo } from '@bowerbird/schema'
import { api } from './api'

const L = (lib: string) => `/libraries/${encodeURIComponent(lib)}`

/**
 * The library's version store (api.ts `versionStore` / `versionStoreSync`): its status, the last commit that failed,
 * and syncing. Called through the client's own request helper, so errors arrive as BowerbirdApiError like the rest.
 */
export const versionStoreApi = {
  get: (lib: string) => api.json<VersionStoreInfo>('GET', `${L(lib)}/version-store`),
  sync: (lib: string) => api.json<SyncResponse>('POST', `${L(lib)}/version-store/sync`, { body: {} })
}

/** The id of the library-wide problem a failed version commit raises: one per library, kept until a commit succeeds. */
export const COMMIT_FAILED_ISSUE = 'version-commit-failed'
