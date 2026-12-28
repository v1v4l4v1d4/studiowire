import { createContext, useContext, useEffect, useState } from 'react'
import { Music, Play } from 'lucide-react'
import { t } from './i18n'
import { apiBlob, type AttachmentKind, type Backend, type ImageAttachment } from './shared'

// Owned by one signed-in App instance. Never store private media in a shared
// browser cache. Include direct-node credentials in the in-memory scope only.
type CachedEntry = { blob: Blob; url: string }

export class ImageCache {
  private entries = new Map<string, CachedEntry>()
  private pending = new Map<string, Promise<CachedEntry>>()
  private size = 0
  private available = 4
  private waiting: (() => void)[] = []

  private keyFor(backend: Backend, path: string) {
    return JSON.stringify([backend.id, backend.url, backend.key, path])
  }

  // Keep node workers free for chat. A tapped original goes ahead of the backlog.
  private async download(backend: Backend, path: string) {
    if (this.available) this.available--
    else
      await new Promise<void>((resolve) => {
        if (path.endsWith('?thumb=1') || path.endsWith('&thumb=1')) this.waiting.push(resolve)
        else this.waiting.unshift(resolve)
      })
    try {
      return await apiBlob(backend, path)
    } finally {
      const next = this.waiting.shift()
      if (next) next()
      else this.available++
    }
  }

  private getEntry(backend: Backend, path: string): CachedEntry | undefined {
    const key = this.keyFor(backend, path)
    const hit = this.entries.get(key)
    if (hit) {
      this.entries.delete(key)
      this.entries.set(key, hit)
    }
    return hit
  }

  peekUrl(backend: Backend, path: string): string | undefined {
    return this.getEntry(backend, path)?.url
  }

  private loadEntry(backend: Backend, path: string): Promise<CachedEntry> {
    const hit = this.getEntry(backend, path)
    if (hit) return Promise.resolve(hit)
    const key = this.keyFor(backend, path)
    const pending = this.pending.get(key)
    if (pending) return pending
    const request = this.download(backend, path)
      .then((blob) => {
        const entry: CachedEntry = { blob, url: URL.createObjectURL(blob) }
        this.entries.set(key, entry)
        this.size += blob.size
        while (this.size > 24 * 1024 * 1024 || this.entries.size > 512) {
          const [oldest, item] = this.entries.entries().next().value!
          this.entries.delete(oldest)
          this.size -= item.blob.size
          URL.revokeObjectURL(item.url)
        }
        return entry
      })
      .finally(() => this.pending.delete(key))
    this.pending.set(key, request)
    return request
  }

  load(backend: Backend, path: string): Promise<Blob> {
    return this.loadEntry(backend, path).then((entry) => entry.blob)
  }

  loadUrl(backend: Backend, path: string): Promise<string> {
    return this.loadEntry(backend, path).then((entry) => entry.url)
  }
}

export const MediaContext = createContext<ImageCache | null>(null)

const IMAGE_MIME_SET = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const IMAGE_EXT_SET = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])
const DECODABLE_IMAGE_MIME_SET = new Set(['image/bmp', 'image/heic', 'image/heif'])
const DECODABLE_IMAGE_EXT_SET = new Set(['.bmp', '.heic', '.heif'])
const VIDEO_MIME_SET = new Set(['video/mp4', 'video/webm', 'video/quicktime', 'video/x-m4v'])
const VIDEO_EXT_SET = new Set(['.mp4', '.webm', '.mov', '.m4v'])
const AUDIO_MIME_SET = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/x-m4a',
  'audio/m4a',
  'audio/aac',
  'audio/aacp',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/ogg',
  'audio/opus',
  'audio/flac',
  'audio/x-flac',
  'audio/amr',
  'audio/webm',
])
const AUDIO_EXT_SET = new Set([
  '.mp3',
  '.m4a',
  '.aac',
  '.wav',
  '.ogg',
  '.oga',
  '.opus',
  '.flac',
  '.amr',
  '.weba',
])
const DOC_EXT_SET = new Set([
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.rtf',
  '.epub',
  '.odt',
  '.ods',
  '.odp',
  '.md',
  '.markdown',
  '.mdx',
  '.txt',
  '.log',
  '.rst',
  '.adoc',
  '.org',
  '.csv',
  '.tsv',
  '.json',
  '.jsonl',
  '.ndjson',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.cfg',
  '.conf',
  '.properties',
  '.xml',
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.less',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.vue',
  '.svelte',
  '.go',
  '.py',
  '.kt',
  '.kts',
  '.java',
  '.rs',
  '.c',
  '.h',
  '.cpp',
  '.hpp',
  '.cc',
  '.swift',
  '.rb',
  '.php',
  '.sh',
  '.bash',
  '.zsh',
  '.sql',
  '.graphql',
  '.proto',
  '.gradle',
])
const BARE_TEXT_NAMES = new Set(['makefile', 'dockerfile', 'readme', 'license', 'procfile'])

export const FILE_INPUT_ACCEPT = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'audio/*',
  ...Array.from(VIDEO_EXT_SET),
  ...Array.from(AUDIO_EXT_SET),
  ...Array.from(DOC_EXT_SET),
].join(',')

