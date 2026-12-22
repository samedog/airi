import type {
  VrmAttachmentAsset,
  VrmAttachmentBinding,
  VrmAttachmentFormat,
  VrmAttachmentTransform,
  VrmResolvedAttachment,
} from '@proj-airi/stage-shared/vrm-attachments'

import { errorMessageFrom } from '@moeru/std'
import { defineDeviceSetting, useDeviceSetting } from '@proj-airi/stage-shared/storage'
import { DEFAULT_VRM_ATTACHMENT_TRANSFORM, vrmAttachmentFormatFromFileName } from '@proj-airi/stage-shared/vrm-attachments'
import { useBroadcastChannel } from '@vueuse/core'
import { nanoid } from 'nanoid'
import { defineStore } from 'pinia'
import { prefixStorage } from 'unstorage'
import { onScopeDispose, reactive, ref, watch } from 'vue'

import { storage } from '../database/storage'
import { legacyLocalStorageValue } from '../libs/settings/legacy-local-storage'

const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024
const ATTACHMENT_CHANNEL = 'airi-vrm-attachments'

// The settings that this module reads and writes.
defineDeviceSetting('vrm', 'attachment-assets')
defineDeviceSetting('vrm', 'attachment-bindings')

// The raw keys stay `vrm-attachment:<id>` so files written by the previous localforage store remain readable.
const attachmentFiles = prefixStorage(storage, 'vrm-attachments')

function fileKey(assetId: string) {
  return `vrm-attachment:${assetId}`
}

function formatName(format: VrmAttachmentFormat) {
  return format.toUpperCase()
}

