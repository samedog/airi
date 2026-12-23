import { rawLocalStorage } from '@proj-airi/stage-shared/storage'

/**
 * Reads a value that a fork store kept in `localStorage` before the device
 * settings migration. It seeds the new device setting, so an existing
 * installation keeps its data.
 */
export function legacyLocalStorageValue<T>(key: string, fallback: T): T {
  try {
    const raw = rawLocalStorage()?.getItem(key)
    if (raw == null)
      return fallback
    return JSON.parse(raw) as T
  }
  catch {
    return fallback
  }
}
