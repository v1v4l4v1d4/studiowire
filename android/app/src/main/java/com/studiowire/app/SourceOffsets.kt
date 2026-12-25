package com.studiowire.app

import java.util.UUID

data class Passage(val start: Int, val end: Int, val quote: String, val key: String = UUID.randomUUID().toString())

// Markwon omits Markdown delimiters and inserts paragraph separators. Keep a
// monotone mapping to the source, never search the entire body for a selection.
internal class SourceOffsets(private val source: String, visible: String) {
    private val offsets = IntArray(visible.length) { -1 }

    init {
        var pos = 0
        var i = 0
        while (i < visible.length && pos < source.length) {
            val char = visible[i]
            if (char == source[pos]) {
                offsets[i++] = pos++
                continue
            }
            if (char.isWhitespace() || char == '\uFFFC' || char == '\u200B') {
                i++
                continue
            }
            if ((pos == 0 || source[pos - 1] == '\n') &&
                (source.startsWith("```", pos) || source.startsWith("~~~", pos))) {
                val end = source.indexOf('\n', pos)
                if (end >= 0) pos = end + 1
            }
            // A label's destination is not part of the visible text.
            if (source.startsWith("](", pos)) {
                val end = source.indexOf(')', pos + 2)
                if (end >= 0) pos = end + 1
            }
            val next = source.indexOf(char, pos)
            if (next < 0) { i++; continue }
            pos = next
        }
    }

    fun passage(a: Int, b: Int): Passage? {
        var left = minOf(a, b)
        var right = maxOf(a, b) - 1
        if (left !in offsets.indices || right !in offsets.indices) return null
        while (left <= right && offsets[left] < 0) left++
        while (right >= left && offsets[right] < 0) right--
        if (left > right) return null
        val start = offsets[left]
        val end = offsets[right] + 1
        val quote = source.substring(start, end)
        return if (quote.isBlank()) null else Passage(start, end, quote)
    }

    fun visible(start: Int, end: Int): IntRange? {
        val first = offsets.indexOfFirst { it in start until end }
        if (first < 0) return null
        return first..offsets.indexOfLast { it in start until end }
    }
}
