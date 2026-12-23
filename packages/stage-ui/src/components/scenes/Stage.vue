<script setup lang="ts">
import type { CaptionChannelEvent, PresenceBubbleState } from '@proj-airi/stage-shared'
import type { VrmAnimationBindings, VrmAnimationSlot } from '@proj-airi/stage-shared/vrm-animations'
import type { VrmInteractionTarget, VrmMeshCategory, VrmMeshNode } from '@proj-airi/stage-ui-three'

import type { EmotionPayload } from '../../constants/emotions'

import { defineInvokeHandler } from '@moeru/eventa'
import { errorMessageFrom, sleep } from '@moeru/std'
import { BrowserPlayback } from '@proj-airi/audio/browser'
import { normalizeActPayload, Playback, tokenAct } from '@proj-airi/pipelines-audio'
import { presenceBubbleIdle, presenceBubbleThinking } from '@proj-airi/stage-shared'
import { BEAT_SYNC_DANCE_BASE_BPM, getBeatSyncState, listenBeatSyncStateChange, listenBeatSyncVibeSignal, MAX_BEAT_SYNC_DANCE_SPEED, MIN_BEAT_SYNC_DANCE_SPEED } from '@proj-airi/stage-shared/beat-sync'
import { defineDeviceSetting, useDeviceSetting } from '@proj-airi/stage-shared/storage'
import { selectVrmAnimationAssetId, selectVrmAnimationClipByEnergy, selectVrmAnimationEnergyTier, VRM_ANIMATION_ENERGY_INTENSE, VRM_ANIMATION_ENERGY_MEDIUM, vrmAnimationSlotFromMotion } from '@proj-airi/stage-shared/vrm-animations'
import { createLive2D, Live2DScene, useLive2dParams, useSettingsLive2d } from '@proj-airi/stage-ui-live2d'
import { MMDScene } from '@proj-airi/stage-ui-mmd'
import { SpineScene } from '@proj-airi/stage-ui-spine'
import { TachieScene } from '@proj-airi/stage-ui-tachie'
import { applyVrmMeshCategoryOverrides, ThreeScene } from '@proj-airi/stage-ui-three'
import { animations } from '@proj-airi/stage-ui-three/assets/vrm'
import { createQueue } from '@proj-airi/stream-kit'
import { Callout } from '@proj-airi/ui'
import { useBroadcastChannel, useEventListener } from '@vueuse/core'
// import { createTransformers } from '@xsai-transformers/embed'
// import embedWorkerURL from '@xsai-transformers/embed/worker?worker&url'
// import { embed } from '@xsai/embed'
import { nanoid } from 'nanoid'
import { storeToRefs } from 'pinia'
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'

import NoCharacterState from '../scenarios/characters/no-character-state.vue'
import StageAvatarModelDownload from './stage-avatar-model-download.vue'
import StageAvatarModelMissing from './stage-avatar-model-missing.vue'
import StageRenderError from './stage-render-error.vue'
import VrmMeshRadialMenu from './vrm-mesh-radial-menu.vue'

// import { useDuckDb } from '../../composables/use-duck-db'
import { Emotion, EMOTION_EmotionMotionName_value, EMOTION_VRMExpressionName_value, EmotionThinkMotionName } from '../../constants/emotions'
import { useLive2DStageMotionMagic } from '../../features/motions/live2d/use-live2d-stage-motion-magic'
import { createAvatarTouchAggregator } from '../../libs/avatar-touch/notify'
import { syncedRoles, usePiniaSynced } from '../../libs/pinia/synced-context'
import { legacyLocalStorageValue } from '../../libs/settings/legacy-local-storage'
import { getSpeechBusContext, speechOutputGetPlaybackState, speechOutputPlaybackStateChangedEvent } from '../../services/speech/bus'
import { useLlmStreamingControlStore } from '../../stores/ai/chat-llm/streaming-control'
import { useAudioContext, useSpeakingStore } from '../../stores/audio'
import { useBackgroundStore } from '../../stores/background'
import { useAvatarTouchStore } from '../../stores/character/avatar-touch'
import { useChatStore } from '../../stores/chat'
import { useCardRuntimeStore } from '../../stores/chat/card-runtime'
import { useChatSessionStore } from '../../stores/chat/session-store'
import { useDisplayModelsStore } from '../../stores/display-models'
import { useKaraokePlayerStore } from '../../stores/karaoke-player'
import { useSharedLive2DExpressionPreview } from '../../stores/live2d'
import { useAiriCardStore } from '../../stores/modules/airi-card'
import { useSpeechStore } from '../../stores/modules/speech'
import { useSettingsPresenceBubble } from '../../stores/presence-bubble'
import { useSettings } from '../../stores/settings'
import { useSettingsStageModel } from '../../stores/settings/stage-model'
import { useSpeechOutputControlStore } from '../../stores/speech-output-control'
import { useVoiceStore } from '../../stores/voice'
import { useVrmAnimationsStore } from '../../stores/vrm-animations'
import { useVrmAttachmentsStore } from '../../stores/vrm-attachments'

const props = withDefaults(defineProps<{
  cursorPosition?: { x: number, y: number }
  enableOrbitControls?: boolean
  paused?: boolean
  /**
   * Shows how to create a character when the device has none. A host whose chat panel already shows it passes
   * `false`, so the empty state does not appear twice.
   */
  noCharacterState?: boolean
}>(), {
  enableOrbitControls: true,
  paused: false,
  noCharacterState: true,
})

const emit = defineEmits<{
  error: [error: Error]
  /** The stage dropped a render error and starts a new load. */
  reset: []
  /** The active card has no model. The app opens the model settings. */
  selectAvatarModel: []
  /** The device has no character. The app opens the character settings, where the user creates or imports one. */
  manageCharacters: []
}>()
const componentState = defineModel<'pending' | 'loading' | 'mounted'>('state', { default: 'pending' })

// NOTICE: disabled together with the DuckDB start on mount below.
// const { getDb } = useDuckDb()
// const transformersProvider = createTransformers({ embedWorkerURL })

const vrmViewerRef = ref<InstanceType<typeof ThreeScene>>()

/** Keeps a rejected viewer expression from becoming an unhandled promise. */
async function setVrmExpression(expression: string, intensity = 1, holdMs = 3000) {
  try {
    await vrmViewerRef.value?.setExpression(expression, intensity, holdMs)
  }
  catch (error) {
    console.warn(`[Stage] Failed to set VRM expression "${expression}"`, error)
  }
}

function resetVrmExpression() {
  try {
    vrmViewerRef.value?.resetExpression()
  }
  catch (error) {
    console.warn('[Stage] Failed to reset VRM expression', error)
  }
}
const live2dSceneRef = ref<InstanceType<typeof Live2DScene>>()
const spineSceneRef = ref<InstanceType<typeof SpineScene>>()
const tachieSceneRef = ref<InstanceType<typeof TachieScene>>()
const mmdSceneRef = ref<InstanceType<typeof MMDScene>>()