export const MAX_ATTACHMENTS = 9
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
export const MAX_IMAGE_SOURCE_BYTES = 32 * 1024 * 1024
export const MAX_DOC_BYTES = 10 * 1024 * 1024
export const MAX_AUDIO_BYTES = 20 * 1024 * 1024
export const MAX_VIDEO_UPLOAD_BYTES = 20 * 1024 * 1024
const IMAGE_COMPRESS_SKIP_BYTES = 360 * 1024
const IMAGE_MAX_LONG_EDGE = 2048
const IMAGE_LONG_ASPECT_THRESHOLD = 2.5
const IMAGE_LONG_MAX_SHORT_EDGE = 1440
const IMAGE_LONG_MAX_EDGE = 8192
const IMAGE_LONG_MAX_PIXELS = 8_000_000
const VIDEO_COMPRESS_SKIP_BYTES = 1.5 * 1024 * 1024
const VIDEO_MAX_LONG_EDGE = 1280
const VIDEO_MAX_SHORT_EDGE = 720

function lowerExt(name: string): string {
  const clean = name.trim().split(/[?#]/)[0]
  const base = clean.split(/[\\/]/).pop() || ''
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot).toLowerCase() : ''
}

export function attachmentKind(
  att: Pick<ImageAttachment, 'kind' | 'id' | 'name' | 'preview'>,
): AttachmentKind {
  if (
    att.kind === 'image' ||
    att.kind === 'video' ||
    att.kind === 'audio' ||
    att.kind === 'document'
  )
    return att.kind
  const mime = att.preview?.type?.toLowerCase() || ''
  if (IMAGE_MIME_SET.has(mime) || DECODABLE_IMAGE_MIME_SET.has(mime)) return 'image'
  if (AUDIO_MIME_SET.has(mime) || mime.startsWith('audio/')) return 'audio'
  if (VIDEO_MIME_SET.has(mime)) return 'video'
  const idExt = lowerExt(att.id || '')
  if (IMAGE_EXT_SET.has(idExt)) return 'image'
  if (AUDIO_EXT_SET.has(idExt)) return 'audio'
  if (VIDEO_EXT_SET.has(idExt)) return 'video'
  if (idExt && DOC_EXT_SET.has(idExt)) return 'document'
  const nameExt = lowerExt(att.name || '')
  if (IMAGE_EXT_SET.has(nameExt) || DECODABLE_IMAGE_EXT_SET.has(nameExt)) return 'image'
  if (AUDIO_EXT_SET.has(nameExt)) return 'audio'
  if (VIDEO_EXT_SET.has(nameExt)) return 'video'
  return 'document'
}

export function classifySelectedFile(file: File): AttachmentKind | null {
  const mime = (file.type || '').toLowerCase()
  const ext = lowerExt(file.name || '')
  if (
    IMAGE_MIME_SET.has(mime) ||
    DECODABLE_IMAGE_MIME_SET.has(mime) ||
    (!mime && (IMAGE_EXT_SET.has(ext) || DECODABLE_IMAGE_EXT_SET.has(ext)))
  ) {
    return 'image'
  }
  if (AUDIO_MIME_SET.has(mime) || AUDIO_EXT_SET.has(ext)) return 'audio'
  if (VIDEO_MIME_SET.has(mime) || VIDEO_EXT_SET.has(ext)) return 'video'
  if (
    DOC_EXT_SET.has(ext) ||
    mime.startsWith('text/') ||
    mime === 'application/pdf' ||
    mime === 'application/json' ||
    mime === 'application/xml' ||
    BARE_TEXT_NAMES.has((file.name || '').trim().toLowerCase())
  ) {
    return 'document'
  }
  return null
}

function attachmentBadge(name: string, id?: string, kind?: AttachmentKind): {
  tag: string
  tone: string
} {
  const ext = (lowerExt(name) || lowerExt(id || '')).replace(/^\./, '').toUpperCase()
  if (kind === 'video') {
    return { tag: ext && ext.length <= 4 ? ext : 'MP4', tone: 'video' }
  }
  if (kind === 'audio') {
    return { tag: ext && ext.length <= 4 ? ext : 'MP3', tone: 'audio' }
  }
  switch (ext) {
    case 'PDF':
      return { tag: 'PDF', tone: 'pdf' }
    case 'MD':
    case 'MARKDOWN':
    case 'MDX':
      return { tag: 'MD', tone: 'md' }
    case 'HTML':
    case 'HTM':
      return { tag: 'HTML', tone: 'html' }
    case 'JSON':
    case 'JSONL':
    case 'NDJSON':
    case 'YAML':
    case 'YML':
    case 'TOML':
    case 'XML':
      return { tag: ext.length <= 4 ? ext : 'DATA', tone: 'data' }
    case 'CSV':
    case 'TSV':
    case 'XLS':
    case 'XLSX':
    case 'ODS':
      return { tag: ext === 'XLSX' ? 'XLS' : ext, tone: 'sheet' }
    case 'DOC':
    case 'DOCX':
    case 'ODT':
    case 'RTF':
    case 'EPUB':
      return { tag: ext === 'DOCX' ? 'DOC' : ext, tone: 'doc' }
    case 'PPT':
    case 'PPTX':
    case 'ODP':
      return { tag: 'PPT', tone: 'html' }
    case 'GO':
    case 'PY':
    case 'TS':
    case 'TSX':
    case 'JS':
    case 'JSX':
    case 'KT':
    case 'JAVA':
    case 'RS':
    case 'SH':
    case 'SQL':
    case 'CSS':
    case 'SCSS':
    case 'C':
    case 'CPP':
    case 'H':
    case 'HPP':
    case 'SWIFT':
    case 'RB':
    case 'PHP':
    case 'VUE':
      return { tag: ext, tone: 'code' }
    case 'TXT':
    case 'LOG':
      return { tag: ext, tone: 'txt' }
    default:
      return { tag: ext && ext.length <= 4 ? ext : 'DOC', tone: 'txt' }
  }
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}

function evenDim(value: number): number {
  const rounded = Math.max(2, Math.round(value))
  return rounded % 2 === 0 ? rounded : rounded - 1
}

function computeTargetDimensions(srcW: number, srcH: number): { width: number; height: number } {
  const w = Math.max(2, srcW || 640)
  const h = Math.max(2, srcH || 360)
  const longEdge = Math.max(w, h)
  const shortEdge = Math.min(w, h)
  const scale = Math.min(
    1,
    VIDEO_MAX_LONG_EDGE / longEdge,
    VIDEO_MAX_SHORT_EDGE / shortEdge,
  )
  return {
    width: evenDim(w * scale),
    height: evenDim(h * scale),
  }
}

function pickRecorderMime(): { mimeType: string; ext: string; fileType: string } | null {
  if (typeof MediaRecorder === 'undefined') return null
  const candidates: { mimeType: string; ext: string; fileType: string }[] = [
    { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', ext: '.mp4', fileType: 'video/mp4' },
    { mimeType: 'video/mp4;codecs=avc1', ext: '.mp4', fileType: 'video/mp4' },
    { mimeType: 'video/mp4', ext: '.mp4', fileType: 'video/mp4' },
    { mimeType: 'video/webm;codecs=vp9,opus', ext: '.webm', fileType: 'video/webm' },
    { mimeType: 'video/webm;codecs=vp8,opus', ext: '.webm', fileType: 'video/webm' },
    { mimeType: 'video/webm', ext: '.webm', fileType: 'video/webm' },
  ]
  for (const c of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(c.mimeType)) return c
    } catch {}
  }
  return null
}

