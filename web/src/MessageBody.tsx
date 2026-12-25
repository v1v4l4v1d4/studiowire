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

// Polling the room and typing drafts should not re-typeset existing messages.
export const MessageBody = memo(function MessageBody({ text }: { text: string }) {
  return (
    <Markdown
      remarkPlugins={[gfm, math, remarkMentions]}
      rehypePlugins={[[katex, { trust: false, maxSize: 20, maxExpand: 1000, strict: 'ignore' }]]}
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
      {prepare(text)}
    </Markdown>
  )
})