const settingsStore = useSettings()
const {
  stageModelRenderer,
  stageViewControlsEnabled,
  stageModelSelectedUrl,
  stageModelSelected,
  themeColorsHue,
  themeColorsHueDynamic,

} = storeToRefs(settingsStore)
const {
  live2dMotionDriver,
  live2dShadowEnabled,
  live2dMaxFps,
  live2dRenderScale,
} = storeToRefs(useSettingsLive2d())
useLive2DStageMotionMagic({
  active: () => stageModelRenderer.value === 'live2d' && live2dMotionDriver.value === 'magic' && !props.paused,
})
const {
  spinePremultipliedAlpha,
  spineDefaultMixDuration,
  spineIdleAnimationEnabled,
  spineMaxFps,
  spineRenderScale,
} = storeToRefs(settingsStore)
const { mouthOpenSize, nowSpeaking } = storeToRefs(useSpeakingStore())
const karaokePlayer = useKaraokePlayerStore()
const speechActive = computed(() => nowSpeaking.value || karaokePlayer.isPlaying)
/** Loop gestures currently owned by a spoken line; stopped when playback drains. */
const activeSpeechMotion = ref<string>()
/** A held VRM expression must return to neutral when the whole response ends. */
const speechEmotionActive = ref(false)
let activeDanceExpressionTier: number | undefined
let actExpressionActive = false
let actExpressionTimer: ReturnType<typeof setTimeout> | undefined
let speechMotionWatchdog: ReturnType<typeof setTimeout> | undefined

function clearSpeechMotionWatchdog() {
  if (speechMotionWatchdog)
    clearTimeout(speechMotionWatchdog)
  speechMotionWatchdog = undefined
}

/** Releases every expression held only for the current spoken response. */
function releaseSpeechExpression() {
  if (!speechEmotionActive.value && !actExpressionActive)
    return

  speechEmotionActive.value = false
  actExpressionActive = false
  activeDanceExpressionTier = undefined
  clearActExpressionTimer()
  if (stageModelRenderer.value === 'vrm')
    resetVrmExpression()
}
/** `voicing` of `SpeechOutputPlaybackState` in the speech bus. The voice output below keeps it. */
const speechVoicing = shallowRef(false)
const disposePlaybackStateHandler = defineInvokeHandler(
  getSpeechBusContext(),
  speechOutputGetPlaybackState,
  () => ({ speaking: nowSpeaking.value, voicing: speechVoicing.value }),
)
// Emitted at once too, so a window that kept the state of a reloaded stage
// learns that the new stage voices nothing.
watch([nowSpeaking, speechVoicing], ([speaking, voicing]) => {
  getSpeechBusContext().emit(speechOutputPlaybackStateChangedEvent, { speaking, voicing })
}, { immediate: true })
// `speechVoicing` stays true through the pauses between sentences, unlike
// `nowSpeaking`, so loops and facial expressions span the whole response.
watch(speechVoicing, (voicing) => {
  if (voicing)
    return
  releaseSpeechExpression()
  if (stageModelRenderer.value === 'vrm')
    applyDanceTierExpression()
  if (!activeSpeechMotion.value)
    return
  clearSpeechMotionWatchdog()
  activeSpeechMotion.value = undefined
  if (stageModelRenderer.value === 'vrm')
    vrmViewerRef.value?.stopGesture(450)
})
const { audioContext } = useAudioContext()
const speechOutputControlStore = useSpeechOutputControlStore()
const { speechMuted, speechVolume } = storeToRefs(speechOutputControlStore)
const lastVrmInteractionAt = new Map<VrmInteractionTarget, number>()
const VRM_INTERACTION_COOLDOWN_MS = 450

function getVrmInteractionExpression(target: VrmInteractionTarget) {
  if (target === 'head')
    return 'happy'
  if (target === 'leftFoot' || target === 'rightFoot')
    return 'relaxed'
  return 'surprised'
}

function onVRMInteract(target: VrmInteractionTarget) {
  const now = Date.now()
  const lastTriggeredAt = lastVrmInteractionAt.get(target) ?? 0
  if (now - lastTriggeredAt < VRM_INTERACTION_COOLDOWN_MS)
    return
  lastVrmInteractionAt.set(target, now)
  void setVrmExpression(getVrmInteractionExpression(target), 1)
}

const { onBeforeMessageComposed, onBeforeSend, onTokenLiteral, onTokenSpecial, onStreamEnd, onAssistantResponseEnd } = useChatStore()
// This context registers the hooks that speak a reply, so chat actions must run here.
const releaseSpeechPlayerRole = usePiniaSynced().addRole(syncedRoles.speechPlayer)
const cardRuntime = useCardRuntimeStore()
// A proposal of the character lives as long as its card. One that a restart left without its call goes. The chat runs
// the sweep where its turns run, because another context sees none of the calls that hold the cards.
void useChatStore().dropOrphanProposals()
const chatHookCleanups: Array<() => void> = []
// WORKAROUND: clear previous handlers on unmount to avoid duplicate calls when this component remounts.
//             We keep per-hook disposers instead of wiping the global chat hooks to play nicely with
//             cross-window broadcast wiring.

const live2dStore = useLive2dParams()
const showStage = ref(true)
const stageRenderError = shallowRef<Error>()
const viewUpdateCleanups: Array<() => void> = []

function handleStageRenderError(error: Error) {
  stageRenderError.value = error
  emit('error', error)
}

function reportStageRenderError(error: unknown) {
  console.error(error)
  handleStageRenderError(new Error(errorMessageFrom(error) ?? 'Failed to render stage'))
}

// Any reset clears the error the parent mirrors, so the loading surface can return
// while the new load runs. Every path that drops `stageRenderError` reports it here.
function clearStageRenderError() {
  stageRenderError.value = undefined
  emit('reset')
}

async function retryStageRenderer() {
  clearStageRenderError()
  showStage.value = false
  await nextTick()
  showStage.value = true
}

watch([stageModelRenderer, stageModelSelected, stageModelSelectedUrl], () => {
  clearStageRenderError()
})

// Caption + Presentation broadcast channels
const { post: postCaption } = useBroadcastChannel<CaptionChannelEvent, CaptionChannelEvent>({ name: 'airi-caption-overlay' })
const assistantCaption = ref('')

type PresentEvent
  = | { type: 'assistant-reset' }
    | { type: 'assistant-append', text: string }
const { post: postPresent } = useBroadcastChannel<PresentEvent, PresentEvent>({ name: 'airi-chat-present' })

viewUpdateCleanups.push(live2dStore.onShouldUpdateView(async () => {
  showStage.value = false
  await settingsStore.updateStageModel()
  setTimeout(() => {
    showStage.value = true
  }, 100)
}))

let playingCount = 0

function resetAssistantSpeechSurface(source: string) {
  if (playingCount === 0)
    resetSpeakingState()
  assistantCaption.value = ''

  try {
    postCaption({ type: 'caption-assistant', text: '' })
  }
  catch (error) {
    console.warn(`[Stage] Failed to post caption reset for ${source} (channel may be closed)`, { error })
  }

  try {
    postPresent({ type: 'assistant-reset' })
  }
  catch (error) {
    console.warn(`[Stage] Failed to post present reset for ${source} (channel may be closed)`, { error })
  }
}

