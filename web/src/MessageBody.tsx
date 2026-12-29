import { memo, useMemo, useRef } from 'react'
import Markdown, { type Components } from 'react-markdown'
import gfm from 'remark-gfm'
import math from 'remark-math-extended'
import katex from 'rehype-katex'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { visit } from 'unist-util-visit'
import { InlineArtifactImage } from './Media'
import type { Actor, Backend } from './shared'
import 'katex/dist/katex.min.css'

// Models often put both display delimiters on the same line, or start
// a display after a label. Give each display its own Markdown block.
function normalize(text: string) {
  return text.replace(
    /(?<!\\)(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\([\s\S]+?\\\)|\$(?=\d))/gu,
    (match, dollars, brackets, index) => {
      if (match === '$') {
        // A closing delimiter hugs the expression in "$2 x + 1$".
        // In "$5 到 $10", the second dollar starts another price.
        const close = text.indexOf('$', index + 1)
        return close > 0 && !/\s/.test(text[close - 1]) && !/\d/.test(text[close + 1]) ? '$' : '\\$'
      }
      if (match.startsWith('\\(')) return match
      const before = index && text[index - 1] !== '\n' ? '\n' : ''
      const after = text[index + match.length] && text[index + match.length] !== '\n' ? '\n' : ''
      return before + '$$\n' + (dollars ?? brackets).trim() + '\n$$' + after
    },
  )
}

