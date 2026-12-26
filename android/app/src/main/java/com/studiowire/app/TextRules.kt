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

data class LocalArtifactLink(val path: String, val line: Int? = null, val endLine: Int? = null)
data class LocalMarkdownImage(val alt: String, val path: String)

private val lineHash = Regex("""^#?L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?$""", RegexOption.IGNORE_CASE)
private val colonLine = Regex("""^(.*?):(\d+)(?::\d+)?$""")
private val schemePrefix = Regex("""^[a-zA-Z][a-zA-Z0-9+.-]*:""")
private val domainFirstSeg = Regex("""^(?:localhost(?::\d+)?|[a-z0-9-]+\.(?:com|org|net|dev|io|app|ai|edu|gov|co|me|cc|cn|uk|de|jp))$""", RegexOption.IGNORE_CASE)
private val knownBareFiles = setOf("Dockerfile", "Makefile", "LICENSE", "README", "Procfile")
private val markdownImagePattern = Regex("""!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)""")

private fun safeUrlDecode(raw: String): String =
    runCatching { java.net.URLDecoder.decode(raw.replace("+", "%2B"), "UTF-8") }.getOrDefault(raw)

fun parseLocalArtifactHref(rawHref: String): LocalArtifactLink? {
    var raw = rawHref.trim()
    if (raw.isEmpty()) return null
    var path: String
    var hash = ""
    if (raw.startsWith("file://", ignoreCase = true)) {
        val uri = runCatching { java.net.URI(raw) }.getOrNull() ?: return null
        if (!uri.scheme.equals("file", ignoreCase = true)) return null
        if (!uri.host.isNullOrEmpty() && !uri.host.equals("localhost", ignoreCase = true)) return null
        path = uri.path ?: return null
        hash = uri.rawFragment?.let { "#$it" }.orEmpty()
        if (!path.startsWith("/")) return null
    } else {
        if (schemePrefix.containsMatchIn(raw) || raw.startsWith("#") || raw.startsWith("//")) return null
        val idx = raw.indexOf('#')
        if (idx >= 0) {
            hash = raw.substring(idx)
            raw = raw.substring(0, idx)
        }
        if ('?' in raw) return null
        path = safeUrlDecode(raw)
        if (path.isEmpty() || '\u0000' in path) return null
        if (path.startsWith("/")) {
            if (path.length < 2 || path.endsWith("/")) return null
        } else if (!path.startsWith("~/")) {
            if (path.endsWith("/")) return null
            val firstSeg = path.substringBefore('/')
            if ('/' in path && domainFirstSeg.matches(firstSeg)) return null
            val base = path.substringAfterLast('/')
            if ('.' !in base && base !in knownBareFiles && !path.startsWith("./") && !path.startsWith("../") && '/' !in path) {
                return null
            }
        }
    }
    var line: Int? = null
    var endLine: Int? = null
    lineHash.matchEntire(hash)?.let { m ->
        val start = m.groupValues[1].toIntOrNull()
        val end = m.groupValues[2].toIntOrNull()
        if (start != null && start > 0) {
            line = start
            if (end != null && end != start) endLine = end
        }
    }
    if (line == null) {
        colonLine.matchEntire(path)?.let { m ->
            val candidate = m.groupValues[1]
            val n = m.groupValues[2].toIntOrNull()
            if (candidate.isNotEmpty() && n != null && n > 0) {
                path = candidate
                line = n
            }
        }
    }
    return if (path.isEmpty()) null else LocalArtifactLink(path, line, endLine)
}

fun resolveSiblingPath(baseFile: String, targetPath: String): String {
    if (targetPath.startsWith("/") || targetPath.startsWith("~/")) return targetPath
    val slash = baseFile.lastIndexOf('/')
    return if (slash < 0) targetPath else baseFile.substring(0, slash + 1) + targetPath
}

fun extractLocalMarkdownImages(body: String): List<LocalMarkdownImage> {
    if ("![" !in body) return emptyList()
    return markdownImagePattern.findAll(body).mapNotNull { m ->
        val local = parseLocalArtifactHref(m.groupValues[2]) ?: return@mapNotNull null
        val alt = m.groupValues[1].ifBlank { local.path.substringAfterLast('/') }
        LocalMarkdownImage(alt, local.path)
    }.distinctBy { it.path }.toList()
}