const { activeCardId: selectedCharacterId, activeCard, selectedAvatarModel, ready: cardsReady } = storeToRefs(useAiriCardStore())
const vrmAnimationsStore = useVrmAnimationsStore()
const storedVrmAnimationBindings = computed<VrmAnimationBindings>(() => {
  const avatarModel = selectedAvatarModel.value
  return avatarModel?.type === 'vrm' ? avatarModel.config.animations ?? {} : {}
})
const vrmAnimationBindings = computed<VrmAnimationBindings>(() => {
  return vrmAnimationsStore.resolveBindings(selectedAvatarModel.value?.displayModelId, storedVrmAnimationBindings.value)
})
const vrmIdleAnimation = ref(animations.idleLoop.toString())
const vrmDanceAnimation = ref<string>()
const beatSyncActive = ref(false)
const beatSyncEnergy = ref(0)
const beatSyncPulseSpeed = ref(1)
let lastVibeAt = Number.NEGATIVE_INFINITY
let vibeWatchdog: ReturnType<typeof setInterval> | undefined
const VIBE_TIMEOUT_MS = 2000
let vrmIdleAnimationRequest = 0
let vrmDanceAnimationRequest = 0
let vrmIdleRotationSeconds = 0
let currentVrmDanceClipId: string | undefined
let lastVrmAnimationModelId: string | undefined
const lastSelectedVrmAnimation = new Map<VrmAnimationSlot, string>()
const vrmMeshNodes = ref<VrmMeshNode[]>([])
const vrmMeshMenuOpen = ref(false)
const vrmMeshMenuPosition = ref({ x: 0, y: 0 })
// The settings that this module reads and writes.
defineDeviceSetting('vrm', 'mesh-visibility')
defineDeviceSetting('vrm', 'mesh-categories')

const vrmMeshVisibilityByModel = useDeviceSetting<Record<string, Record<string, boolean>>>(
  'vrm.mesh-visibility',
  () => legacyLocalStorageValue('settings/vrm/mesh-visibility', {}),
)
const vrmMeshCategoryByModel = useDeviceSetting<Record<string, Record<string, VrmMeshCategory>>>(
  'vrm.mesh-categories',
  () => legacyLocalStorageValue('settings/vrm/mesh-categories', {}),
)
const vrmAttachmentsStore = useVrmAttachmentsStore()
void vrmAttachmentsStore.initialize()
const vrmMeshModelKey = computed(() => stageModelSelected.value || 'default')
const vrmAttachments = computed(() => vrmAttachmentsStore.resolveAttachments(vrmMeshModelKey.value))
const vrmAttachmentMenuItems = computed(() => vrmAttachments.value.map(attachment => ({
  id: attachment.id,
  name: attachment.name,
  visible: attachment.visible,
})))
const currentVrmMeshVisibility = computed(() => vrmMeshVisibilityByModel.value[vrmMeshModelKey.value] ?? {})
const currentVrmMeshCategories = computed(() => vrmMeshCategoryByModel.value[vrmMeshModelKey.value] ?? {})

watch([stageModelRenderer, stageModelSelected, stageModelSelectedUrl], () => {
  vrmMeshMenuOpen.value = false
  vrmMeshNodes.value = []
})
/** Short idle loops should not flip to a new clip every few seconds. */
const VRM_IDLE_ROTATION_MIN_SECONDS = 20
/** Face expression for each dance energy tier. ACT emotions override these. */
const DANCE_TIER_EXPRESSIONS = [
  { minEnergy: VRM_ANIMATION_ENERGY_INTENSE, expression: 'angry', intensity: 0.65 },
  { minEnergy: VRM_ANIMATION_ENERGY_MEDIUM, expression: 'happy', intensity: 0.7 },
  { minEnergy: 0, expression: 'relaxed', intensity: 0.6 },
] as const
const DANCE_PULSE_SMOOTHING = 0.08
let disposeBeatSyncState: (() => void) | undefined
let disposeBeatSyncVibe: (() => void) | undefined
let beatSyncScopeDisposed = false

const vrmBaseAnimation = computed(() => {
  if (beatSyncActive.value && vrmDanceAnimation.value)
    return vrmDanceAnimation.value
  return vrmIdleAnimation.value
})
const vrmBaseAnimationSpeed = computed(() => {
  if (beatSyncActive.value && vrmDanceAnimation.value)
    return Math.min(MAX_BEAT_SYNC_DANCE_SPEED, Math.max(MIN_BEAT_SYNC_DANCE_SPEED, beatSyncPulseSpeed.value))
  return 1
})

function pickVrmSlotAssetId(slot: VrmAnimationSlot) {
  const assetId = selectVrmAnimationAssetId(vrmAnimationBindings.value, slot, {
    previousId: lastSelectedVrmAnimation.get(slot),
  })
  if (assetId)
    lastSelectedVrmAnimation.set(slot, assetId)
  return assetId
}

function refreshVrmMeshNodes() {
  const nodes = vrmViewerRef.value?.meshNodes() ?? []
  vrmMeshNodes.value = applyVrmMeshCategoryOverrides(nodes, currentVrmMeshCategories.value)
}

function applySavedVrmMeshVisibility() {
  vrmViewerRef.value?.applyMeshNodeVisibility(currentVrmMeshVisibility.value)
  refreshVrmMeshNodes()
}

function saveVrmMeshVisibility(nodeId: string, visible: boolean) {
  const modelKey = vrmMeshModelKey.value
  const modelVisibility = {
    ...vrmMeshVisibilityByModel.value[modelKey],
    [nodeId]: visible,
  }
  vrmMeshVisibilityByModel.value = {
    ...vrmMeshVisibilityByModel.value,
    [modelKey]: modelVisibility,
  }
}

function onVrmLoaded() {
  applySavedVrmMeshVisibility()
}

function openVrmMeshMenu(event?: MouseEvent) {
  if (stageModelRenderer.value !== 'vrm')
    return

  refreshVrmMeshNodes()
  if (vrmMeshNodes.value.length === 0)
    return

  vrmMeshMenuPosition.value = event
    ? { x: event.clientX, y: event.clientY }
    : { x: window.innerWidth / 2, y: window.innerHeight / 2 }
  vrmMeshMenuOpen.value = true
}

function onStageContextMenu(event: MouseEvent) {
  if (stageModelRenderer.value !== 'vrm')
    return
  event.preventDefault()
  // The stage owns this right-click. Stop the event so the desktop shell does
  // not also open the app menu from the same canvas event.
  event.stopPropagation()
  openVrmMeshMenu(event)
}

function toggleVrmMeshNode(node: VrmMeshNode) {
  const visible = !node.visible
  if (!vrmViewerRef.value?.setMeshNodeVisible(node.id, visible))
    return

  vrmMeshNodes.value = vrmMeshNodes.value.map(candidate =>
    candidate.id === node.id ? { ...candidate, visible } : candidate,
  )
  saveVrmMeshVisibility(node.id, visible)
}

function resetVrmMeshVisibility() {
  vrmViewerRef.value?.resetMeshNodeVisibility()
  refreshVrmMeshNodes()
  const next = { ...vrmMeshVisibilityByModel.value }
  delete next[vrmMeshModelKey.value]
  vrmMeshVisibilityByModel.value = next
}

function toggleVrmAttachment(bindingId: string) {
  vrmAttachmentsStore.toggleBinding(vrmMeshModelKey.value, bindingId)
}

function recategorizeVrmMeshNode(node: VrmMeshNode, category: VrmMeshCategory | null) {
  const modelKey = vrmMeshModelKey.value
  const nextCategories = { ...vrmMeshCategoryByModel.value[modelKey] }
  if (category)
    nextCategories[node.id] = category
  else
    delete nextCategories[node.id]

  const nextByModel = { ...vrmMeshCategoryByModel.value }
  if (Object.keys(nextCategories).length > 0)
    nextByModel[modelKey] = nextCategories
  else
    delete nextByModel[modelKey]
  vrmMeshCategoryByModel.value = nextByModel
  refreshVrmMeshNodes()
}

function danceTierEnergy(energy: number) {
  return selectVrmAnimationEnergyTier(vrmAnimationBindings.value, 'dance', energy)
}

