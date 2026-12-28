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
private val localhostPreviewRegex = Regex("""^http://(?:localhost|127\.0\.0\.1|\[::1\]):(\d{4,5})(?:[/?#]|$)""", RegexOption.IGNORE_CASE)

fun isLocalhostPreviewUrl(raw: String): Boolean = localhostPreviewRegex.containsMatchIn(raw.trim())

private fun parseLocalhostPreviewHref(raw: String): LocalArtifactLink? {
    if (!raw.startsWith("http://", ignoreCase = true)) return null
    val uri = runCatching { java.net.URI(raw) }.getOrNull() ?: return null
    if (!uri.scheme.equals("http", ignoreCase = true) || uri.rawUserInfo != null) return null
    val host = uri.host?.lowercase() ?: return null
    if (host != "localhost" && host != "127.0.0.1" && host != "[::1]") return null
    val port = uri.port
    if (port !in 1024..65535 || port == 12307) return null
    val p = uri.rawPath.orEmpty().ifEmpty { "/" }
    val q = uri.rawQuery?.let { "?$it" }.orEmpty()
    val f = uri.rawFragment?.let { "#$it" }.orEmpty()
    val hostLabel = if (host == "[::1]") "[::1]" else host
    return LocalArtifactLink("http://$hostLabel:$port$p$q$f")
}

private fun safeUrlDecode(raw: String): String =
    runCatching { java.net.URLDecoder.decode(raw.replace("+", "%2B"), "UTF-8") }.getOrDefault(raw)

fun parseLocalArtifactHref(rawHref: String): LocalArtifactLink? {
    var raw = rawHref.trim()
    if (raw.isEmpty()) return null
    parseLocalhostPreviewHref(raw)?.let { return it }
    var path: String
    var hash = ""
    if (raw.startsWith("file://", ignoreCase = true)) {
        val uri = runCatching { java.net.URI(raw) }.getOrNull()
        if (uri != null) {
            if (!uri.scheme.equals("file", ignoreCase = true)) return null
            if (!uri.host.isNullOrEmpty() && !uri.host.equals("localhost", ignoreCase = true)) return null
            path = uri.path ?: return null
            hash = uri.rawFragment?.let { "#$it" }.orEmpty()
        } else {
            var rest = raw.substring(7)
            if (rest.startsWith("localhost/", ignoreCase = true)) {
                rest = rest.substring(9)
            }
            if (!rest.startsWith("/")) return null
            val idx = rest.indexOf('#')
            if (idx >= 0) {
                hash = rest.substring(idx)
                rest = rest.substring(0, idx)
            }
            if ('?' in rest) return null
            path = safeUrlDecode(rest)
        }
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
    if (targetPath.startsWith("/") || targetPath.startsWith("~/")
        || targetPath.startsWith("http://", ignoreCase = true)
        || targetPath.startsWith("https://", ignoreCase = true)
        || baseFile.startsWith("http://", ignoreCase = true)
        || baseFile.startsWith("https://", ignoreCase = true)
    ) return targetPath
    val slash = baseFile.lastIndexOf('/')
    return if (slash < 0) targetPath else baseFile.substring(0, slash + 1) + targetPath
}

fun extractLocalMarkdownImages(body: String): List<LocalMarkdownImage> {
    if ("![" !in body) return emptyList()
    return markdownImagePattern.findAll(body).mapNotNull { m ->
        val local = parseLocalArtifactHref(m.groupValues[2]) ?: return@mapNotNull null
        if (isLocalhostPreviewUrl(local.path)) return@mapNotNull null
        val alt = m.groupValues[1].ifBlank { local.path.substringAfterLast('/') }
        LocalMarkdownImage(alt, local.path)
    }.distinctBy { it.path }.toList()
}

data class BareHttpSpanRange(val start: Int, val end: Int, val url: String)

private val bareHttpCandidateRegex = Regex("""(?<![a-zA-Z0-9+.-])https?://[\x21-\x7e]+""", RegexOption.IGNORE_CASE)

fun findBareHttpUrls(text: String): List<BareHttpSpanRange> {
    if (!text.contains("http://", ignoreCase = true) && !text.contains("https://", ignoreCase = true)) {
        return emptyList()
    }
    val pairs = listOf('(' to ')', '[' to ']', '{' to '}')
    val out = mutableListOf<BareHttpSpanRange>()
    for (m in bareHttpCandidateRegex.findAll(text)) {
        var candidate = m.value.substringBefore('`').substringBefore('"').substringBefore('\'').substringBefore('<').substringBefore('>')
        var changed = true
        while (changed && candidate.length > 8) {
            changed = false
            val trimmedPunct = candidate.trimEnd('.', ',', ';', '!', '?')
            if (trimmedPunct != candidate) {
                candidate = trimmedPunct
                changed = true
                continue
            }
            if (candidate.endsWith(':') && !candidate.takeLast(6).any { it.isDigit() }) {
                candidate = candidate.dropLast(1)
                changed = true
                continue
            }
            for ((openCh, closeCh) in pairs) {
                if (candidate.endsWith(closeCh)) {
                    val opens = candidate.count { it == openCh }
                    val closes = candidate.count { it == closeCh }
                    if (closes > opens) {
                        candidate = candidate.dropLast(1)
                        changed = true
                        break
                    }
                }
            }
        }
        val uri = runCatching { java.net.URI(candidate) }.getOrNull() ?: continue
        val host = uri.host?.lowercase() ?: if (candidate.contains("[::1]")) "[::1]" else continue
        if ('.' !in host && host != "localhost" && host != "127.0.0.1" && host != "[::1]" && uri.port <= 0) continue
        out.add(BareHttpSpanRange(m.range.first, m.range.first + candidate.length, candidate))
    }
    return out
}