export function prepareMarkdown(text: string) {
  if (!/\$\$|\\\[|\$\d/.test(text)) return text
  if (!/[`~]|^ {4}/m.test(text)) return normalize(text)
  let end = 0
  let result = ''
  visit(fromMarkdown(text), ['code', 'inlineCode'], (node) => {
    const start = node.position!.start.offset!
    const stop = node.position!.end.offset!
    result += normalize(text.slice(end, start)) + text.slice(start, stop)
    end = stop
  })
  return result + normalize(text.slice(end))
}

const mentionPattern =
  /(^|[^a-zA-Z0-9._+/-])([@＠](?:Codex|Antigravity|DSH|所有人|All))(?=$|[^a-zA-Z0-9_-])/gi

function remarkMentions() {
  return (tree: any) => {
    visit(tree, 'text', (node: any, index: number | undefined, parent: any) => {
      if (!parent || index === undefined || parent.type === 'link' || !/[@＠]/.test(node.value))
        return
      const text: string = node.value
      mentionPattern.lastIndex = 0
      let last = 0
      let match: RegExpExecArray | null
      const next: any[] = []
      while ((match = mentionPattern.exec(text)) !== null) {
        const prefix = match[1]
        const token = match[2]
        const start = match.index + prefix.length
        if (start > last) next.push({ type: 'text', value: text.slice(last, start) })
        next.push({
          type: 'mention',
          data: { hName: 'span', hProperties: { className: 'mentionText' } },
          children: [{ type: 'text', value: '@' + token.slice(1) }],
        })
        last = start + token.length
      }
      if (!next.length) return
      if (last < text.length) next.push({ type: 'text', value: text.slice(last) })
      parent.children.splice(index, 1, ...next)
      return index + next.length
    })
  }
}

export type MarkRange = { id: number; start: number; end: number }

function segments(text: string, offset: number, marks: MarkRange[]) {
  const stops = new Set([offset, offset + text.length])
  const relevant = marks.filter((c) => c.start < offset + text.length && c.end > offset)
  for (const m of relevant) {
    stops.add(Math.max(offset, m.start))
    stops.add(Math.min(offset + text.length, m.end))
  }
  const sorted = [...stops].sort((a, b) => a - b)
  return sorted.slice(1).map((end, i) => {
    const start = sorted[i]
    const ids = relevant.filter((c) => c.start <= start && c.end > start).map((c) => c.id)
    return {
      start,
      ids: ids.length ? ids.join(' ') : undefined,
      value: text.slice(start - offset, end - offset),
    }
  })
}

export type LocalArtifactHref = { path: string; line?: number; endLine?: number }

function safeDecodePath(value: string) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function lineAnchor(hash: string): { line?: number; endLine?: number } {
  const match = /^#?L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?$/i.exec(hash || '')
  if (!match) return {}
  const line = Number(match[1])
  if (!Number.isFinite(line) || line < 1) return {}
  const end = match[2] ? Number(match[2]) : undefined
  return { line, ...(end && end !== line ? { endLine: end } : {}) }
}

const safeProtocol = /^(?:https?|mailto|ircs?|xmpp|file):/i

// Keep react-markdown's XSS protection against javascript:/data:/vbscript:,
// while preserving file:// URLs so local file links can open in ArtifactViewer.
export function markdownUrlTransform(value: string): string {
  const colon = value.indexOf(':')
  const questionMark = value.indexOf('?')
  const numberSign = value.indexOf('#')
  const slash = value.indexOf('/')
  if (
    colon < 0 ||
    (slash > -1 && colon > slash) ||
    (questionMark > -1 && colon > questionMark) ||
    (numberSign > -1 && colon > numberSign) ||
    safeProtocol.test(value.slice(0, colon + 1))
  ) {
    return value
  }
  return ''
}

const domainLikeFirstSegment =
  /^(?:localhost(?::\d+)?|[a-z0-9-]+\.(?:com|org|net|dev|io|app|ai|edu|gov|co|me|cc|cn|uk|de|jp))$/i

export function isLocalhostPreviewUrl(value: string): boolean {
  return /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d{4,5}(?:[/?#]|$)/i.test(
    String(value || '').trim(),
  )
}

function parseLocalhostPreviewHref(raw: string): LocalArtifactHref | null {
  if (!/^http:\/\//i.test(raw)) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' || url.username || url.password) return null
  const host = url.hostname.toLowerCase()
  if (host !== 'localhost' && host !== '127.0.0.1' && host !== '[::1]') return null
  const port = Number(url.port)
  if (!url.port || !Number.isInteger(port) || port < 1024 || port > 65535 || port === 12307) {
    return null
  }
  if (typeof window !== 'undefined' && window.location.protocol === 'http:') {
    const selfHost = window.location.hostname.toLowerCase()
    const selfLoopback =
      selfHost === 'localhost' || selfHost === '127.0.0.1' || selfHost === '[::1]'
    if (selfLoopback && window.location.port === url.port) return null
  }
  return { path: url.toString() }
}

// Trim trailing CJK text/punctuation and unbalanced closing brackets that
// remark-gfm's literal autolinker swallows when URLs appear inside Chinese prose.
function trimGfmAutolinkUrl(raw: string): string {
  const m = /^https?:\/\/[\x21-\x7e]+/i.exec(raw)
  if (!m) return ''
  let out = m[0].replace(/[`"'<>].*$/, '')
  const pairs: [string, string][] = [
    ['(', ')'],
    ['[', ']'],
    ['{', '}'],
  ]
  let changed = true
  while (changed && out.length > 1) {
    changed = false
    const trimmed = out.replace(/[.,;!?]+$/, '')
    if (trimmed !== out) {
      out = trimmed
      changed = true
      continue
    }
    if (out.endsWith(':') && !/:\d+$/.test(out)) {
      out = out.slice(0, -1)
      changed = true
      continue
    }
    for (const [openCh, closeCh] of pairs) {
      if (out.endsWith(closeCh)) {
        let opens = 0
        let closes = 0
        for (const ch of out) {
          if (ch === openCh) opens++
          else if (ch === closeCh) closes++
        }
        if (closes > opens) {
          out = out.slice(0, -1)
          changed = true
          break
        }
      }
    }
  }
  return out
}

function splitBareHttpText(text: string): any[] {
  const re = /https?:\/\/[\x21-\x7e]+/gi
  let cursor = 0
  const nodes: any[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const idx = m.index
    if (idx > 0 && /[A-Za-z0-9+.-]/.test(text[idx - 1])) continue
    const clean = trimGfmAutolinkUrl(text.slice(idx))
    if (!clean) continue
    if (idx > cursor) nodes.push({ type: 'text', value: text.slice(cursor, idx) })
    nodes.push({
      type: 'link',
      url: clean,
      children: [{ type: 'text', value: clean }],
    })
    cursor = idx + clean.length
    re.lastIndex = cursor
  }
  if (!nodes.length) return [{ type: 'text', value: text }]
  if (cursor < text.length) nodes.push({ type: 'text', value: text.slice(cursor) })
  return nodes
}

export function remarkAutoLinks() {
  return (tree: any) => {
    function walkParent(parent: any) {
      if (!parent?.children || !Array.isArray(parent.children)) return
      if (
        parent.type === 'code' ||
        parent.type === 'html' ||
        parent.type === 'math' ||
        parent.type === 'inlineMath'
      ) {
        return
      }
      for (let i = 0; i < parent.children.length; i++) {
        const child = parent.children[i]
        if (!child) continue
        if (child.type === 'link') {
          if (
            child.children?.length === 1 &&
            child.children[0].type === 'text' &&
            child.children[0].value === child.url &&
            /^https?:\/\//i.test(child.url)
          ) {
            const clean = trimGfmAutolinkUrl(child.url)
            if (clean && clean.length < child.url.length) {
              const tailNodes = splitBareHttpText(child.url.slice(clean.length))
              parent.children.splice(
                i,
                1,
                {
                  type: 'link',
                  url: clean,
                  children: [{ type: 'text', value: clean }],
                },
                ...tailNodes,
              )
              i += tailNodes.length
            }
          }
          continue
        }
        walkParent(child)
      }
    }
    walkParent(tree)
  }
}

// Recognizes room-authorized localhost HTTP preview URLs, file URLs, absolute
// local paths, home-relative paths and project-relative file links.
export function parseLocalArtifactHref(rawHref: string): LocalArtifactHref | null {
  let raw = String(rawHref || '').trim()
  if (!raw) return null
  const localhostHref = parseLocalhostPreviewHref(raw)
  if (localhostHref) return localhostHref
  let path = ''
  let hash = ''
  if (/^file:\/\//i.test(raw)) {
    let url: URL
    try {
      url = new URL(raw)
    } catch {
      return null
    }
    if (!url.protocol.match(/^file:$/i) || (url.hostname && url.hostname !== 'localhost')) return null
    path = safeDecodePath(url.pathname)
    hash = url.hash || ''
    if (!path.startsWith('/')) return null
  } else {
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) || raw.startsWith('#') || raw.startsWith('//')) return null
    const marker = raw.indexOf('#')
    if (marker >= 0) {
      hash = raw.slice(marker)
      raw = raw.slice(0, marker)
    }
    if (raw.includes('?')) return null
    path = safeDecodePath(raw)
    if (!path || path.includes('\0')) return null
    if (path.startsWith('/')) {
      if (path.length < 2 || path.endsWith('/')) return null
    } else if (!path.startsWith('~/')) {
      if (path.endsWith('/')) return null
      const firstSeg = path.split('/')[0] || ''
      if (path.includes('/') && domainLikeFirstSegment.test(firstSeg)) return null
      const base = path.split('/').pop() || ''
      const known = ['Dockerfile', 'Makefile', 'LICENSE', 'README', 'Procfile']
      if (!base.includes('.') && !known.includes(base) && !/^\.{1,2}\//.test(path) && !path.includes('/')) {
        return null
      }
    }
  }
  let { line, endLine } = lineAnchor(hash)
  if (line === undefined) {
    const colon = /^(.*?):(\d+)(?::\d+)?$/.exec(path)
    if (colon && colon[1]) {
      const n = Number(colon[2])
      if (Number.isFinite(n) && n > 0) {
        path = colon[1]
        line = n
      }
    }
  }
  if (!path) return null
  return { path, ...(line !== undefined ? { line } : {}), ...(endLine !== undefined ? { endLine } : {}) }
}

export type QuoteMark = { id: number; quote: string }

const hastBlockTags = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'li',
  'tr',
  'td',
  'th',
  'pre',
  'blockquote',
  'hr',
  'div',
  'section',
  'ul',
  'ol',
  'table',
])