function clearActExpressionTimer() {
  if (actExpressionTimer)
    clearTimeout(actExpressionTimer)
  actExpressionTimer = undefined
}

function applyDanceTierExpression(tier = danceTierEnergy(beatSyncEnergy.value)) {
  if (!beatSyncActive.value || stageModelRenderer.value !== 'vrm')
    return
  if (!vrmViewerRef.value)
    return
  if (speechEmotionActive.value || actExpressionActive)
    return

  if (tier === undefined) {
    if (activeDanceExpressionTier !== undefined) {
      activeDanceExpressionTier = undefined
      void setVrmExpression('neutral', 1, 0)
    }
    return
  }

  if (activeDanceExpressionTier !== undefined && Math.abs(activeDanceExpressionTier - tier) < 1e-9)
    return

  const face = DANCE_TIER_EXPRESSIONS.find(entry => tier >= entry.minEnergy)
  if (!face) {
    activeDanceExpressionTier = undefined
    return
  }

  activeDanceExpressionTier = tier
  void setVrmExpression(face.expression, face.intensity, 0)
}

function pickVrmDanceAssetId() {
  const targetTier = danceTierEnergy(beatSyncEnergy.value) ?? beatSyncEnergy.value
  const clip = selectVrmAnimationClipByEnergy(vrmAnimationBindings.value, 'dance', targetTier)
  if (clip) {
    lastSelectedVrmAnimation.set('dance', clip.id)
    return clip.id
  }
  return pickVrmSlotAssetId('dance')
}

async function loadVrmIdleAnimation() {
  const request = ++vrmIdleAnimationRequest
  const assetId = pickVrmSlotAssetId('idle')
  const url = assetId ? await vrmAnimationsStore.getAnimationUrl(assetId) : undefined
  if (request !== vrmIdleAnimationRequest)
    return

  if (assetId && !url)
    console.warn('[VRM] animation for "idle" not found')

  vrmIdleAnimation.value = url ?? animations.idleLoop.toString()
  vrmIdleRotationSeconds = 0
}

async function loadVrmDanceAnimation(assetIdOverride?: string) {
  const request = ++vrmDanceAnimationRequest
  const assetId = assetIdOverride ?? pickVrmDanceAssetId()
  const url = assetId ? await vrmAnimationsStore.getAnimationUrl(assetId) : undefined
  if (request !== vrmDanceAnimationRequest)
    return

  if (assetId && !url)
    console.warn('[VRM] animation for "dance" not found')

  vrmDanceAnimation.value = url
  currentVrmDanceClipId = url ? assetId : undefined
  if (assetId)
    lastSelectedVrmAnimation.set('dance', assetId)
}

function refreshVrmBaseAnimations() {
  const modelId = selectedAvatarModel.value?.displayModelId
  if (modelId !== lastVrmAnimationModelId) {
    lastVrmAnimationModelId = modelId
    vrmIdleAnimation.value = animations.idleLoop.toString()
    vrmDanceAnimation.value = undefined
    currentVrmDanceClipId = undefined
    vrmIdleRotationSeconds = 0
    lastSelectedVrmAnimation.clear()
  }

  const danceIds = new Set((vrmAnimationBindings.value.dance ?? []).map(clip => clip.id))
  if (currentVrmDanceClipId && !danceIds.has(currentVrmDanceClipId))
    currentVrmDanceClipId = undefined

  void loadVrmIdleAnimation()
  void loadVrmDanceAnimation()
}

watch(
  [
    () => selectedAvatarModel.value?.displayModelId,
    () => JSON.stringify(vrmAnimationBindings.value.idle ?? []),
    () => JSON.stringify(vrmAnimationBindings.value.dance ?? []),
  ],
  refreshVrmBaseAnimations,
  { immediate: true },
)

watch(beatSyncActive, (active) => {
  activeDanceExpressionTier = undefined
  beatSyncPulseSpeed.value = 1
  lastVibeAt = performance.now() / 1000
  if (vibeWatchdog) {
    clearInterval(vibeWatchdog)
    vibeWatchdog = undefined
  }
  if (active) {
    vibeWatchdog = setInterval(() => {
      if (!beatSyncActive.value)
        return
      const now = performance.now() / 1000
      if (now - lastVibeAt <= VIBE_TIMEOUT_MS / 1000)
        return
      beatSyncEnergy.value = 0
      beatSyncPulseSpeed.value += (1 - beatSyncPulseSpeed.value) * DANCE_PULSE_SMOOTHING
      applyDanceTierExpression()
    }, 500)
    void loadVrmDanceAnimation()
    applyDanceTierExpression()
  }
  else {
    beatSyncEnergy.value = 0
    currentVrmDanceClipId = undefined
    vrmIdleRotationSeconds = 0
    void loadVrmIdleAnimation()
    if (!speechEmotionActive.value && !actExpressionActive)
      resetVrmExpression()
  }
})

function onBeatSyncVibe({ energy, bpm }: { energy: number, bpm: number }) {
  // A stopped detector can still deliver an already-queued frame. Do not let
  // that frame seed energy or speed for the next activation.
  if (!beatSyncActive.value)
    return

  const safeEnergy = Number.isFinite(energy) ? Math.min(1, Math.max(0, energy)) : 0
  const safeBpm = Number.isFinite(bpm) && bpm > 0 ? bpm : 0
  beatSyncEnergy.value = safeEnergy
  lastVibeAt = performance.now() / 1000

  const targetSpeed = safeBpm > 0
    ? Math.min(MAX_BEAT_SYNC_DANCE_SPEED, Math.max(MIN_BEAT_SYNC_DANCE_SPEED, safeBpm / BEAT_SYNC_DANCE_BASE_BPM))
    : 1
  beatSyncPulseSpeed.value += (targetSpeed - beatSyncPulseSpeed.value) * DANCE_PULSE_SMOOTHING

  applyDanceTierExpression()
}

function onVrmIdleAnimationLooped({ duration }: { duration: number }) {
  if (beatSyncActive.value && vrmDanceAnimation.value) {
    const targetTier = danceTierEnergy(beatSyncEnergy.value)
    const candidateId = targetTier === undefined
      ? pickVrmSlotAssetId('dance')
      : selectVrmAnimationClipByEnergy(vrmAnimationBindings.value, 'dance', targetTier, {
        previousId: currentVrmDanceClipId,
      })?.id

    if (candidateId && candidateId !== currentVrmDanceClipId)
      void loadVrmDanceAnimation(candidateId)

    return
  }
  if ((vrmAnimationBindings.value.idle?.length ?? 0) < 2)
    return
  if (!Number.isFinite(duration) || duration <= 0)
    return

  vrmIdleRotationSeconds += duration
  if (vrmIdleRotationSeconds < VRM_IDLE_ROTATION_MIN_SECONDS)
    return
  void loadVrmIdleAnimation()
}

async function connectBeatSync() {
  try {
    const state = await getBeatSyncState()
    if (beatSyncScopeDisposed)
      return

    const disposeState = listenBeatSyncStateChange((next) => {
      beatSyncActive.value = next.isActive
    })

    let disposeVibe: (() => void) | undefined
    try {
      disposeVibe = listenBeatSyncVibeSignal(onBeatSyncVibe)
    }
    catch (error) {
      disposeState()
      throw error
    }

    if (beatSyncScopeDisposed) {
      disposeState()
      disposeVibe?.()
      return
    }

    disposeBeatSyncState = disposeState
    disposeBeatSyncVibe = disposeVibe
    beatSyncActive.value = state.isActive
  }
  catch (error) {
    console.warn('[Stage] Beat Sync is unavailable', error)
  }
}

