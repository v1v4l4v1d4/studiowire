import { createContext, useContext, useEffect, useState } from 'react'
import { t } from './i18n'
import { apiBlob, type Backend, type ImageAttachment } from './shared'

// Owned by one signed-in App instance. Never store private media in a shared
// browser cache. Include direct-node credentials in the in-memory scope only.
export class ImageCache {
  private blobs = new Map<string, Blob>()
  private pending = new Map<string, Promise<Blob>>()
  private size = 0
  private available = 4
  private waiting: (() => void)[] = []

  // Keep node workers free for chat. A tapped original goes ahead of the backlog.
  private async download(backend: Backend, path: string) {
    if (this.available) this.available--
    else
      await new Promise<void>((resolve) => {
        if (path.endsWith('?thumb=1')) this.waiting.push(resolve)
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

  load(backend: Backend, path: string): Promise<Blob> {
    const key = JSON.stringify([backend.id, backend.url, backend.key, path])
    const hit = this.blobs.get(key)
    if (hit) {
      this.blobs.delete(key)
      this.blobs.set(key, hit)
      return Promise.resolve(hit)
    }
    const pending = this.pending.get(key)
    if (pending) return pending
    const request = this.download(backend, path)
      .then((blob) => {
        this.blobs.set(key, blob)
        this.size += blob.size
        while (this.size > 24 * 1024 * 1024 || this.blobs.size > 512) {
          const [oldest, item] = this.blobs.entries().next().value!
          this.blobs.delete(oldest)
          this.size -= item.size
        }
        return blob
      })
      .finally(() => this.pending.delete(key))
    this.pending.set(key, request)
    return request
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
  const [src, setSrc] = useState('')
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let url = ''
    let active = true
    setSrc('')
    setFailed(false)
    const path = 'media/' + image.id + (full ? '' : '?thumb=1')
    const data = image.preview ? Promise.resolve(image.preview) : cache!.load(backend!, path)
    data
      .then((blob) => {
        if (!active) return
        url = URL.createObjectURL(blob)
        setSrc(url)
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [backend?.id, backend?.url, backend?.key, image.id, image.preview, full, cache, retry])

  if (failed)
    return (
      <button type="button" onClick={() => setRetry(retry + 1)}>
        {t('reload')}
      </button>
    )
  if (!src) return <div className="imgPlaceholder">{image.name}</div>
  const picture = <img src={src} alt={image.name} />
  if (!onPreview) return picture
  return (
    <button
      type="button"
      className="msgThumb"
      aria-label={t('view_image', image.name)}
      onClick={() => onPreview(image)}
    >
      {picture}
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
