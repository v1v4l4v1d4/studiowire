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

// Polling the room and typing drafts should not re-typeset existing messages.
export const MessageBody = memo(function MessageBody({ text }: { text: string }) {
  return (
    <Markdown
      remarkPlugins={[gfm, math]}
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