function vrmAnimationSlotForEmotion(name: Emotion): VrmAnimationSlot | undefined {
  if (name === Emotion.Neutral)
    return undefined
  return name
}

async function playVrmEmotionAnimation(name: Emotion) {
  const slot = vrmAnimationSlotForEmotion(name)
  if (!slot)
    return

  const modelId = selectedAvatarModel.value?.displayModelId
  const assetId = pickVrmSlotAssetId(slot)
  if (!assetId)
    return

  const url = await vrmAnimationsStore.getAnimationUrl(assetId)
  if (selectedAvatarModel.value?.displayModelId !== modelId)
    return
  if (!url) {
    console.warn(`[VRM] animation for "${name}" not found`)
    return
  }

  if (activeSpeechMotion.value) {
    clearSpeechMotionWatchdog()
    activeSpeechMotion.value = undefined
  }
  await vrmViewerRef.value?.playGesture(url, { fadeMs: 450 })
}

async function playVrmMotion(name: string, options: { loop?: boolean, repetitions?: number, fadeMs?: number, returnToIdle?: boolean } = {}) {
  const modelId = selectedAvatarModel.value?.displayModelId
  const asset = vrmAnimationsStore.findAnimationByName(name)
  let assetId = asset?.id
  if (!assetId) {
    const slot = vrmAnimationSlotFromMotion(name)
    if (slot)
      assetId = pickVrmSlotAssetId(slot)
  }
  if (assetId) {
    const url = await vrmAnimationsStore.getAnimationUrl(assetId)
    if (selectedAvatarModel.value?.displayModelId !== modelId)
      return false
    if (url)
      return await vrmViewerRef.value?.playGesture(url, options) ?? false
  }
  return await vrmViewerRef.value?.playGesture(name, options) ?? false
}

const { stageModelUnavailable } = storeToRefs(useSettingsStageModel())
const { syncStatuses: displayModelSyncStatuses, downloadProgress: displayModelDownloadProgress } = storeToRefs(useDisplayModelsStore())
/** The model of the card comes from the account, and its file downloads now. */
const stageModelDownloading = computed(() => !!stageModelSelected.value && displayModelSyncStatuses.value[stageModelSelected.value] === 'downloading')
// Before the card store is ready, no card owns the Stage yet, so an empty Stage is not a missing model.
// `missing`: the card has no model. `unavailable`: this device cannot load the model of the card.
/** The model of the active card downloads from the account. It shows before the renderer knows the model. */
const showStageModelDownload = computed(() => cardsReady.value && !!activeCard.value && !!selectedAvatarModel.value && stageModelDownloading.value)
const avatarModelPrompt = computed<'missing' | 'unavailable' | undefined>(() => {
  if (showStageModelDownload.value)
    return undefined
  if (!cardsReady.value || stageModelRenderer.value !== 'disabled' || stageRenderError.value)
    return undefined
  // A device without characters shows how to create one, not a missing model.
  if (!activeCard.value)
    return undefined
  if (!selectedAvatarModel.value)
    return 'missing'
  return stageModelUnavailable.value ? 'unavailable' : undefined
})
const { sending: chatSending } = storeToRefs(useChatStore())
const { presenceOverride } = storeToRefs(useSettingsPresenceBubble())

// `sending` is raised before the request leaves and cleared once the send
// settles, which is the span the character has nothing to say yet.
//
// Unread stays at zero: nothing reports whether the chat window is showing, so
// there is no read cursor to count against.
const chatPresence = computed<PresenceBubbleState>(() => chatSending.value ? presenceBubbleThinking : presenceBubbleIdle)
const presenceBubble = computed<PresenceBubbleState>(() => presenceOverride.value ?? chatPresence.value)
const speechStore = useSpeechStore()
const chatSession = useChatSessionStore()
const backgroundStore = useBackgroundStore()
const { activeBackgroundUrl } = storeToRefs(backgroundStore)

const { currentMotion } = storeToRefs(useLive2dParams())
const live2d = createLive2D({
  controlPolicy: () => selectedAvatarModel.value?.type === 'live2d'
    ? selectedAvatarModel.value.config.controls
    : undefined,
})
useSharedLive2DExpressionPreview(live2d, selectedCharacterId, () => selectedAvatarModel.value?.id)
const voice = useVoiceStore()

onMounted(() => {
  // This window renders the avatar, so it owns karaoke playback and the mouth.
  // The speech turns are reported so a queued song waits for the whole reply.
  karaokePlayer.attachStage({ isSpeechBusy: () => voice.activeTurns.length > 0 })
  void connectBeatSync()
})

interface StageEmotionPayload extends EmotionPayload {
  /** True when this ACT already played an explicit body motion. */
  suppressVrmBodyAnimation?: boolean
}

const emotionsQueue = createQueue<StageEmotionPayload>({
  handlers: [
    async (ctx) => {
      if (stageModelRenderer.value === 'vrm') {
        // console.debug('VRM emotion anime: ', ctx.data)
        const value = EMOTION_VRMExpressionName_value[ctx.data.name]
        if (!value)
          return

        actExpressionActive = true
        activeDanceExpressionTier = undefined
        clearActExpressionTimer()
        const holdForSpeech = speechVoicing.value || voice.activeTurns.length > 0
        if (!holdForSpeech) {
          actExpressionTimer = setTimeout(() => {
            actExpressionTimer = undefined
            actExpressionActive = false
            applyDanceTierExpression()
          }, 3000)
        }

        // Hold through the whole response; reset when speechVoicing drops.
        await setVrmExpression(value, ctx.data.intensity, holdForSpeech ? 0 : 3000)
        if (!ctx.data.suppressVrmBodyAnimation)
          await playVrmEmotionAnimation(ctx.data.name)
      }
      else if (stageModelRenderer.value === 'live2d') {
        currentMotion.value = { group: EMOTION_EmotionMotionName_value[ctx.data.name] }
      }
      else if (stageModelRenderer.value === 'spine') {
        spineSceneRef.value?.setEmotion(ctx.data.name, ctx.data.intensity)
      }
      else if (stageModelRenderer.value === 'tachie') {
        tachieSceneRef.value?.setEmotion(ctx.data.name, ctx.data.intensity)
      }
      else if (stageModelRenderer.value === 'mmd') {
        mmdSceneRef.value?.setEmotion(ctx.data.name, ctx.data.intensity)
      }
    },
  ],
})

const streamingControl = useLlmStreamingControlStore()

function toStageEmotionPayload(payload: { name: string, intensity: number }): EmotionPayload | undefined {
  switch (payload.name) {
    case 'happy':
      return { name: Emotion.Happy, intensity: payload.intensity }
    case 'sad':
      return { name: Emotion.Sad, intensity: payload.intensity }
    case 'angry':
      return { name: Emotion.Angry, intensity: payload.intensity }
    case 'think':
      return { name: Emotion.Think, intensity: payload.intensity }
    case 'surprised':
      return { name: Emotion.Surprise, intensity: payload.intensity }
    case 'awkward':
      return { name: Emotion.Awkward, intensity: payload.intensity }
    case 'question':
      return { name: Emotion.Question, intensity: payload.intensity }
    case 'curious':
      return { name: Emotion.Curious, intensity: payload.intensity }
    case 'neutral':
      return { name: Emotion.Neutral, intensity: payload.intensity }
    default:
      return undefined
  }
}

