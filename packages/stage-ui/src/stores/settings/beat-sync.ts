import { clampBeatSyncVibeEnergyGain, DEFAULT_BEAT_SYNC_VIBE_ENERGY_GAIN } from '@proj-airi/stage-shared/beat-sync'
import { defineDeviceSetting, useDeviceSetting } from '@proj-airi/stage-shared/storage'
import { defineStore } from 'pinia'
import { watch } from 'vue'

import { legacyLocalStorageValue } from '../../libs/settings/legacy-local-storage'

// The settings that this module reads and writes.
defineDeviceSetting('beat-sync', 'audio-source')
defineDeviceSetting('beat-sync', 'vibe-energy-gain')

export const useSettingsBeatSync = defineStore('settings-beat-sync', () => {
  // Remove settings that no longer have a consumer.
  try {
    globalThis.localStorage?.removeItem('settings/beat-sync/parameters')
    globalThis.localStorage?.removeItem('settings/beat-sync/spectrum-scale')
    globalThis.localStorage?.removeItem('settings/beat-sync/dance-pulse-hits')
  }
  catch {}

  const audioSourceId = useDeviceSetting<string>(
    'beat-sync.audio-source',
    () => legacyLocalStorageValue('settings/beat-sync/audio-source', ''),
  )
  const vibeEnergyGain = useDeviceSetting<number>(
    'beat-sync.vibe-energy-gain',
    () => legacyLocalStorageValue('settings/beat-sync/vibe-energy-gain', DEFAULT_BEAT_SYNC_VIBE_ENERGY_GAIN),
  )

  // Normalize persisted and cross-window values before the UI or Stage sees
  // them. VueUse's number serializer turns malformed strings into NaN.
  watch(vibeEnergyGain, (value) => {
    const clamped = clampBeatSyncVibeEnergyGain(value)
    if (value !== clamped)
      vibeEnergyGain.value = clamped
  }, { immediate: true })
  function resetState() {
    audioSourceId.reset()
    vibeEnergyGain.reset()
  }

  return {
    audioSourceId,
    vibeEnergyGain,
    resetState,
  }
})