// Match rendered runs within their Markdown source positions. Math normalization
// may insert newlines or replace delimiters, so keep a map back to the original.
export function rehypeMarkdownMarks(
  source: string,
  prepared: string,
  marks: MarkRange[],
  opts?: {
    sourceAttr?: string
    notesAttr?: string
    markClass?: string
    quoteMarks?: QuoteMark[]
    activeNoteId?: number
  },
) {
  const sourceAttr = opts?.sourceAttr || 'data-source'
  const notesAttr = opts?.notesAttr || 'data-notes'
  const markClass = opts?.markClass
  const quoteMarks = opts?.quoteMarks
  const activeNoteId = opts?.activeNoteId
  const classFor = (ids: string | number[]) => {
    const list = Array.isArray(ids) ? ids : String(ids).split(' ').map(Number)
    return [markClass, activeNoteId !== undefined && list.includes(activeNoteId) ? 'active' : '']
      .filter(Boolean)
      .join(' ')
  }
  return () => (tree: any) => {
    const positions: number[] = []
    let original = 0
    for (let i = 0; i < prepared.length; i++) {
      if (source[original] === prepared[i]) positions.push(original++)
      else if (
        prepared.startsWith('$$', i) &&
        (source.startsWith('\\[', original) || source.startsWith('\\]', original))
      ) {
        positions.push(original++, original++)
        i++
      } else {
        while (/\s/.test(source[original] ?? '') && source[original] !== prepared[i]) original++
        positions.push(source[original] === prepared[i] ? original++ : -1)
      }
    }
    let cursor = 0
    function walk(node: any): void {
      if (!node.children || node.properties?.className?.includes('katex')) return
      cursor = Math.max(cursor, node.position?.start.offset ?? 0)
      node.children = node.children.flatMap((child: any) => {
        if (child.type !== 'text') {
          walk(child)
          return child
        }
        const value: string = child.value
        if (!value.trim() && !child.position) return child
        let start = child.position?.start.offset ?? cursor
        const limit = child.position?.end.offset ?? node.position?.end.offset ?? prepared.length
        const content =
          node.tagName === 'code' && !child.position ? value.replace(/\n$/, '') : value
        if (
          node.tagName === 'code' &&
          !child.position &&
          /^(?:```|~~~)/.test(prepared.slice(start))
        ) {
          start = prepared.indexOf('\n', start) + 1 || start
        }
        const index = prepared.indexOf(content, start)
        const offset = positions[index]
        if (
          !content ||
          index < 0 ||
          index + content.length > limit ||
          offset < 0 ||
          !source.startsWith(content, offset)
        )
          return child
        cursor = index + content.length
        const pieces = segments(content, offset, marks).map(({ start, ids, value }) => ({
          type: 'element',
          tagName: ids ? 'mark' : 'span',
          properties: {
            [sourceAttr]: start,
            ...(ids
              ? {
                  [notesAttr]: ids,
                  ...(classFor(ids) ? { className: classFor(ids) } : {}),
                }
              : {}),
          },
          children: [{ type: 'text', value }],
        }))
        return content.length === value.length ? pieces : [...pieces, { type: 'text', value: '\n' }]
      })
    }
    walk(tree)

    if (!quoteMarks?.length) return

    type VisibleLeaf = {
      parent: any
      index: number
      text: string
      vStart: number
      vEnd: number
      sourceStart?: number
      existingIds: number[]
    }
    let visibleBuf = ''
    const leaves: VisibleLeaf[] = []
    function collectVisible(node: any): void {
      if (!node?.children || node.properties?.className?.includes?.('katex')) return
      if (node.tagName && hastBlockTags.has(node.tagName) && visibleBuf.length > 0 && !visibleBuf.endsWith('\n')) {
        visibleBuf += '\n'
      }
      for (let idx = 0; idx < node.children.length; idx++) {
        const child = node.children[idx]
        if (!child) continue
        if (child.type === 'element' && child.tagName === 'br') {
          visibleBuf += '\n'
          continue
        }
        if (
          child.type === 'element' &&
          (child.tagName === 'span' || child.tagName === 'mark') &&
          child.properties &&
          sourceAttr in child.properties &&
          child.children?.length === 1 &&
          child.children[0].type === 'text'
        ) {
          const text: string = child.children[0].value || ''
          if (!text.length) continue
          const vStart = visibleBuf.length
          visibleBuf += text
          const rawNotes = child.properties[notesAttr]
          const existingIds = rawNotes
            ? String(rawNotes)
                .split(' ')
                .map(Number)
                .filter(Number.isFinite)
            : []
          leaves.push({
            parent: node,
            index: idx,
            text,
            vStart,
            vEnd: visibleBuf.length,
            sourceStart: Number(child.properties[sourceAttr]),
            existingIds,
          })
          continue
        }
        if (child.type === 'text') {
          const text: string = child.value || ''
          if (!text.length) continue
          const vStart = visibleBuf.length
          visibleBuf += text
          leaves.push({
            parent: node,
            index: idx,
            text,
            vStart,
            vEnd: visibleBuf.length,
            existingIds: [],
          })
          continue
        }
        collectVisible(child)
      }
      if (node.tagName && hastBlockTags.has(node.tagName) && visibleBuf.length > 0 && !visibleBuf.endsWith('\n')) {
        visibleBuf += '\n'
      }
    }
    collectVisible(tree)

    const vRanges: MarkRange[] = []
    for (const qm of quoteMarks) {
      const parts = qm.quote.trim().split(/\s+/).filter(Boolean)
      if (!parts.length) continue
      const re = new RegExp(
        parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'),
      )
      const m = re.exec(visibleBuf)
      if (m && m[0].length > 0) {
        vRanges.push({ id: qm.id, start: m.index, end: m.index + m[0].length })
      }
    }
    if (!vRanges.length) return

    for (let li = leaves.length - 1; li >= 0; li--) {
      const leaf = leaves[li]
      const rel = vRanges.filter((r) => r.start < leaf.vEnd && r.end > leaf.vStart)
      if (!rel.length) continue
      const stops = new Set([leaf.vStart, leaf.vEnd])
      for (const r of rel) {
        stops.add(Math.max(leaf.vStart, r.start))
        stops.add(Math.min(leaf.vEnd, r.end))
      }
      const sorted = [...stops].sort((a, b) => a - b)
      const pieces = sorted.slice(1).map((segEnd, si) => {
        const segStart = sorted[si]
        const addedIds = rel
          .filter((r) => r.start <= segStart && r.end > segStart)
          .map((r) => r.id)
        const merged: number[] = []
        for (const id of [...leaf.existingIds, ...addedIds]) {
          if (!merged.includes(id)) merged.push(id)
        }
        const idsStr = merged.length ? merged.join(' ') : undefined
        const segValue = leaf.text.slice(segStart - leaf.vStart, segEnd - leaf.vStart)
        if (!idsStr && leaf.sourceStart === undefined) {
          return { type: 'text', value: segValue }
        }
        return {
          type: 'element',
          tagName: idsStr ? 'mark' : 'span',
          properties: {
            ...(leaf.sourceStart !== undefined
              ? { [sourceAttr]: leaf.sourceStart + (segStart - leaf.vStart) }
              : {}),
            ...(idsStr
              ? {
                  [notesAttr]: idsStr,
                  ...(classFor(idsStr) ? { className: classFor(idsStr) } : {}),
                }
              : {}),
          },
          children: [{ type: 'text', value: segValue }],
        }
      })
      leaf.parent.children.splice(leaf.index, 1, ...pieces)
    }
  }
}

type MessageBodyProps = {
  text: string
  marks?: MarkRange[]
  raw?: boolean
  artifactBackend?: Backend
  artifactRoomId?: string
  artifactSender?: Actor
  onOpenArtifact?: (target: LocalArtifactHref) => void
  activeNoteId?: number
}

function sameMarks(a?: MarkRange[], b?: MarkRange[]) {
  const left = a ?? []
  const right = b ?? []
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i++) {
    if (left[i].id !== right[i].id || left[i].start !== right[i].start || left[i].end !== right[i].end) {
      return false
    }
  }
  return true
}

// Polling the room and typing drafts should not re-typeset existing messages or
// remount inline local images.
export const MessageBody = memo(
  function MessageBody({
    text,
    marks,
    raw,
    artifactBackend,
    artifactRoomId,
    artifactSender,
    onOpenArtifact,
    activeNoteId,
  }: MessageBodyProps) {
    const latestRef = useRef({
      artifactBackend,
      artifactRoomId,
      artifactSender,
      onOpenArtifact,
    })
    latestRef.current = {
      artifactBackend,
      artifactRoomId,
      artifactSender,
      onOpenArtifact,
    }

    // Keep component function identities permanently stable across renders so
    // React never unmounts/remounts InlineArtifactImage thumbnails.
    const components = useMemo<Components>(
      () => ({
        img: ({ alt, src }) => {
          const { artifactBackend: backend, artifactRoomId: roomId, artifactSender: sender, onOpenArtifact: open } =
            latestRef.current
          if (src && backend && roomId && open) {
            const local = parseLocalArtifactHref(src)
            if (local && !isLocalhostPreviewUrl(local.path)) {
              return (
                <InlineArtifactImage
                  backend={backend}
                  roomId={roomId}
                  path={local.path}
                  sender={sender}
                  alt={alt || local.path}
                  onOpen={(resolvedPath) => open({ ...local, path: resolvedPath })}
                />
              )
            }
          }
          return <span>{alt}</span>
        },
        a: ({ href, children }) => {
          const open = latestRef.current.onOpenArtifact
          const local = href && open ? parseLocalArtifactHref(href) : null
          if (local && open) {
            return (
              <a
                href="#artifact"
                className="artifactLink"
                title={local.path}
                onClick={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  open(local)
                }}
              >
                {children}
              </a>
            )
          }
          if (!href || href.startsWith('#')) {
            return <span>{children}</span>
          }
          return (
            <a target="_blank" rel="noreferrer" href={href}>
              {children}
            </a>
          )
        },
      }),
      [],
    )

    if (raw)
      return (
        <div className="sourceText">
          {segments(text, 0, marks ?? []).map(({ start, ids, value }) =>
            ids ? (
              <mark
                key={start}
                data-source={start}
                data-notes={ids}
                className={
                  activeNoteId !== undefined && ids.split(' ').map(Number).includes(activeNoteId)
                    ? 'active'
                    : undefined
                }
              >
                {value}
              </mark>
            ) : (
              <span key={start} data-source={start}>
                {value}
              </span>
            ),
          )}
        </div>
      )
    const prepared = prepareMarkdown(text)
    return (
      <Markdown
        urlTransform={markdownUrlTransform}
        remarkPlugins={[gfm, remarkAutoLinks, math, remarkMentions]}
        rehypePlugins={[
          [katex, { trust: false, maxSize: 20, maxExpand: 1000, strict: 'ignore' }],
          ...(marks ? [rehypeMarkdownMarks(text, prepared, marks, { activeNoteId })] : []),
        ]}
        skipHtml
        components={components}
      >
        {prepared}
      </Markdown>
    )
  },
  (prev, next) =>
    prev.text === next.text &&
    prev.raw === next.raw &&
    prev.artifactRoomId === next.artifactRoomId &&
    prev.artifactSender === next.artifactSender &&
    prev.artifactBackend?.id === next.artifactBackend?.id &&
    prev.artifactBackend?.url === next.artifactBackend?.url &&
    prev.artifactBackend?.key === next.artifactBackend?.key &&
    Boolean(prev.onOpenArtifact) === Boolean(next.onOpenArtifact) &&
    prev.activeNoteId === next.activeNoteId &&
    sameMarks(prev.marks, next.marks),
)