chatHookCleanups.push(streamingControl.onSignal(async (signal) => {
  if (signal.type === 'act') {
    const act = normalizeActPayload(signal.payload)
    let explicitLive2DMotion = false
    let explicitVrmMotion = false

    if (stageModelRenderer.value === 'live2d') {
      if (act.motion) {
        if (await live2d.motions.execute(act.motion))
          explicitLive2DMotion = true
      }

      if (act.expression === null) {
        await live2d.expressions.resetExecution()
      }
      else if (act.expression) {
        await live2d.expressions.execute(act.expression)
      }
    }

    if (stageModelRenderer.value === 'vrm' && act.motion) {
      clearSpeechMotionWatchdog()
      const isTalkMotion = act.motion.startsWith('talk_')
      // Talk gestures follow the voice. Emotional body motions play once; the
      // face expression remains held by speechEmotionActive for the response.
      const loop = isTalkMotion && !speechMuted.value
      const played = await playVrmMotion(act.motion, {
        loop,
        repetitions: 1,
        fadeMs: 450,
      })
      explicitVrmMotion = played === true
      activeSpeechMotion.value = played && loop ? act.motion : undefined
      if (activeSpeechMotion.value) {
        // Safety cap only: speechVoicing releases the loop at response end.
        speechMotionWatchdog = setTimeout(() => {
          if (!activeSpeechMotion.value)
            return
          activeSpeechMotion.value = undefined
          vrmViewerRef.value?.stopGesture()
        }, 60000)
      }
    }

    if (act.emotion && !explicitLive2DMotion) {
      const emotion = toStageEmotionPayload(act.emotion)
      if (!emotion)
        return

      // eslint-disable-next-line no-console
      console.debug('emotion detected', emotion)
      if (speechVoicing.value || voice.activeTurns.length > 0)
        speechEmotionActive.value = true
      emotionsQueue.enqueue({
        ...emotion,
        suppressVrmBodyAnimation: explicitVrmMotion,
      })
    }
    return
  }

  if (signal.type === 'delay') {
    // eslint-disable-next-line no-console
    console.debug('delay detected', signal.seconds)
    await sleep(signal.seconds * 1000)
  }
}))

// Play special token: plugin CALL, delay, or emotion.
/** Tells an ACT token, which moves the character, from the other special tokens of a reply. */
const actToken = tokenAct()

/**
 * Plays a special token of a reply or a card of the session `sessionId`. An emotion moves only the character that this
 * stage shows, so it plays only when that character is a member of the session. A chat of another character still
 * speaks here, and its other tokens still play.
 */
function playSpecialOfSession(special: string, sessionId: string, turnId?: string) {
  const stageCharacter = selectedCharacterId.value
  if (actToken.match(special) && (!stageCharacter || !chatSession.characterMembersOf(sessionId).includes(stageCharacter)))
    return
  void playSpecialToken(special, turnId ? { turnId } : undefined)
}

async function playSpecialToken(
  special: string,
  options?: {
    turnId?: string
    intentId?: string
    streamId?: string
  },
) {
  await streamingControl.dispatchWith(special, {
    turnId: options?.turnId,
    intentId: options?.intentId,
    streamId: options?.streamId,
  })
}

const avatarTouch = useAvatarTouchStore()
// A burst of touches on the avatar becomes one notification for the character.
// The avatar already plays its own reaction, so a skipped notification still shows the touch.
const avatarTouchAggregator = createAvatarTouchAggregator({
  onSummary: (summary) => {
    // A reply in progress keeps the floor. A notification reply would play over it.
    if (voice.activeTurns.length > 0)
      return
    void avatarTouch.notifyTouch(summary).catch(error => console.error('Avatar touch notification failed', error))
  },
})
// Speech analysis connects before the user volume, so lowering it does not change mouth motion.
const speechDestination = audioContext.createGain()
speechDestination.connect(audioContext.destination)
/** Connects a renderer node, for example the VRM or MMD lip sync worklet, to the played speech. */
function connectSpeech(node: AudioNode) {
  const disconnectSpeech = voice.connectSpeechNode(node)
  const disconnectKaraoke = karaokePlayer.connectOutput(node)
  return () => {
    disconnectSpeech()
    disconnectKaraoke()
  }
}
// setTargetAtTime smooths slider drags into the gain, so volume changes do not click.
watch(speechVolume, (volume) => {
  speechDestination.gain.setTargetAtTime(volume, audioContext.currentTime, 0.05)
}, { immediate: true })
const playback = new Playback(
  new BrowserPlayback(audioContext, { destination: speechDestination }),
  { serialized: true },
)

const pendingSpecials = new Map<string, string[]>()
const startedSpeechTurns = new Set<string>()

function resetSpeakingState() {
  nowSpeaking.value = false
  mouthOpenSize.value = 0
}

// A response leaves the active turns after its playback drains, or at once
// when it is canceled or interrupted.
watch(() => voice.activeTurns, (turns) => {
  if (turns.length === 0) {
    speechVoicing.value = false
    // A cancelled or failed turn can skip its playback-end callback. Reset
    // the whole speech state so a stale count cannot leave the mouth open
    // or keep a looping emotion gesture alive.
    playingCount = 0
    pendingSpecials.clear()
    startedSpeechTurns.clear()
    releaseSpeechExpression()
    resetSpeakingState()
    if (stageModelRenderer.value === 'vrm')
      applyDanceTierExpression()
  }
})

const cards = useAiriCardStore()
/** The speech provider and model of the character of the chat that this window shows. */
const shownChatSpeech = computed(() => {
  const [characterId] = chatSession.characterMembersOf(chatSession.activeSessionId)
  if (!cards.ready || !characterId || !cards.getCard(characterId))
    return undefined

  return cards.getModules(characterId).speech
})
// The speech store loads the voice catalog of its own selection only. A reply reads the language of
// its voice from the catalog of the character's provider, so load that catalog when it is another provider.
watch([() => shownChatSpeech.value?.provider, () => shownChatSpeech.value?.model], async ([provider, model]) => {
  if (provider)
    await speechStore.loadVoicesForCharacter(provider, model || undefined)
}, { immediate: true })

const disconnectVoiceOutput = voice.connectOutput((turn) => {
  const output = {
    playback,
    onSpecial: (special: string) => {
      // ACT tokens stream with the text, well before TTS synthesis finishes.
      // Hold them until this turn's first audio starts so the gesture and the
      // voice begin together. Later tokens follow the next sentence.
      if (startedSpeechTurns.has(turn.turnId)) {
        void playSpecialToken(special, { turnId: turn.turnId })
        return
      }
      const pending = pendingSpecials.get(turn.turnId) ?? []
      pending.push(special)
      pendingSpecials.set(turn.turnId, pending)
    },
    onPlaybackStart: ({ text }: { text: string }) => {
      playingCount += 1
      nowSpeaking.value = true
      speechVoicing.value = true
      assistantCaption.value += ` ${text}`
      startedSpeechTurns.add(turn.turnId)
      const pending = pendingSpecials.get(turn.turnId)
      if (pending?.length) {
        pendingSpecials.delete(turn.turnId)
        for (const special of pending)
          void playSpecialToken(special, { turnId: turn.turnId })
      }
      try {
        postCaption({ type: 'caption-assistant', text })
        postPresent({ type: 'assistant-append', text })
      }
      catch (error) {
        console.error('Speech presentation channel failed', error)
      }
    },
    onPlaybackEnd: () => {
      playingCount = Math.max(0, playingCount - 1)
      if (playingCount === 0) {
        pendingSpecials.delete(turn.turnId)
        startedSpeechTurns.delete(turn.turnId)
        resetSpeakingState()
      }
    },
  }
  // A song is the performance: while it plays, the reply stays in the chat and
  // out of the speakers, and nothing waits in the queue behind the music.
  if (speechMuted.value || karaokePlayer.isPlaying)
    return { ...output, synthesize: async () => null }
  try {
    const [characterId] = chatSession.characterMembersOf(turn.sessionId)
    if (!characterId)
      throw new Error('The response session has no character')
    return speechStore.createOutput(turn, cards.getModules(characterId).speech, output, audioContext)
  }
  catch (error) {
    // Text replies remain available when optional speech output is not configured.
    console.error('Speech output is unavailable', error)
    return { ...output, synthesize: async () => null }
  }
}, playback)