function replaceExtension(name: string, nextExt: string): string {
  const trimmed = name.trim() || 'file' + nextExt
  const dot = trimmed.lastIndexOf('.')
  return (dot > 0 ? trimmed.slice(0, dot) : trimmed) + nextExt
}

function isAnimatedWebpHeader(head: Uint8Array): boolean {
  if (head.length < 21) return false
  const riff =
    head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46 &&
    head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50
  if (!riff) return false
  const chunk = String.fromCharCode(head[12], head[13], head[14], head[15])
  if (chunk === 'VP8X' && (head[20] & 0x02) !== 0) return true
  for (let i = 12; i + 4 <= head.length; i++) {
    if (
      head[i] === 0x41 &&
      head[i + 1] === 0x4e &&
      head[i + 2] === 0x49 &&
      head[i + 3] === 0x4d
    ) {
      return true
    }
  }
  return false
}

export function computeImageTargetDimensions(
  srcW: number,
  srcH: number,
): { width: number; height: number } {
  const w = Math.max(1, Math.round(srcW || 1))
  const h = Math.max(1, Math.round(srcH || 1))
  const longEdge = Math.max(w, h)
  const shortEdge = Math.min(w, h)
  const aspect = longEdge / Math.max(1, shortEdge)
  let scale = 1
  if (aspect <= IMAGE_LONG_ASPECT_THRESHOLD) {
    scale = Math.min(1, IMAGE_MAX_LONG_EDGE / longEdge)
  } else {
    scale = Math.min(
      1,
      IMAGE_LONG_MAX_SHORT_EDGE / shortEdge,
      IMAGE_LONG_MAX_EDGE / longEdge,
      Math.sqrt(IMAGE_LONG_MAX_PIXELS / (w * h)),
    )
  }
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  }
}

function canvasHasTransparency(ctx: CanvasRenderingContext2D, width: number, height: number): boolean {
  try {
    const data = ctx.getImageData(0, 0, width, height).data
    const totalPixels = width * height
    const stride = Math.max(1, Math.floor(totalPixels / 16384))
    for (let idx = 0; idx < totalPixels; idx += stride) {
      if (data[idx * 4 + 3] < 250) return true
    }
    const corners = [0, width - 1, (height - 1) * width, totalPixels - 1]
    for (const c of corners) {
      if (c >= 0 && c < totalPixels && data[c * 4 + 3] < 250) return true
    }
  } catch {}
  return false
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality?: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), mimeType, quality)
    } catch {
      resolve(null)
    }
  })
}

