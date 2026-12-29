import type { Agent, ArtifactTarget, Note } from './shared'
import type { DraftImage } from './Media'

export type InspectorMode = 'preview' | 'source'
export type InspectorItem =
  | { kind: 'message'; id: number; ids?: number[]; mode?: InspectorMode }
  | { kind: 'artifact'; target: ArtifactTarget; mode?: InspectorMode }

export type ScrollPosition = { stickyBottom: boolean; scrollTop: number }
export type DraftSegment =
  | { type: 'text'; text: string }
  | { type: 'mention'; target: 'all' | Agent }
export type QuestionDraftPick = { choice: number; text: string }

export type RoomWorkspaceState = {
  updatedAt?: number
  filter?: 'all' | 'mine'
  queued?: Note[]
  inspectorStack?: InspectorItem[]
  inspectorExpanded?: boolean
  splitRatio?: number
  scroll?: ScrollPosition
  draft?: DraftSegment[]
  questionDrafts?: Record<string, QuestionDraftPick[]>
  pinDrawerCollapsed?: boolean
}

const WORKSPACE_KEY = 'studiowire.workspace.v1'
const MAX_WORKSPACES = 60
const DRAFT_DB = 'studiowire.workspace.v1'
const DRAFT_STORE = 'draftImages'
const draftImagesMemory = new Map<string, DraftImage[]>()

function compositeKey(backendId: string, roomId: string) {
  return `${backendId}:${roomId}`
}

function readStore(): Record<string, RoomWorkspaceState> {
  if (typeof localStorage === 'undefined') return {}
  try {
    const raw = JSON.parse(localStorage.getItem(WORKSPACE_KEY) || '{}')
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    return raw as Record<string, RoomWorkspaceState>
  } catch {
    return {}
  }
}

function writeStore(store: Record<string, RoomWorkspaceState>) {
  if (typeof localStorage === 'undefined') return
  const keys = Object.keys(store)
  for (let i = 0; i < Math.max(0, keys.length - MAX_WORKSPACES); i++) delete store[keys[i]]
  while (Object.keys(store).length > 0) {
    try {
      localStorage.setItem(WORKSPACE_KEY, JSON.stringify(store))
      return
    } catch {
      // Quota exceeded: evict the least-recently-written room and retry.
      const oldest = Object.keys(store)[0]
      if (!oldest) return
      delete store[oldest]
    }
  }
}

export function loadWorkspace(backendId: string, roomId: string): RoomWorkspaceState | undefined {
  const store = readStore()
  const key = compositeKey(backendId, roomId)
  const entry = store[key]
  if (!entry) return undefined
  // Touch for LRU ordering.
  delete store[key]
  store[key] = entry
  writeStore(store)
  return entry
}

function mutateWorkspace(
  backendId: string,
  roomId: string,
  mutate: (entry: RoomWorkspaceState) => void,
) {
  const store = readStore()
  const key = compositeKey(backendId, roomId)
  const entry = { ...(store[key] || {}) }
  mutate(entry)
  entry.updatedAt = Date.now()
  delete store[key]
  store[key] = entry
  writeStore(store)
}

function sanitizeInspectorStack(stack?: InspectorItem[]): InspectorItem[] | undefined {
  if (!Array.isArray(stack)) return undefined
  return stack.map((item) =>
    item.kind === 'message'
      ? { kind: 'message', id: item.id, ...(item.mode ? { mode: item.mode } : {}) }
      : item,
  )
}

export function patchWorkspace(
  backendId: string,
  roomId: string,
  patch: Partial<RoomWorkspaceState>,
) {
  const normalized =
    'inspectorStack' in patch
      ? { ...patch, inspectorStack: sanitizeInspectorStack(patch.inspectorStack) }
      : patch
  mutateWorkspace(backendId, roomId, (entry) => Object.assign(entry, normalized))
}

export function clearWorkspace(backendId: string, roomId: string) {
  const store = readStore()
  delete store[compositeKey(backendId, roomId)]
  writeStore(store)
  draftImagesMemory.delete(compositeKey(backendId, roomId))
  void idbDelete(compositeKey(backendId, roomId))
}

export function clearBackendWorkspace(backendId: string) {
  const store = readStore()
  const prefix = backendId + ':'
  for (const key of Object.keys(store)) {
    if (key.startsWith(prefix)) delete store[key]
  }
  writeStore(store)
  for (const key of Array.from(draftImagesMemory.keys())) {
    if (key.startsWith(prefix)) draftImagesMemory.delete(key)
  }
  void idbDeletePrefix(prefix)
}

export function loadDraftSegments(backendId: string, roomId: string): DraftSegment[] | undefined {
  const draft = loadWorkspace(backendId, roomId)?.draft
  if (!Array.isArray(draft)) return undefined
  const clean: DraftSegment[] = []
  for (const segment of draft) {
    if (!segment || typeof segment !== 'object') continue
    if (segment.type === 'text' && typeof segment.text === 'string') {
      if (segment.text) clean.push({ type: 'text', text: segment.text })
    } else if (
      segment.type === 'mention' &&
      (segment.target === 'all' || segment.target === 'codex' || segment.target === 'antigravity' || segment.target === 'dsh')
    ) {
      clean.push({ type: 'mention', target: segment.target })
    }
  }
  return clean
}