watch(speechMuted, (muted) => {
  if (muted) {
    for (const turn of voice.activeTurns)
      voice.getSpeech(turn)?.cancel('Speech muted')
  }
})

// Only a reply that speaks drives speech and expression. Background work and scene replies never speak here.
function holdsVoice(context: { speaks?: boolean }) {
  return context.speaks ?? false
}

chatHookCleanups.push(onBeforeMessageComposed(async (_message, context) => {
  if (!holdsVoice(context))
    return
  voice.startResponse(context, { notice: context.message.role === 'user' && Boolean(context.message.notice) })
  if (context.sessionId === chatSession.activeSessionId)
    resetAssistantSpeechSurface('new-message')
}))

chatHookCleanups.push(onBeforeSend(async (_message, context) => {
  if (holdsVoice(context))
    currentMotion.value = { group: EmotionThinkMotionName }
}))

chatHookCleanups.push(onTokenLiteral(async (literal, context) => {
  if (holdsVoice(context) && !speechMuted.value)
    await voice.getSpeech(context)?.write(literal)
}))

chatHookCleanups.push(onTokenSpecial(async (special, context) => {
  if (!holdsVoice(context))
    return
  if (speechMuted.value)
    await playSpecialToken(special, { turnId: context.turnId })
  else
    voice.getSpeech(context)?.special(special)
}))

chatHookCleanups.push(onStreamEnd(async (context) => {
  void voice.finishResponse(context).catch(error => console.error('Speech response completion failed', error))
}))

chatHookCleanups.push(onAssistantResponseEnd(async (_message, context) => {
  if (!holdsVoice(context))
    return
  void voice.finishResponse(context).catch(error => console.error('Speech response completion failed', error))
}))

// A card plays an emotion and a line on the character as a reply does. The line plays as a notice: it waits for the
// reply that the character says now, and does not stop it. No chat turn holds the line, so its interruption only stops
// the playback.
chatHookCleanups.push(cardRuntime.onAct(({ sessionId, emotion, line }) => {
  const token = emotion ? `<|ACT ${JSON.stringify({ emotion: { name: emotion, intensity: 1 } })}|>` : undefined
  if (!line || speechMuted.value) {
    if (token)
      playSpecialOfSession(token, sessionId)
    return
  }
  void (async () => {
    const turn = { sessionId, turnId: nanoid() }
    voice.startResponse(turn, { notice: true, recorded: false })
    try {
      const speech = voice.getSpeech(turn)
      if (token)
        speech?.special(token)
      await speech?.write(line)
    }
    finally {
      await voice.finishResponse(turn)
    }
  })().catch(error => console.error('[card] The line of a card did not play:', errorMessageFrom(error)))
}))

// The browser can require a gesture to resume audio, including after suspension.
function resumeAudioContextOnInteraction() {
  if (audioContext.state === 'running' || audioContext.state === 'closed')
    return
  audioContext.resume().catch(() => {
    // Ignore errors - audio context will be resumed when needed
  })
}

// The listeners close over this setup scope, so a listener that outlives the
// stage keeps the whole unmounted stage alive, including its WebGL canvas.
// `useEventListener` removes them on unmount if no interaction came first.
useEventListener(['click', 'touchstart', 'keydown'], resumeAudioContextOnInteraction, { passive: true })

// NOTICE:
// DuckDB stays off until a separate layer owns it. Nothing reads it yet,
// and its WebAssembly worker kept 320-390 MB of memory in iOS Safari.
// Restore when a feature uses DuckDB.
// onMounted(async () => {
//   await getDb()
// })

watch(stageModelRenderer, (renderer) => {
  if (renderer === 'godot')
    componentState.value = 'mounted'
}, { immediate: true })

function canvasElement() {
  if (stageModelRenderer.value === 'live2d')
    return live2dSceneRef.value?.canvasElement()

  else if (stageModelRenderer.value === 'vrm')
    return vrmViewerRef.value?.canvasElement()

  else if (stageModelRenderer.value === 'spine')
    return spineSceneRef.value?.canvasElement()

  else if (stageModelRenderer.value === 'tachie')
    return tachieSceneRef.value?.canvasElement()

  else if (stageModelRenderer.value === 'mmd')
    return mmdSceneRef.value?.canvasElement()
}

function readRenderTargetRegionAtClientPoint(clientX: number, clientY: number, radius: number) {
  if (stageModelRenderer.value !== 'vrm')
    return null

  return vrmViewerRef.value?.readRenderTargetRegionAtClientPoint?.(clientX, clientY, radius) ?? null
}

async function captureCharacterFrame() {
  if (stageModelRenderer.value === 'live2d')
    return live2dSceneRef.value?.captureFrame()
  if (stageModelRenderer.value === 'vrm')
    return vrmViewerRef.value?.captureFrame()
  if (stageModelRenderer.value === 'spine')
    return spineSceneRef.value?.captureFrame()
  if (stageModelRenderer.value === 'tachie')
    return tachieSceneRef.value?.captureFrame()
  if (stageModelRenderer.value === 'mmd')
    return mmdSceneRef.value?.captureFrame()
}

onUnmounted(() => {
  beatSyncScopeDisposed = true
  if (vibeWatchdog) {
    clearInterval(vibeWatchdog)
    vibeWatchdog = undefined
  }
  clearSpeechMotionWatchdog()
  clearActExpressionTimer()
  pendingSpecials.clear()
  startedSpeechTurns.clear()
  avatarTouchAggregator.dispose()
  live2d.dispose()
  disposePlaybackStateHandler()
  chatHookCleanups.forEach(dispose => dispose?.())
  viewUpdateCleanups.forEach(dispose => dispose?.())
  disposeBeatSyncState?.()
  disposeBeatSyncVibe?.()
  disconnectVoiceOutput()
  resetSpeakingState()
  releaseSpeechPlayerRole()
  speechDestination.disconnect()
  karaokePlayer.detachStage()
})

defineExpose({
  canvasElement,
  /**
   * The frame already carries the scene: every renderer paints it into the canvas it
   * draws to, so what comes back is the whole picture.
   */
  captureFrame: captureCharacterFrame,
  readRenderTargetRegionAtClientPoint,
  setExpression: async (expression: string, intensity = 1, holdMs = 3000) => {
    if (stageModelRenderer.value === 'vrm')
      await setVrmExpression(expression, intensity, holdMs)
  },
  resetExpression: () => {
    if (stageModelRenderer.value === 'vrm')
      resetVrmExpression()
  },
  playGesture: async (name: string, options?: { loop?: boolean, fadeMs?: number, returnToIdle?: boolean }) => {
    if (stageModelRenderer.value === 'vrm') {
      return vrmViewerRef.value?.playGesture(name, options)
    }
    return false
  },
  stopGesture: (fadeMs?: number) => {
    if (stageModelRenderer.value === 'vrm') {
      vrmViewerRef.value?.stopGesture(fadeMs)
    }
  },
})
</script>