export const useVrmAttachmentsStore = defineStore('vrm-attachments', () => {
  const assets = useDeviceSetting<VrmAttachmentAsset[]>('vrm.attachment-assets', () => legacyLocalStorageValue('settings/vrm/attachment-assets', []))
  const bindingsByModel = useDeviceSetting<Record<string, VrmAttachmentBinding[]>>(
    'vrm.attachment-bindings',
    () => legacyLocalStorageValue('settings/vrm/attachment-bindings', {}),
  )
  const assetUrls = reactive<Record<string, string>>({})
  const loading = ref(false)
  const error = ref<string>()
  let hydration: Promise<void> | undefined
  const { data: incomingSnapshot, post: postSnapshot } = useBroadcastChannel<
    { assets: VrmAttachmentAsset[], bindingsByModel: Record<string, VrmAttachmentBinding[]> },
    { assets: VrmAttachmentAsset[], bindingsByModel: Record<string, VrmAttachmentBinding[]> }
  >({ name: ATTACHMENT_CHANNEL })

  function publish() {
    postSnapshot({
      assets: JSON.parse(JSON.stringify(assets.value)) as VrmAttachmentAsset[],
      bindingsByModel: JSON.parse(JSON.stringify(bindingsByModel.value)) as Record<string, VrmAttachmentBinding[]>,
    })
  }

  watch(incomingSnapshot, (snapshot) => {
    if (!snapshot)
      return
    assets.value = snapshot.assets
    bindingsByModel.value = snapshot.bindingsByModel
    void hydrateAssetUrls()
  })

  function upsertAsset(asset: VrmAttachmentAsset) {
    const index = assets.value.findIndex(candidate => candidate.id === asset.id)
    if (index === -1)
      assets.value = [...assets.value, asset]
    else
      assets.value = assets.value.map(candidate => candidate.id === asset.id ? asset : candidate)
  }

  function createAssetUrl(assetId: string, blob: Blob) {
    assetUrls[assetId] = URL.createObjectURL(blob)
  }

  async function hydrateAssetUrls() {
    if (hydration)
      return hydration

    hydration = (async () => {
      loading.value = true
      error.value = undefined
      try {
        const known = new Set(assets.value.map(asset => asset.id))
        for (const [assetId, url] of Object.entries(assetUrls)) {
          if (known.has(assetId))
            continue
          URL.revokeObjectURL(url)
          delete assetUrls[assetId]
        }
        for (const asset of assets.value) {
          if (assetUrls[asset.id])
            continue
          const blob = await attachmentFiles.getItemRaw<Blob>(fileKey(asset.id))
          if (blob)
            createAssetUrl(asset.id, blob)
        }
      }
      catch (cause) {
        error.value = errorMessageFrom(cause) ?? 'Failed to initialize attachments'
      }
      finally {
        loading.value = false
        hydration = undefined
      }
    })()

    return hydration
  }

  function initialize() {
    return hydrateAssetUrls()
  }

  watch(assets, () => {
    void hydrateAssetUrls()
  }, { deep: true, immediate: true })

  async function importAsset(file: File) {
    const format = vrmAttachmentFormatFromFileName(file.name)
    if (!format)
      throw new Error('Select a .glb or .vrm attachment.')
    if (file.size <= 0 || file.size > MAX_ATTACHMENT_BYTES)
      throw new Error('Attachment files must be between 1 byte and 100 MB.')

    const id = nanoid()
    await attachmentFiles.setItemRaw(fileKey(id), file)
    const asset: VrmAttachmentAsset = {
      id,
      name: file.name.replace(/\.(?:glb|vrm)$/i, '').trim() || file.name,
      format,
      fileName: file.name,
      byteSize: file.size,
      importedAt: Date.now(),
    }
    createAssetUrl(id, file)
    upsertAsset(asset)
    publish()
    return asset
  }

  async function removeAsset(assetId: string) {
    const url = assetUrls[assetId]
    if (url)
      URL.revokeObjectURL(url)
    delete assetUrls[assetId]
    await attachmentFiles.removeItem(fileKey(assetId))
    assets.value = assets.value.filter(asset => asset.id !== assetId)
    bindingsByModel.value = Object.fromEntries(
      Object.entries(bindingsByModel.value).map(([modelId, bindings]) => [
        modelId,
        bindings.filter(binding => binding.assetId !== assetId),
      ]),
    )
    publish()
  }

  function getBindings(modelId: string) {
    return bindingsByModel.value[modelId] ?? []
  }

  function setBindings(modelId: string, bindings: VrmAttachmentBinding[]) {
    bindingsByModel.value = {
      ...bindingsByModel.value,
      [modelId]: bindings,
    }
    publish()
  }

  function addBinding(modelId: string, assetId: string, overrides?: Partial<VrmAttachmentBinding>) {
    const binding: VrmAttachmentBinding = {
      id: nanoid(),
      assetId,
      bone: 'head',
      transform: {
        ...DEFAULT_VRM_ATTACHMENT_TRANSFORM,
        position: [...DEFAULT_VRM_ATTACHMENT_TRANSFORM.position],
        rotation: [...DEFAULT_VRM_ATTACHMENT_TRANSFORM.rotation],
      },
      visible: true,
      hideMeshIds: [],
      ...overrides,
    }
    setBindings(modelId, [...getBindings(modelId), binding])
    return binding
  }

  function updateBinding(
    modelId: string,
    bindingId: string,
    updates: Partial<Omit<VrmAttachmentBinding, 'id' | 'assetId'>>,
  ) {
    setBindings(modelId, getBindings(modelId).map(binding => binding.id === bindingId
      ? {
          ...binding,
          ...updates,
          transform: updates.transform
            ? {
                ...binding.transform,
                ...updates.transform,
                position: [...updates.transform.position],
                rotation: [...updates.transform.rotation],
              }
            : binding.transform,
        }
      : binding))
  }

  function removeBinding(modelId: string, bindingId: string) {
    setBindings(modelId, getBindings(modelId).filter(binding => binding.id !== bindingId))
  }

  function toggleBinding(modelId: string, bindingId: string) {
    const binding = getBindings(modelId).find(candidate => candidate.id === bindingId)
    if (binding)
      updateBinding(modelId, bindingId, { visible: !binding.visible })
  }

  function setBindingTransform(modelId: string, bindingId: string, transform: VrmAttachmentTransform) {
    updateBinding(modelId, bindingId, { transform })
  }

  function resolveAttachments(modelId: string, includeHidden = true): VrmResolvedAttachment[] {
    return getBindings(modelId).flatMap((binding) => {
      if (!includeHidden && !binding.visible)
        return []
      const asset = assets.value.find(candidate => candidate.id === binding.assetId)
      const url = assetUrls[binding.assetId]
      if (!asset || !url)
        return []
      return [{
        ...binding,
        name: asset.name,
        format: asset.format,
        url,
      }]
    })
  }

  onScopeDispose(() => {
    for (const url of Object.values(assetUrls))
      URL.revokeObjectURL(url)
  })

  return {
    assets,
    bindingsByModel,
    assetUrls,
    loading,
    error,
    formatName,
    initialize,
    importAsset,
    removeAsset,
    getBindings,
    setBindings,
    addBinding,
    updateBinding,
    removeBinding,
    toggleBinding,
    setBindingTransform,
    resolveAttachments,
  }
})