export async function prepareImageAttachment(
  file: File,
  signal: AbortSignal,
): Promise<{ file: File; name: string }> {
  const mime = (file.type || '').toLowerCase()
  const ext = lowerExt(file.name)
  const isSupportedDirect = IMAGE_MIME_SET.has(mime) || (!mime && IMAGE_EXT_SET.has(ext))

  if (file.size > MAX_IMAGE_SOURCE_BYTES) throw new Error(t('image_size'))

  // Never rasterize GIFs so animations stay intact.
  if (mime === 'image/gif' || ext === '.gif') {
    if (file.size > MAX_IMAGE_BYTES) throw new Error(t('image_size'))
    return { file, name: file.name || 'image.gif' }
  }

  // Keep animated WebP untouched as well.
  if (mime === 'image/webp' || ext === '.webp') {
    try {
      const head = new Uint8Array(await file.slice(0, 64).arrayBuffer())
      if (isAnimatedWebpHeader(head)) {
        if (file.size > MAX_IMAGE_BYTES) throw new Error(t('image_size'))
        return { file, name: file.name || 'image.webp' }
      }
    } catch {}
  }

  if (signal.aborted) throw new DOMException('Aborted', 'AbortError')

  let bitmap: ImageBitmap | null = null
  let fallbackImg: HTMLImageElement | null = null
  let objUrl = ''

  try {
    if (typeof createImageBitmap === 'function') {
      try {
        bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
      } catch {
        bitmap = null
      }
    }
    if (!bitmap) {
      objUrl = URL.createObjectURL(file)
      fallbackImg = await new Promise<HTMLImageElement | null>((resolve) => {
        const img = new Image()
        const timer = setTimeout(() => resolve(null), 4000)
        img.onload = () => {
          clearTimeout(timer)
          resolve(img)
        }
        img.onerror = () => {
          clearTimeout(timer)
          resolve(null)
        }
        img.src = objUrl
      })
    }

    if (signal.aborted) throw new DOMException('Aborted', 'AbortError')

    const srcW = bitmap ? bitmap.width : fallbackImg?.naturalWidth || 0
    const srcH = bitmap ? bitmap.height : fallbackImg?.naturalHeight || 0
    const source = bitmap || fallbackImg
    if (!source || !srcW || !srcH) {
      if (!isSupportedDirect) throw new Error(t('image_types'))
      if (file.size > MAX_IMAGE_BYTES) throw new Error(t('image_size'))
      return { file, name: file.name || 'image.png' }
    }

    const { width, height } = computeImageTargetDimensions(srcW, srcH)
    const needsResize = width < srcW || height < srcH
    if (!needsResize && isSupportedDirect && file.size <= IMAGE_COMPRESS_SKIP_BYTES) {
      return { file, name: file.name || 'image.jpg' }
    }

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      if (!isSupportedDirect) throw new Error(t('image_types'))
      if (file.size > MAX_IMAGE_BYTES) throw new Error(t('image_size'))
      return { file, name: file.name || 'image.png' }
    }
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(source, 0, 0, width, height)

    const mayHaveAlpha =
      mime === 'image/png' || mime === 'image/webp' || ext === '.png' || ext === '.webp'
    const hasAlpha = mayHaveAlpha && canvasHasTransparency(ctx, width, height)

    let outBlob: Blob | null = null
    let outExt = '.jpg'
    let outMime = 'image/jpeg'

    if (hasAlpha) {
      outBlob = await canvasToBlob(canvas, 'image/webp', 0.86)
      if (outBlob && outBlob.type === 'image/webp') {
        outExt = '.webp'
        outMime = 'image/webp'
      } else {
        outBlob = await canvasToBlob(canvas, 'image/png')
        outExt = '.png'
        outMime = 'image/png'
      }
    } else {
      const opaqueCanvas = document.createElement('canvas')
      opaqueCanvas.width = width
      opaqueCanvas.height = height
      const octx = opaqueCanvas.getContext('2d')
      if (octx) {
        octx.fillStyle = '#ffffff'
        octx.fillRect(0, 0, width, height)
        octx.drawImage(canvas, 0, 0)
        outBlob = await canvasToBlob(opaqueCanvas, 'image/jpeg', 0.85)
        if (outBlob && outBlob.size > MAX_IMAGE_BYTES) {
          outBlob = await canvasToBlob(opaqueCanvas, 'image/jpeg', 0.72)
        }
      } else {
        outBlob = await canvasToBlob(canvas, 'image/jpeg', 0.85)
      }
      outExt = '.jpg'
      outMime = 'image/jpeg'
    }

    if (signal.aborted) throw new DOMException('Aborted', 'AbortError')

    if (!outBlob || outBlob.size === 0) {
      if (!isSupportedDirect) throw new Error(t('image_types'))
      if (file.size > MAX_IMAGE_BYTES) throw new Error(t('image_size'))
      return { file, name: file.name || 'image.png' }
    }

    if (
      isSupportedDirect &&
      !needsResize &&
      file.size <= MAX_IMAGE_BYTES &&
      outBlob.size >= file.size * 0.95
    ) {
      return { file, name: file.name || 'image' + (ext || outExt) }
    }

    if (outBlob.size > MAX_IMAGE_BYTES) {
      if (isSupportedDirect && file.size <= MAX_IMAGE_BYTES) {
        return { file, name: file.name || 'image' + (ext || outExt) }
      }
      throw new Error(t('image_size'))
    }

    const nextName = replaceExtension(file.name || 'image', outExt)
    return {
      file: new File([outBlob], nextName, { type: outMime }),
      name: nextName,
    }
  } finally {
    try {
      bitmap?.close()
    } catch {}
    if (objUrl) URL.revokeObjectURL(objUrl)
  }
}