<template>
  <div relative h-full w-full @contextmenu="onStageContextMenu">
    <div relative h-full w-full>
      <Live2DScene
        v-if="stageModelRenderer === 'live2d' && showStage"
        ref="live2dSceneRef"
        v-model:state="componentState"
        :context="live2d"
        :presence="presenceBubble"
        min-w="50% <lg:full"
        h-full w-full flex-1
        :model-src="stageModelSelectedUrl"
        :model-id="stageModelSelected"
        :background-url="activeBackgroundUrl"
        :cursor-position="cursorPosition"
        :audio-context="audioContext"
        :connect-speech="connectSpeech"
        :speech-active="nowSpeaking"
        :paused="paused"
        :theme-colors-hue="themeColorsHue"
        :theme-colors-hue-dynamic="themeColorsHueDynamic"
        :live2d-shadow-enabled="live2dShadowEnabled"
        :live2d-max-fps="live2dMaxFps"
        :live2d-render-scale="live2dRenderScale"
        @error="handleStageRenderError"
        @touch="avatarTouchAggregator.record"
      />
      <ThreeScene
        v-if="stageModelRenderer === 'vrm' && showStage"
        ref="vrmViewerRef"
        v-model:state="componentState"
        :presence="presenceBubble"
        :background-url="activeBackgroundUrl"
        min-w="50% <lg:full" h-full w-full flex-1
        :model-id="stageModelSelected"
        :model-src="stageModelSelectedUrl"
        :cursor-position="cursorPosition"
        :idle-animation="vrmBaseAnimation"
        :idle-animation-speed="vrmBaseAnimationSpeed"
        :paused="paused"
        :show-axes="stageViewControlsEnabled"
        :enable-orbit-controls="props.enableOrbitControls"
        :audio-context="audioContext"
        :connect-speech="connectSpeech"
        :speech-active="speechActive"
        :attachments="vrmAttachments"
        @error="reportStageRenderError"
        @idle-animation-looped="onVrmIdleAnimationLooped"
        @vrm-interact="onVRMInteract"
        @vrm-loaded="onVrmLoaded"
      />
      <SpineScene
        v-if="stageModelRenderer === 'spine' && showStage"
        ref="spineSceneRef"
        v-model:state="componentState"
        :background-url="activeBackgroundUrl"
        min-w="50% <lg:full"
        h-full w-full flex-1
        :model-src="stageModelSelectedUrl"
        :model-id="stageModelSelected"
        :paused="paused"
        :premultiplied-alpha="spinePremultipliedAlpha"
        :default-mix-duration="spineDefaultMixDuration"
        :idle-animation-enabled="spineIdleAnimationEnabled"
        :max-fps="spineMaxFps"
        :render-scale="spineRenderScale"
        @error="reportStageRenderError"
      />
      <TachieScene
        v-if="stageModelRenderer === 'tachie' && showStage"
        ref="tachieSceneRef"
        v-model:state="componentState"
        :background-url="activeBackgroundUrl"
        min-w="50% <lg:full"
        h-full w-full flex-1
        :model-src="stageModelSelectedUrl"
        :model-id="stageModelSelected"
        :paused="paused"
        :theme-colors-hue="themeColorsHue"
        :theme-colors-hue-dynamic="themeColorsHueDynamic"
        @error="reportStageRenderError"
      />
      <MMDScene
        v-if="stageModelRenderer === 'mmd' && showStage"
        ref="mmdSceneRef"
        v-model:state="componentState"
        :background-url="activeBackgroundUrl"
        min-w="50% <lg:full"
        h-full w-full flex-1
        :model-src="stageModelSelectedUrl"
        :model-id="stageModelSelected"
        :paused="paused"
        :cursor-position="cursorPosition"
        :enable-orbit-controls="props.enableOrbitControls"
        :audio-context="audioContext"
        :connect-speech="connectSpeech"
        :speech-active="nowSpeaking"
        @error="reportStageRenderError"
      />
      <div
        v-if="stageModelRenderer === 'godot'"
        :class="[
          'h-full w-full',
          'flex items-center justify-center',
          'px-4 py-6',
        ]"
      >
        <div
          :class="[
            'w-96 max-w-full',
            'min-h-32',
            'flex items-center justify-center',
          ]"
        >
          <Callout :label="$t('stage.godot.title')">
            <p>{{ $t('stage.godot.running') }}</p>
          </Callout>
        </div>
      </div>

      <div
        v-if="props.noCharacterState && cardsReady && !activeCard && !stageRenderError"
        :class="['absolute inset-0 flex items-center justify-center p-4']"
      >
        <NoCharacterState
          :class="['rounded-2xl', 'bg-white/90 dark:bg-neutral-900/90']"
          @manage="emit('manageCharacters')"
        />
      </div>
      <!-- A temporary part: it fades in over the Stage and fades out as the model loads under it. -->
      <Transition
        enter-active-class="transition-[opacity,transform] duration-250 ease-out motion-reduce:transition-none"
        enter-from-class="opacity-0 scale-96"
        leave-active-class="transition-opacity duration-250 ease-linear motion-reduce:transition-none"
        leave-to-class="opacity-0"
      >
        <StageAvatarModelDownload
          v-if="showStageModelDownload"
          :name="activeCard?.name ?? ''"
          :progress="displayModelDownloadProgress[stageModelSelected]"
        />
      </Transition>
      <StageAvatarModelMissing
        v-if="avatarModelPrompt"
        :reason="avatarModelPrompt"
        :name="activeCard?.name ?? ''"
        @select="emit('selectAvatarModel')"
      />
      <StageRenderError
        v-if="stageRenderError"
        :error="stageRenderError"
        :renderer="stageModelRenderer === 'live2d' ? 'Live2D' : stageModelRenderer ?? 'Model'"
        :model-id="stageModelSelected"
        @retry="retryStageRenderer"
      />
    </div>
    <button
      v-if="stageModelRenderer === 'vrm' && vrmMeshNodes.length > 0"
      type="button"
      class="absolute right-2 top-2 z-20 size-8 flex items-center justify-center border border-neutral-200/80 rounded-full bg-white/80 text-neutral-600 shadow-md backdrop-blur-md dark:border-neutral-700/80 dark:bg-neutral-900/80 hover:bg-white dark:text-neutral-300 dark:hover:bg-neutral-900"
      title="Model parts"
      aria-label="Model parts"
      @click.stop="openVrmMeshMenu()"
    >
      <span class="i-solar:eye-bold-duotone text-base" aria-hidden="true" />
    </button>
    <VrmMeshRadialMenu
      :open="vrmMeshMenuOpen"
      :x="vrmMeshMenuPosition.x"
      :y="vrmMeshMenuPosition.y"
      :nodes="vrmMeshNodes"
      :attachments="vrmAttachmentMenuItems"
      @close="vrmMeshMenuOpen = false"
      @toggle="toggleVrmMeshNode"
      @toggle-attachment="toggleVrmAttachment"
      @reset="resetVrmMeshVisibility"
      @recategorize="recategorizeVrmMeshNode"
    />
  </div>
</template>
