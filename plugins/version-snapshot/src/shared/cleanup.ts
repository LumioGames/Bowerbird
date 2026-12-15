export type Usage = { bytes: number; objects: number; old: number }
export type CleanupReason = 'notReady' | 'indexUnavailable' | 'lookupFailed' | 'historyUnavailable' | 'unknownAssets' | 'gracePeriod'
export type CleanupResult = (Usage & { reason?: CleanupReason }) | { reason: CleanupReason }