function capturePosterFrame(video: HTMLVideoElement): string | undefined {
  try {
    const vw = video.videoWidth
    const vh = video.videoHeight
    if (!vw || !vh) return undefined
    const edge = 160
    const canvas = document.createElement('canvas')
    canvas.width = edge
    canvas.height = edge
    const ctx = canvas.getContext('2d')
    if (!ctx) return undefined
    const scale = Math.max(edge / vw, edge / vh)
    const dw = vw * scale
    const dh = vh * scale
    ctx.drawImage(video, (edge - dw) / 2, (edge - dh) / 2, dw, dh)
    return canvas.toDataURL('image/jpeg', 0.82)
  } catch {
    return undefined
  }
}

export async function prepareVideoAttachment(
  file: File,
  signal: AbortSignal,
  onUpdate: (patch: { posterUrl?: string; progress?: number }) => void,
): Promise<{ file: File; name: string; posterUrl?: string }> {
  const srcUrl = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.preload = 'auto'
  video.playsInline = true
  video.muted = true
  video.src = srcUrl

  let audioCtx: AudioContext | null = null
  let recorder: MediaRecorder | null = null
  let combinedStream: MediaStream | null = null
  let drawTimer: ReturnType<typeof setInterval> | null = null

  const cleanup = () => {
    if (drawTimer) {
      clearInterval(drawTimer)
      drawTimer = null
    }
    try {
      video.pause()
      video.removeAttribute('src')
      video.load()
    } catch {}
    try {
      if (recorder && recorder.state !== 'inactive') recorder.stop()
    } catch {}
    if (combinedStream) {
      for (const track of combinedStream.getTracks()) {
        try {
          track.stop()
        } catch {}
      }
      combinedStream = null
    }
    if (audioCtx) {
      void audioCtx.close().catch(() => {})
      audioCtx = null
    }
    URL.revokeObjectURL(srcUrl)
  }

  if (signal.aborted) {
    cleanup()
    throw new DOMException('Aborted', 'AbortError')
  }

  try {
    const decodeOk = await new Promise<boolean>((resolve) => {
      const timeout = setTimeout(() => resolve(false), 4500)
      video.onloadeddata = () => {
        clearTimeout(timeout)
        resolve(true)
      }
      video.onloadedmetadata = () => {
        if (video.readyState >= 2) {
          clearTimeout(timeout)
          resolve(true)
        }
      }
      video.onerror = () => {
        clearTimeout(timeout)
        resolve(false)
      }
    })

    if (signal.aborted) throw new DOMException('Aborted', 'AbortError')

    if (!decodeOk || !video.videoWidth || !video.videoHeight) {
      // Browser cannot decode this container locally; upload as-is if within the 20 MB cap.
      if (file.size > MAX_VIDEO_UPLOAD_BYTES) throw new Error(t('video_size'))
      return { file, name: file.name || 'video.mp4' }
    }

    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0
    if (duration > 0.08) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 450)
        video.onseeked = () => {
          clearTimeout(timer)
          resolve()
        }
        try {
          video.currentTime = Math.min(0.15, duration * 0.1)
        } catch {
          clearTimeout(timer)
          resolve()
        }
      })
    }
    const posterUrl = capturePosterFrame(video)
    if (posterUrl) onUpdate({ posterUrl, progress: 5 })

    const ext = lowerExt(file.name)
    const maxEdge = Math.max(video.videoWidth, video.videoHeight)
    const minEdge = Math.min(video.videoWidth, video.videoHeight)
    const needsResize = maxEdge > VIDEO_MAX_LONG_EDGE || minEdge > VIDEO_MAX_SHORT_EDGE
    const alreadyCompact =
      file.size <= VIDEO_COMPRESS_SKIP_BYTES &&
      !needsResize &&
      (ext === '.mp4' || ext === '.webm')

    const chosen = pickRecorderMime()
    const canvasProto = HTMLCanvasElement.prototype as HTMLCanvasElement & {
      captureStream?: (frameRate?: number) => MediaStream
    }
    if (alreadyCompact || !chosen || typeof canvasProto.captureStream !== 'function') {
      if (file.size > MAX_VIDEO_UPLOAD_BYTES) throw new Error(t('video_size'))
      return { file, name: file.name || 'video.mp4', posterUrl }
    }

    // Rewind to start before transcoding.
    if (video.currentTime > 0) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 450)
        video.onseeked = () => {
          clearTimeout(timer)
          resolve()
        }
        try {
          video.currentTime = 0
        } catch {
          clearTimeout(timer)
          resolve()
        }
      })
    }

    const { width, height } = computeTargetDimensions(video.videoWidth, video.videoHeight)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      if (file.size > MAX_VIDEO_UPLOAD_BYTES) throw new Error(t('video_size'))
      return { file, name: file.name || 'video.mp4', posterUrl }
    }
    ctx.drawImage(video, 0, 0, width, height)

    const canvasStream = canvas.captureStream(24)
    const audioTracks: MediaStreamTrack[] = []
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (AudioCtx) {
      try {
        audioCtx = new AudioCtx()
        const srcNode = audioCtx.createMediaElementSource(video)
        const destNode = audioCtx.createMediaStreamDestination()
        srcNode.connect(destNode)
        // Routing exclusively to MediaStreamDestination captures audio silently without playing out of speakers.
        video.muted = false
        video.volume = 1
        audioTracks.push(...destNode.stream.getAudioTracks())
        if (audioCtx.state === 'suspended') {
          await audioCtx.resume().catch(() => {})
        }
      } catch {
        video.muted = true
      }
    }

    combinedStream = new MediaStream([...canvasStream.getVideoTracks(), ...audioTracks])
    const safeDuration = Math.max(1, duration || 15)
    const budgetTotalBps = Math.floor((18 * 1024 * 1024 * 8) / safeDuration)
    const audioBitsPerSecond = audioTracks.length ? 96_000 : 0
    const videoBitsPerSecond = Math.max(
      250_000,
      Math.min(1_150_000, budgetTotalBps - audioBitsPerSecond),
    )

    const chunks: BlobPart[] = []
    const localRecorder = new MediaRecorder(combinedStream, {
      mimeType: chosen.mimeType,
      videoBitsPerSecond,
      ...(audioBitsPerSecond ? { audioBitsPerSecond } : {}),
    })
    recorder = localRecorder

    const compressedBlob = await new Promise<Blob>((resolve, reject) => {
      const onAbort = () => {
        try {
          if (localRecorder.state !== 'inactive') localRecorder.stop()
        } catch {}
        reject(new DOMException('Aborted', 'AbortError'))
      }
      signal.addEventListener('abort', onAbort, { once: true })

      localRecorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data)
      }
      localRecorder.onerror = () => {
        signal.removeEventListener('abort', onAbort)
        reject(new Error(t('video_size')))
      }
      localRecorder.onstop = () => {
        signal.removeEventListener('abort', onAbort)
        if (signal.aborted) {
          reject(new DOMException('Aborted', 'AbortError'))
          return
        }
        resolve(new Blob(chunks, { type: chosen.fileType }))
      }

      const drawFrame = () => {
        if (signal.aborted) return
        try {
          ctx.drawImage(video, 0, 0, width, height)
        } catch {}
        if (duration > 0) {
          const pct = Math.max(5, Math.min(98, Math.round((video.currentTime / duration) * 100)))
          onUpdate({ progress: pct })
        }
      }

      drawTimer = setInterval(drawFrame, 41)
      video.onended = () => {
        drawFrame()
        if (drawTimer) {
          clearInterval(drawTimer)
          drawTimer = null
        }
        if (localRecorder.state !== 'inactive') localRecorder.stop()
      }
      video.onerror = () => {
        if (drawTimer) {
          clearInterval(drawTimer)
          drawTimer = null
        }
        if (localRecorder.state !== 'inactive') localRecorder.stop()
      }

      localRecorder.start(250)
      video.play().catch((err) => {
        // Retry muted if autoplay policy blocked unmuted WebAudio playback.
        video.muted = true
        video.play().catch(() => reject(err))
      })
    })

    if (signal.aborted) throw new DOMException('Aborted', 'AbortError')

    // Keep original if it was already smaller (and didn't require downscaling) and fits under 20 MB.
    if (
      compressedBlob.size > 0 &&
      (compressedBlob.size < file.size || needsResize || file.size > MAX_VIDEO_UPLOAD_BYTES)
    ) {
      if (compressedBlob.size > MAX_VIDEO_UPLOAD_BYTES) {
        if (file.size <= MAX_VIDEO_UPLOAD_BYTES) {
          return { file, name: file.name || 'video.mp4', posterUrl }
        }
        throw new Error(t('video_size'))
      }
      const nextName = replaceExtension(file.name || 'video', chosen.ext)
      const outFile = new File([compressedBlob], nextName, { type: chosen.fileType })
      return { file: outFile, name: nextName, posterUrl }
    }

    if (file.size > MAX_VIDEO_UPLOAD_BYTES) throw new Error(t('video_size'))
    return { file, name: file.name || 'video.mp4', posterUrl }
  } finally {
    cleanup()
  }
}

