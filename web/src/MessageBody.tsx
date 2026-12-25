import { memo } from 'react'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import math from 'remark-math-extended'
import katex from 'rehype-katex'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { visit } from 'unist-util-visit'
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

function prepare(text: string) {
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

// Match rendered runs within their Markdown source positions. Math normalization
// may insert newlines or replace delimiters, so keep a map back to the original.
function annotate(source: string, prepared: string, marks: MarkRange[]) {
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
          properties: { 'data-source': start, 'data-notes': ids },
          children: [{ type: 'text', value }],
        }))
        return content.length === value.length ? pieces : [...pieces, { type: 'text', value: '\n' }]
      })
    }
    walk(tree)
  }
}

// Polling the room and typing drafts should not re-typeset existing messages.
export const MessageBody = memo(function MessageBody({
  text,
  marks,
  raw,
}: {
  text: string
  marks?: MarkRange[]
  raw?: boolean
}) {
  if (raw)
    return (
      <div className="sourceText">
        {segments(text, 0, marks ?? []).map(({ start, ids, value }) =>
          ids ? (
            <mark key={start} data-source={start} data-notes={ids}>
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
  const prepared = prepare(text)
  return (
    <Markdown
      remarkPlugins={[gfm, math, remarkMentions]}
      rehypePlugins={[
        [katex, { trust: false, maxSize: 20, maxExpand: 1000, strict: 'ignore' }],
        ...(marks ? [annotate(text, prepared, marks)] : []),
      ]}
      skipHtml
      components={{
        img: ({ alt }) => <span>{alt}</span>,
        a: ({ href, children }) => (
          <a target="_blank" rel="noreferrer" href={href}>
            {children}
          </a>
        ),
      }}
    >
      {prepared}
    </Markdown>
  )
})
