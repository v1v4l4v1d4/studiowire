import { createContext, useContext, useEffect, useState } from 'react'
import { t } from './i18n'
import { apiBlob, type Backend, type ImageAttachment } from './shared'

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
  const cache = useContext(MediaContext)
  const thumbPath = 'media/' + image.id + '?thumb=1'
  const path = full ? 'media/' + image.id : thumbPath
  const cached = !image.preview && cache && backend ? cache.peekUrl(backend, path) : undefined
  const cachedThumb =
    full && !image.preview && cache && backend ? cache.peekUrl(backend, thumbPath) : undefined
  const [src, setSrc] = useState(cached || '')
  const [thumbSrc, setThumbSrc] = useState(cachedThumb || '')
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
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
    if (full) {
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
  }, [backend?.id, backend?.url, backend?.key, path, thumbPath, full, image.preview, cache, retry])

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