function DocumentLightboxPreview({ file, name }: { file?: File; name: string }) {
  const [snippet, setSnippet] = useState<string | null>(null)
  const badge = attachmentBadge(name, undefined, 'document')
  useEffect(() => {
    if (!file) return
    let active = true
    const ext = lowerExt(name)
    const binaryDoc =
      ext === '.pdf' ||
      ext === '.doc' ||
      ext === '.docx' ||
      ext === '.xls' ||
      ext === '.xlsx' ||
      ext === '.ppt' ||
      ext === '.pptx' ||
      ext === '.odt' ||
      ext === '.ods' ||
      ext === '.odp' ||
      ext === '.epub' ||
      ext === '.rtf'
    if (binaryDoc) {
      setSnippet(null)
      return
    }
    file
      .slice(0, 65536)
      .text()
      .then((txt) => {
        if (active && !txt.includes('\u0000')) setSnippet(txt)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [file, name])

  return (
    <div className="draftDocPreview">
      <div className="draftDocHeader">
        <span className={'tileExtTag tone-' + badge.tone}>{badge.tag}</span>
        <strong>{name}</strong>
        {file ? <small>{formatFileSize(file.size)}</small> : null}
      </div>
      {snippet !== null && <pre className="draftDocSnippet">{snippet}</pre>}
    </div>
  )
}

export function Picture({
  image,
  backend,
  full = false,
  onPreview,
}: {
  image: ImageAttachment
  backend?: Backend
  full?: boolean
  onPreview?: (image: ImageAttachment) => void
}) {
  const kind = attachmentKind(image)
  const cache = useContext(MediaContext)
  const thumbPath = 'media/' + image.id + '?thumb=1'
  const path = full || kind !== 'image' ? 'media/' + image.id : thumbPath
  const cached =
    kind === 'image' && !image.preview && cache && backend
      ? cache.peekUrl(backend, path)
      : undefined
  const cachedThumb =
    kind === 'image' && full && !image.preview && cache && backend
      ? cache.peekUrl(backend, thumbPath)
      : undefined
  const [src, setSrc] = useState(cached || '')
  const [thumbSrc, setThumbSrc] = useState(cachedThumb || '')
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    if (kind === 'document' || ((kind === 'video' || kind === 'audio') && !full)) return
    let active = true
    let tempUrl = ''
    setFailed(false)
    if (image.preview) {
      tempUrl = URL.createObjectURL(image.preview)
      setSrc(tempUrl)
      setThumbSrc('')
      return () => {
        active = false
        URL.revokeObjectURL(tempUrl)
      }
    }
    if (!cache || !backend) return
    const hit = cache.peekUrl(backend, path)
    if (hit) {
      setSrc(hit)
      return
    }
    setSrc('')
    if (full && kind === 'image') {
      const hitThumb = cache.peekUrl(backend, thumbPath)
      if (hitThumb) {
        setThumbSrc(hitThumb)
      } else {
        setThumbSrc('')
        cache
          .loadUrl(backend, thumbPath)
          .then((url) => {
            if (active) setThumbSrc(url)
          })
          .catch(() => {})
      }
    } else {
      setThumbSrc('')
    }
    cache
      .loadUrl(backend, path)
      .then((url) => {
        if (active) setSrc(url)
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
    }
  }, [
    kind,
    backend?.id,
    backend?.url,
    backend?.key,
    path,
    thumbPath,
    full,
    image.preview,
    cache,
    retry,
  ])

  if (kind === 'video') {
    const badge = attachmentBadge(image.name, image.id, 'video')
    if (full) {
      if (image.compressing) {
        return <p className="videoCompressNotice">{t('video_compressing')}</p>
      }
      if (!src) {
        return (
          <div className="attachThumb loading" style={{ width: 96, height: 96 }}>
            <span className="thumbSpinner" aria-hidden="true" />
          </div>
        )
      }
      return (
        <video
          className="draftLightboxVideo"
          src={src}
          poster={image.posterUrl}
          controls
          playsInline
          autoPlay
        />
      )
    }
    const inner = (
      <span className="tileVisual tileVideo" title={image.name}>
        {image.posterUrl && <img className="tileVideoPoster" src={image.posterUrl} alt="" />}
        <span className="tileVideoScrim" aria-hidden="true" />
        {image.compressing ? (
          <span className="tileVideoProgress" title={t('video_compressing')}>
            <span className="thumbSpinner light" aria-hidden="true" />
            {typeof image.progress === 'number' && image.progress > 0 ? (
              <b>{image.progress}%</b>
            ) : null}
          </span>
        ) : (
          <span className="tilePlayBadge" aria-hidden="true">
            <Play size={14} fill="currentColor" strokeWidth={1.8} />
          </span>
        )}
        <span className="tileExtTag tone-video">{badge.tag}</span>
      </span>
    )
    if (!onPreview) return inner
    return (
      <button
        type="button"
        className="msgThumb attachThumb attachVideo"
        aria-label={t('view_attachment', image.name)}
        title={image.name}
        onClick={() => onPreview(image)}
      >
        {inner}
      </button>
    )
  }

  if (kind === 'audio') {
    const badge = attachmentBadge(image.name, image.id, 'audio')
    if (full) {
      if (!src) {
        return (
          <div className="attachThumb loading" style={{ width: 96, height: 96 }}>
            <span className="thumbSpinner" aria-hidden="true" />
          </div>
        )
      }
      return (
        <div className="draftAudioPreview">
          <div className="draftDocHeader">
            <span className="tileExtTag tone-audio">{badge.tag}</span>
            <strong>{image.name}</strong>
            {image.preview ? <small>{formatFileSize(image.preview.size)}</small> : null}
          </div>
          <audio className="draftLightboxAudio" src={src} controls autoPlay />
        </div>
      )
    }
    const inner = (
      <span className="tileVisual tileAudio" title={image.name}>
        <span className="tileAudioTop">
          <span className="tileExtTag tone-audio">{badge.tag}</span>
          <span className="tileAudioIcon" aria-hidden="true">
            <Music size={13} strokeWidth={2.2} />
          </span>
        </span>
        <span className="tileDocName tileAudioName">{image.name}</span>
      </span>
    )
    if (!onPreview) return inner
    return (
      <button
        type="button"
        className="msgThumb attachThumb attachAudio"
        aria-label={t('view_attachment', image.name)}
        title={image.name}
        onClick={() => onPreview(image)}
      >
        {inner}
      </button>
    )
  }

  if (kind === 'document') {
    const badge = attachmentBadge(image.name, image.id, 'document')
    if (full) {
      return <DocumentLightboxPreview file={image.preview} name={image.name} />
    }
    const inner = (
      <span className={'tileVisual tileDoc tone-' + badge.tone} title={image.name}>
        <span className={'tileExtTag tone-' + badge.tone}>{badge.tag}</span>
        <span className="tileDocName">{image.name}</span>
      </span>
    )
    if (!onPreview) return inner
    return (
      <button
        type="button"
        className="msgThumb attachThumb attachDoc"
        aria-label={t('view_attachment', image.name)}
        title={image.name}
        onClick={() => onPreview(image)}
      >
        {inner}
      </button>
    )
  }

  if (!full) {
    if (failed)
      return (
        <button
          type="button"
          className="msgThumb attachThumb failed"
          onClick={() => setRetry(retry + 1)}
        >
          {t('reload')}
        </button>
      )
    if (!src)
      return (
        <button
          type="button"
          className="msgThumb attachThumb loading"
          aria-label={t('view_image', image.name)}
          onClick={onPreview ? () => onPreview(image) : undefined}
        >
          <span className="thumbSpinner" aria-hidden="true" />
        </button>
      )
    if (!onPreview) return <img src={src} alt={image.name} />
    return (
      <button
        type="button"
        className="msgThumb attachThumb"
        aria-label={t('view_image', image.name)}
        onClick={() => onPreview(image)}
      >
        <img src={src} alt={image.name} />
      </button>
    )
  }

  if (failed && !thumbSrc)
    return (
      <button type="button" onClick={() => setRetry(retry + 1)}>
        {t('reload')}
      </button>
    )
  if (!src && !thumbSrc)
    return (
      <div
        className="attachThumb loading"
        style={{ width: 96, height: 96 }}
        role="img"
        aria-label={image.name}
      >
        <span className="thumbSpinner" aria-hidden="true" />
      </div>
    )
  return (
    <div className="progressiveFullWrap">
      <img src={src || thumbSrc} alt={image.name} />
      {!src && <span className="thumbSpinner" aria-hidden="true" />}
    </div>
  )
}

/** Inline thumbnail used by MessageBody for local Markdown images. */
export function InlineArtifactImage({
  backend,
  roomId,
  path,
  sender,
  alt,
  onOpen,
}: {
  backend: Backend
  roomId: string
  path: string
  sender?: string
  alt: string
  onOpen: (path: string) => void
}) {
  const cache = useContext(MediaContext)
  const apiPath = `rooms/${roomId}/artifact?path=${encodeURIComponent(path)}&sender=${encodeURIComponent(sender || '')}&raw=1&thumb=1`
  const cached = cache ? cache.peekUrl(backend, apiPath) : undefined
  const [src, setSrc] = useState(cached || '')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!cache) return
    let active = true
    setFailed(false)
    const hit = cache.peekUrl(backend, apiPath)
    if (hit) {
      setSrc(hit)
      return
    }
    cache
      .loadUrl(backend, apiPath)
      .then((url) => {
        if (active) setSrc(url)
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
    }
  }, [cache, backend.id, backend.url, backend.key, apiPath])
  const base = path.split(/[\\/]/).pop() || path
  if (failed)
    return (
      <button
        type="button"
        className="artifactImageFallback"
        onClick={(event) => {
          event.stopPropagation()
          onOpen(path)
        }}
        title={path}
      >
        {alt || path}
      </button>
    )
  if (!src)
    return (
      <div className="imgPlaceholder artifactImageLoading" aria-label={alt || base}>
        {alt || base}
      </div>
    )
  return (
    <button
      type="button"
      className="msgThumb artifactInlineImage"
      aria-label={t('view_image', alt || base)}
      onClick={(event) => {
        event.stopPropagation()
        onOpen(path)
      }}
    >
      <img src={src} alt={alt || base} />
    </button>
  )
}

export type DraftImage = ImageAttachment & { preview: File }

export async function uploadBody(fields: object, images: DraftImage[], binary: boolean) {
  if (!images.length) return fields
  if (binary) {
    const form = new FormData()
    form.append('message', JSON.stringify(fields))
    for (const image of images) form.append('images', image.preview, image.name)
    return form
  }
  // Nodes predating multipart support only accept data URLs in JSON.
  const legacy = await Promise.all(
    images.map(
      ({ name, preview }) =>
        new Promise((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve({ name, data: reader.result })
          reader.onerror = () => reject(new Error(t('read_image_retry')))
          reader.readAsDataURL(preview)
        }),
    ),
  )
  return { ...fields, images: legacy }
}