export function saveDraftSegments(backendId: string, roomId: string, segments: DraftSegment[]) {
  mutateWorkspace(backendId, roomId, (entry) => {
    if (segments.length) entry.draft = segments
    else delete entry.draft
  })
}

export function clearDraftSegments(backendId: string, roomId: string) {
  mutateWorkspace(backendId, roomId, (entry) => {
    delete entry.draft
  })
}

export function loadQuestionDrafts(
  backendId: string,
  roomId: string,
): Record<string, QuestionDraftPick[]> {
  const drafts = loadWorkspace(backendId, roomId)?.questionDrafts
  if (!drafts || typeof drafts !== 'object' || Array.isArray(drafts)) return {}
  return drafts
}

export function saveQuestionDrafts(
  backendId: string,
  roomId: string,
  drafts: Record<string, QuestionDraftPick[]>,
) {
  mutateWorkspace(backendId, roomId, (entry) => {
    if (Object.keys(drafts).length) entry.questionDrafts = drafts
    else delete entry.questionDrafts
  })
}

export function loadPinDrawerCollapsed(backendId: string, roomId: string): boolean {
  return loadWorkspace(backendId, roomId)?.pinDrawerCollapsed === true
}

export function savePinDrawerCollapsed(backendId: string, roomId: string, collapsed: boolean) {
  mutateWorkspace(backendId, roomId, (entry) => {
    if (collapsed) entry.pinDrawerCollapsed = true
    else delete entry.pinDrawerCollapsed
  })
}

function openDraftDB(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DRAFT_DB, 1)
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(DRAFT_STORE))
          request.result.createObjectStore(DRAFT_STORE)
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => resolve(null)
      request.onblocked = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function idbWrite(key: string, value: DraftImage[] | null): Promise<void> {
  const db = await openDraftDB()
  if (!db) return
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(DRAFT_STORE, 'readwrite')
      if (value?.length) tx.objectStore(DRAFT_STORE).put(value, key)
      else tx.objectStore(DRAFT_STORE).delete(key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    })
  } finally {
    db.close()
  }
}

async function idbDelete(key: string): Promise<void> {
  await idbWrite(key, null)
}

async function idbDeletePrefix(prefix: string): Promise<void> {
  const db = await openDraftDB()
  if (!db) return
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(DRAFT_STORE, 'readwrite')
      const store = tx.objectStore(DRAFT_STORE)
      const request = store.openCursor()
      request.onsuccess = () => {
        const cursor = request.result
        if (cursor) {
          if (String(cursor.key).startsWith(prefix)) cursor.delete()
          cursor.continue()
        }
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    })
  } finally {
    db.close()
  }
}

async function idbRead(key: string): Promise<DraftImage[] | undefined> {
  const db = await openDraftDB()
  if (!db) return undefined
  try {
    return await new Promise<DraftImage[] | undefined>((resolve) => {
      const tx = db.transaction(DRAFT_STORE, 'readonly')
      const request = tx.objectStore(DRAFT_STORE).get(key)
      request.onsuccess = () => resolve(request.result as DraftImage[] | undefined)
      request.onerror = () => resolve(undefined)
      tx.onabort = () => resolve(undefined)
    })
  } finally {
    db.close()
  }
}

function cloneDraftImages(images: DraftImage[]): DraftImage[] {
  return images.map((image) => ({
    ...image,
    compressing: false,
    progress: undefined,
  }))
}

export function cacheDraftImages(backendId: string, roomId: string, images: DraftImage[]) {
  const key = compositeKey(backendId, roomId)
  draftImagesMemory.set(key, images.slice())
  if (images.some((img) => img.compressing)) return
  void idbWrite(key, images.length ? images : null)
}

export async function loadDraftImages(backendId: string, roomId: string): Promise<DraftImage[]> {
  const key = compositeKey(backendId, roomId)
  if (draftImagesMemory.has(key)) return cloneDraftImages(draftImagesMemory.get(key) || [])
  const stored = await idbRead(key)
  // A confirmed clear or newer draft takes precedence over an older IndexedDB read.
  const current = draftImagesMemory.get(key)
  if (current) return cloneDraftImages(current)
  if (!stored?.length) {
    draftImagesMemory.set(key, [])
    return []
  }
  const restored = stored.map((item) => {
    const preview = item.preview as unknown as Blob
    return {
      ...item,
      preview:
        preview instanceof File
          ? preview
          : new File([preview], item.name || 'attachment', { type: preview?.type || '' }),
    }
  })
  draftImagesMemory.set(key, restored)
  return cloneDraftImages(restored)
}

export function clearDraftImages(backendId: string, roomId: string) {
  const key = compositeKey(backendId, roomId)
  draftImagesMemory.set(key, [])
  void idbDelete(key)
}
