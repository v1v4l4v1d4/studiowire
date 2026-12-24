package com.studiowire.app

val mention = Regex("""(?<![a-zA-Z0-9._+/-])[@＠](codex|antigravity|dsh|all|所有人)(?![a-zA-Z0-9_-])""", RegexOption.IGNORE_CASE)
val trigger = Regex("""(?<![a-zA-Z0-9._+/-])[@＠]([a-zA-Z所有人]*)$""")

fun explicitRecipient(body: String, members: Set<String>): String? {
    val targets = mention.findAll(body).map { it.groupValues[1].lowercase() }.toSet()
    if ("all" in targets || "所有人" in targets) return null
    return members.intersect(targets).singleOrNull()
}

fun recipient(body: String, members: Set<String>) = explicitRecipient(body, members) ?: members.singleOrNull() ?: "all"

// Markwon expects two dollar signs for inline math and separate delimiter lines for display math.
// Match code before math so snippets, price ranges and escaped dollars stay literal.
private val formulas = Regex(
    """(?ms)^ {0,3}(`{3,}|~{3,})[^\n]*\n.*?(?:^ {0,3}\1[ \t]*$|\z)|^ {4}[^\n]*|(`+)[^`]*?\2""" +
    """|(?<!\\)(?:\$\$(.+?)\$\$|\\\[(.+?)\\\]|\\\((.+?)\\\)|\$(?![\s$])([^\n$]*?[^\s$\\])\$(?![\d$]))"""
)

fun markdownMath(text: String): String {
    if ('$' !in text && "\\(" !in text && "\\[" !in text) return text
    return formulas.replace(text) { match ->
        val display = match.groups[3] ?: match.groups[4]
        val inline = match.groups[5] ?: match.groups[6]
        when {
            display != null -> "\n\n$$\n" + display.value.trim() + "\n$$\n\n"
            inline != null -> "$$" + inline.value + "$$"
            else -> match.value
        }
    }
}
