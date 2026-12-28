package com.studiowire.app

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Matrix
import android.media.MediaMetadataRetriever
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.widget.MediaController
import android.widget.VideoView
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.exifinterface.media.ExifInterface
import androidx.media3.common.Effect
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.Presentation
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

private const val MAX_IMAGE_BYTES = 10 * 1024 * 1024
private const val MAX_IMAGE_SOURCE_BYTES = 32 * 1024 * 1024
private const val IMAGE_COMPRESS_SKIP_BYTES = 360 * 1024
private const val IMAGE_MAX_LONG_EDGE = 2048
private const val IMAGE_LONG_ASPECT_THRESHOLD = 2.5f
private const val IMAGE_LONG_MAX_SHORT_EDGE = 1440
private const val IMAGE_LONG_MAX_EDGE = 8192
private const val IMAGE_LONG_MAX_PIXELS = 8_000_000.0
private const val MAX_DOC_BYTES = 10 * 1024 * 1024
private const val MAX_AUDIO_BYTES = 20 * 1024 * 1024
private const val MAX_VIDEO_UPLOAD_BYTES = 20L * 1024L * 1024L
private const val VIDEO_COMPRESS_SKIP_BYTES = 1_572_864L // 1.5 MiB
private const val VIDEO_MAX_LONG_EDGE = 1280
private const val VIDEO_MAX_SHORT_EDGE = 720

private val IMAGE_EXTS = setOf(".png", ".jpg", ".jpeg", ".webp", ".gif")
private val DECODABLE_IMAGE_EXTS = setOf(".bmp", ".heic", ".heif")
private val VIDEO_EXTS = setOf(".mp4", ".webm", ".mov", ".m4v")
private val AUDIO_EXTS = setOf(".mp3", ".m4a", ".aac", ".wav", ".ogg", ".oga", ".opus", ".flac", ".amr", ".weba")
private val EXTRA_AUDIO_EXTS = setOf(".wma", ".aiff", ".aif")
private val ZIP_OFFICE_EXTS = setOf(".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp", ".epub")
private val OLE_OFFICE_EXTS = setOf(".doc", ".xls", ".ppt")
private val TEXT_DOC_EXTS = setOf(
    ".md", ".markdown", ".mdx", ".txt", ".log", ".rst", ".adoc", ".org",
    ".csv", ".tsv", ".json", ".jsonl", ".ndjson", ".yaml", ".yml", ".toml",
    ".ini", ".cfg", ".conf", ".properties", ".xml", ".html", ".htm",
    ".css", ".scss", ".less", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx",
    ".vue", ".svelte", ".go", ".py", ".kt", ".kts", ".java", ".rs",
    ".c", ".h", ".cpp", ".hpp", ".cc", ".swift", ".rb", ".php",
    ".sh", ".bash", ".zsh", ".sql", ".graphql", ".proto", ".gradle",
)
private val BARE_TEXT_NAMES = setOf("makefile", "dockerfile", "readme", "license", "procfile")

internal fun lowerFileExt(name: String): String {
    val clean = name.trim().substringBefore('?').substringBefore('#')
    val base = clean.substringAfterLast('/').substringAfterLast('\\')
    val dot = base.lastIndexOf('.')
    return if (dot > 0) base.substring(dot).lowercase() else ""
}

internal fun resolveAttachmentKind(explicitKind: String, id: String, name: String): String {
    if (explicitKind == "image" || explicitKind == "video" || explicitKind == "audio" || explicitKind == "document") {
        return explicitKind
    }
    val idExt = lowerFileExt(id)
    if (idExt in IMAGE_EXTS) return "image"
    if (idExt in AUDIO_EXTS) return "audio"
    if (idExt in VIDEO_EXTS) return "video"
    if (idExt.isNotEmpty()) return "document"
    val nameExt = lowerFileExt(name)
    if (nameExt in IMAGE_EXTS) return "image"
    if (nameExt in AUDIO_EXTS) return "audio"
    if (nameExt in VIDEO_EXTS) return "video"
    return "document"
}

internal data class AttachmentBadgeSpec(val tag: String, val bg: Color)

internal fun attachmentBadgeSpec(name: String, id: String = "", kind: String = "document"): AttachmentBadgeSpec {
    val ext = lowerFileExt(name).ifEmpty { lowerFileExt(id) }.removePrefix(".").uppercase()
    if (kind == "video") {
        val label = if (ext.isNotEmpty() && ext.length <= 4) ext else "MP4"
        return AttachmentBadgeSpec(label, Color(0xCC14121B))
    }
    if (kind == "audio") {
        val label = if (ext.isNotEmpty() && ext.length <= 4) ext else "MP3"
        return AttachmentBadgeSpec(label, Color(0xFF5B38C9))
    }
    return when (ext) {
        "PDF" -> AttachmentBadgeSpec("PDF", Color(0xFFC9402C))
        "MD", "MARKDOWN", "MDX" -> AttachmentBadgeSpec("MD", Color(0xFF4F46BA))
        "HTML", "HTM" -> AttachmentBadgeSpec("HTML", Color(0xFFC76A12))
        "JSON", "JSONL", "NDJSON", "YAML", "YML", "TOML", "XML" ->
            AttachmentBadgeSpec(if (ext.length <= 4) ext else "DATA", Color(0xFF0D8267))
        "CSV", "TSV", "XLS", "XLSX", "ODS" ->
            AttachmentBadgeSpec(if (ext == "XLSX") "XLS" else ext, Color(0xFF177E49))
        "DOC", "DOCX", "ODT", "RTF", "EPUB" ->
            AttachmentBadgeSpec(if (ext == "DOCX") "DOC" else ext, Color(0xFF2958B8))
        "PPT", "PPTX", "ODP" -> AttachmentBadgeSpec("PPT", Color(0xFFC76A12))
        "GO", "PY", "TS", "TSX", "JS", "JSX", "KT", "JAVA", "RS", "SH", "SQL",
        "CSS", "SCSS", "C", "CPP", "H", "HPP", "SWIFT", "RB", "PHP", "VUE" ->
            AttachmentBadgeSpec(ext, Color(0xFF6445B8))
        "TXT", "LOG" -> AttachmentBadgeSpec(ext, Color(0xFF514B61))
        else -> AttachmentBadgeSpec(if (ext.isNotEmpty() && ext.length <= 4) ext else "DOC", Color(0xFF514B61))
    }
}

class Photo(
    name: String,
    data: ByteArray = ByteArray(0),
    val kind: String = "image",
    file: File? = null,
    poster: Bitmap? = null,
    compressing: Boolean = false,
    progress: Int = 0,
    val id: String = UUID.randomUUID().toString(),
) {
    var name by mutableStateOf(name)
    var data by mutableStateOf(data)
    var tempFile by mutableStateOf(file)
    var poster by mutableStateOf(poster)
    var compressing by mutableStateOf(compressing)
    var progress by mutableIntStateOf(progress)

    val byteSize: Long get() = tempFile?.length() ?: data.size.toLong()

    fun writeTo(out: OutputStream) {
        val f = tempFile
        if (f != null && f.exists()) {
            f.inputStream().buffered().use { it.copyTo(out) }
        } else {
            out.write(data)
        }
    }

    fun cleanup() {
        runCatching { tempFile?.delete() }
        tempFile = null
    }
}

// One per signed-in account. Paths include the node, media ID and variant.
class ImageCache {
    private val entries = object : android.util.LruCache<String, ByteArray>(24 * 1024 * 1024) {
        override fun sizeOf(key: String, value: ByteArray) = value.size
    }
    // Coalesce identical requests and leave node workers available for chat.
    private val locks = Array(4) { Mutex() }

    suspend fun load(path: String, fetch: suspend () -> ByteArray): ByteArray {
        entries.get(path)?.let { return it }
        return locks[Math.floorMod(path.hashCode(), locks.size)].withLock {
            entries.get(path) ?: fetch().also { entries.put(path, it) }
        }
    }

    fun peek(path: String): ByteArray? = entries.get(path)
}

internal data class VideoProbe(
    val width: Int,
    val height: Int,
    val durationMs: Long,
    val poster: Bitmap?,
)

private fun readBoundedBytes(input: InputStream, maxBytes: Int, onTooLarge: () -> Throwable): ByteArray {
    val output = ByteArrayOutputStream()
    val buffer = ByteArray(32768)
    while (true) {
        val n = input.read(buffer)
        if (n < 0) break
        if (output.size() + n > maxBytes) throw onTooLarge()
        output.write(buffer, 0, n)
    }
    return output.toByteArray()
}

private fun isValidUtf8Text(bytes: ByteArray): Boolean {
    if (bytes.any { it == 0.toByte() }) return false
    return runCatching {
        Charsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
            .decode(ByteBuffer.wrap(bytes))
        true
    }.getOrDefault(false)
}

private fun hasVideoHeader(bytes: ByteArray, fileName: String): Boolean {
    if (bytes.size >= 4 &&
        bytes[0] == 0x1A.toByte() &&
        bytes[1] == 0x45.toByte() &&
        bytes[2] == 0xDF.toByte() &&
        bytes[3] == 0xA3.toByte()
    ) {
        return true
    }
    if (bytes.size >= 12) {
        val box = String(bytes, 4, 4, Charsets.US_ASCII)
        if (box == "ftyp") {
            val brand = String(bytes, 8, 4, Charsets.US_ASCII)
            return brand !in setOf("heic", "heix", "hevc", "hevx", "mif1", "msf1", "avif", "avis", "M4A ", "f4a ", "crx ")
        }
        if (lowerFileExt(fileName) == ".mov" && box in setOf("wide", "moov", "mdat", "free", "skip", "pnot")) {
            return true
        }
    }
    return false
}

internal fun detectAudioExtension(bytes: ByteArray, fileName: String): String {
    val origExt = lowerFileExt(fileName)
    if (bytes.size >= 12 &&
        String(bytes, 0, 4, Charsets.US_ASCII) == "RIFF" &&
        String(bytes, 8, 4, Charsets.US_ASCII) == "WAVE"
    ) {
        return ".wav"
    }
    if (bytes.size >= 4 && String(bytes, 0, 4, Charsets.US_ASCII) == "fLaC") {
        return ".flac"
    }
    if ((bytes.size >= 6 && String(bytes, 0, 6, Charsets.US_ASCII) == "#!AMR\n") ||
        (bytes.size >= 9 && String(bytes, 0, 9, Charsets.US_ASCII) == "#!AMR-WB\n")
    ) {
        return ".amr"
    }
    if (bytes.size >= 4 && String(bytes, 0, 4, Charsets.US_ASCII) == "OggS") {
        val headStr = String(bytes, 0, minOf(bytes.size, 128), Charsets.ISO_8859_1)
        return if (headStr.contains("OpusHead") || origExt == ".opus") ".opus" else ".ogg"
    }
    if (bytes.size >= 4 &&
        bytes[0] == 0x1A.toByte() &&
        bytes[1] == 0x45.toByte() &&
        bytes[2] == 0xDF.toByte() &&
        bytes[3] == 0xA3.toByte() &&
        origExt == ".weba"
    ) {
        return ".weba"
    }
    if (bytes.size >= 12 && String(bytes, 4, 4, Charsets.US_ASCII) == "ftyp") {
        val brand = String(bytes, 8, 4, Charsets.US_ASCII)
        val nonAudio = setOf("heic", "heix", "hevc", "hevx", "mif1", "msf1", "avif", "avis", "crx ", "qt  ")
        if (brand == "M4A " || brand == "M4B " || brand == "f4a " || (origExt == ".m4a" && brand !in nonAudio)) {
            return ".m4a"
        }
    }
    var offset = 0
    var hasValidId3 = false
    if (bytes.size >= 10 &&
        bytes[0] == 'I'.code.toByte() &&
        bytes[1] == 'D'.code.toByte() &&
        bytes[2] == '3'.code.toByte() &&
        (bytes[3].toInt() and 0xFF) <= 4 &&
        ((bytes[6].toInt() or bytes[7].toInt() or bytes[8].toInt() or bytes[9].toInt()) and 0x80) == 0
    ) {
        hasValidId3 = true
        val tagLen = ((bytes[6].toInt() and 0x7F) shl 21) or
            ((bytes[7].toInt() and 0x7F) shl 14) or
            ((bytes[8].toInt() and 0x7F) shl 7) or
            (bytes[9].toInt() and 0x7F)
        offset = 10 + tagLen + if ((bytes[5].toInt() and 0x10) != 0) 10 else 0
    }
    if (offset in 0..(bytes.size - 4)) {
        val b0 = bytes[offset].toInt() and 0xFF
        val b1 = bytes[offset + 1].toInt() and 0xFF
        val b2 = bytes[offset + 2].toInt() and 0xFF
        if (b0 == 0xFF && (b1 and 0xE0) == 0xE0) {
            val layer = (b1 shr 1) and 0x03
            val version = (b1 shr 3) and 0x03
            if (layer == 0 && (b1 and 0xF0) == 0xF0 && (b1 and 0x06) == 0) {
                return ".aac"
            }
            if (layer != 0 && version != 1 && (b2 shr 4) != 0x0F && ((b2 shr 2) and 0x03) != 0x03) {
                return ".mp3"
            }
        }
    }
    if (hasValidId3) {
        return if (origExt == ".aac") ".aac" else ".mp3"
    }
    return ""
}

private fun isValidDocumentPayload(bytes: ByteArray, fileName: String): Boolean {
    val ext = lowerFileExt(fileName)
    if (ext in IMAGE_EXTS || ext in DECODABLE_IMAGE_EXTS || ext in VIDEO_EXTS || ext in AUDIO_EXTS || ext in EXTRA_AUDIO_EXTS) return false
    if (bytes.size >= 5 && String(bytes, 0, 5, Charsets.US_ASCII) == "%PDF-" && (ext.isEmpty() || ext == ".pdf")) {
        return true
    }
    if (bytes.size >= 4 && String(bytes, 0, 4, Charsets.US_ASCII) == "{\\rtf" && (ext.isEmpty() || ext == ".rtf")) {
        return true
    }
    if (bytes.size >= 4 &&
        bytes[0] == 'P'.code.toByte() &&
        bytes[1] == 'K'.code.toByte() &&
        bytes[2] == 3.toByte() &&
        bytes[3] == 4.toByte() &&
        ext in ZIP_OFFICE_EXTS
    ) {
        return true
    }
    val oleMagic = byteArrayOf(0xD0.toByte(), 0xCF.toByte(), 0x11, 0xE0.toByte(), 0xA1.toByte(), 0xB1.toByte(), 0x1A, 0xE1.toByte())
    if (bytes.size >= 8 && bytes.copyOfRange(0, 8).contentEquals(oleMagic) && ext in OLE_OFFICE_EXTS) {
        return true
    }
    if (isValidUtf8Text(bytes)) {
        val base = fileName.trim().substringAfterLast('/').substringAfterLast('\\').lowercase()
        if (ext in TEXT_DOC_EXTS || (ext.isEmpty() && (base.isEmpty() || base in BARE_TEXT_NAMES))) {
            return true
        }
    }
    return false
}

private fun probeVideoMetadata(context: Context, uri: Uri): VideoProbe? {
    val retriever = MediaMetadataRetriever()
    return try {
        retriever.setDataSource(context, uri)
        val width = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0
        val height = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0
        val rotation = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)?.toIntOrNull() ?: 0
        val durationMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
        val rawFrame = runCatching {
            retriever.getFrameAtTime(150_000L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                ?: retriever.getFrameAtTime(0L)
        }.getOrNull()
        val poster = rawFrame?.let { bmp ->
            val maxEdge = maxOf(bmp.width, bmp.height).coerceAtLeast(1)
            if (maxEdge <= 240) bmp
            else {
                val scale = 240f / maxEdge
                Bitmap.createScaledBitmap(
                    bmp,
                    (bmp.width * scale).toInt().coerceAtLeast(1),
                    (bmp.height * scale).toInt().coerceAtLeast(1),
                    true,
                ).also { if (it !== bmp) bmp.recycle() }
            }
        }
        val (dispW, dispH) = if (rotation == 90 || rotation == 270) height to width else width to height
        if (dispW <= 0 || dispH <= 0) null else VideoProbe(dispW, dispH, durationMs, poster)
    } catch (_: Exception) {
        null
    } finally {
        runCatching { retriever.release() }
    }
}

internal sealed interface PickedDraftResult {
    data class Ready(val photo: Photo) : PickedDraftResult
    data class NeedsVideoCompression(
        val placeholder: Photo,
        val uri: Uri,
        val sourceSize: Long,
        val probe: VideoProbe?,
    ) : PickedDraftResult
}

internal fun computeImageTargetDimensions(srcW: Int, srcH: Int): Pair<Int, Int> {
    val w = srcW.coerceAtLeast(1)
    val h = srcH.coerceAtLeast(1)
    val longEdge = maxOf(w, h)
    val shortEdge = minOf(w, h)
    val aspect = longEdge.toFloat() / shortEdge.toFloat()
    val scale = if (aspect <= IMAGE_LONG_ASPECT_THRESHOLD) {
        minOf(1f, IMAGE_MAX_LONG_EDGE.toFloat() / longEdge.toFloat())
    } else {
        minOf(
            1f,
            IMAGE_LONG_MAX_SHORT_EDGE.toFloat() / shortEdge.toFloat(),
            IMAGE_LONG_MAX_EDGE.toFloat() / longEdge.toFloat(),
            kotlin.math.sqrt(IMAGE_LONG_MAX_PIXELS / (w.toDouble() * h.toDouble())).toFloat(),
        )
    }
    return (w * scale).toInt().coerceAtLeast(1) to (h * scale).toInt().coerceAtLeast(1)
}

internal fun isAnimatedWebpBytes(bytes: ByteArray): Boolean {
    if (bytes.size < 21) return false
    if (String(bytes, 0, 4, Charsets.US_ASCII) != "RIFF" ||
        String(bytes, 8, 4, Charsets.US_ASCII) != "WEBP"
    ) {
        return false
    }
    val chunk = String(bytes, 12, 4, Charsets.US_ASCII)
    if (chunk == "VP8X" && (bytes[20].toInt() and 0x02) != 0) return true
    val probeLen = minOf(bytes.size, 64)
    val probe = String(bytes, 12, probeLen - 12, Charsets.ISO_8859_1)
    return probe.contains("ANIM")
}

private fun bitmapUsesTransparency(bmp: Bitmap): Boolean {
    if (!bmp.hasAlpha()) return false
    val w = bmp.width
    val h = bmp.height
    if (w <= 0 || h <= 0) return false
    val stepY = maxOf(1, h / 128)
    val stepX = maxOf(1, w / 128)
    val row = IntArray(w)
    var y = 0
    while (y < h) {
        bmp.getPixels(row, 0, w, 0, y, w, 1)
        var x = 0
        while (x < w) {
            if (((row[x] ushr 24) and 0xFF) < 250) return true
            x += stepX
        }
        y += stepY
    }
    val corners = intArrayOf(
        bmp.getPixel(0, 0),
        bmp.getPixel(w - 1, 0),
        bmp.getPixel(0, h - 1),
        bmp.getPixel(w - 1, h - 1),
    )
    return corners.any { ((it ushr 24) and 0xFF) < 250 }
}

private fun exifMatrix(bytes: ByteArray): Pair<Matrix, Boolean> {
    val orientation = runCatching {
        ExifInterface(bytes.inputStream()).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
    }.getOrDefault(ExifInterface.ORIENTATION_NORMAL)
    val matrix = Matrix()
    var swapped = false
    when (orientation) {
        ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.setScale(-1f, 1f)
        ExifInterface.ORIENTATION_ROTATE_180 -> matrix.setRotate(180f)
        ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.setScale(1f, -1f)
        ExifInterface.ORIENTATION_TRANSPOSE -> {
            matrix.setRotate(90f)
            matrix.postScale(-1f, 1f)
            swapped = true
        }
        ExifInterface.ORIENTATION_ROTATE_90 -> {
            matrix.setRotate(90f)
            swapped = true
        }
        ExifInterface.ORIENTATION_TRANSVERSE -> {
            matrix.setRotate(-90f)
            matrix.postScale(-1f, 1f)
            swapped = true
        }
        ExifInterface.ORIENTATION_ROTATE_270 -> {
            matrix.setRotate(270f)
            swapped = true
        }
    }
    return matrix to swapped
}

internal fun compressPickedImageBytes(
    context: Context,
    rawName: String,
    bytes: ByteArray,
    detectedMime: String?,
): Pair<String, ByteArray> {
    val mime = detectedMime.orEmpty().lowercase()
    val origExt = lowerFileExt(rawName)
    val isDirectSupported = mime in setOf("image/png", "image/jpeg", "image/webp", "image/gif")
    val defaultExt = when (mime) {
        "image/png" -> ".png"
        "image/jpeg" -> ".jpg"
        "image/webp" -> ".webp"
        "image/gif" -> ".gif"
        else -> ".jpg"
    }
    val baseName = rawName.ifBlank { "image$defaultExt" }

    // Keep GIFs and animated WebPs untouched so animations are never flattened.
    if (mime == "image/gif" || origExt == ".gif") {
        if (bytes.size > MAX_IMAGE_BYTES) throw HubError(context.getString(R.string.mobile_size))
        return baseName to bytes
    }
    if ((mime == "image/webp" || origExt == ".webp") && isAnimatedWebpBytes(bytes)) {
        if (bytes.size > MAX_IMAGE_BYTES) throw HubError(context.getString(R.string.mobile_size))
        return baseName to bytes
    }

    val info = bounds(bytes)
    if (info.outWidth <= 0 || info.outHeight <= 0) {
        if (!isDirectSupported) throw HubError(context.getString(R.string.image_types))
        if (bytes.size > MAX_IMAGE_BYTES) throw HubError(context.getString(R.string.mobile_size))
        return baseName to bytes
    }

    val (matrix, swapped) = exifMatrix(bytes)
    val orientedW = if (swapped) info.outHeight else info.outWidth
    val orientedH = if (swapped) info.outWidth else info.outHeight
    val (targetW, targetH) = computeImageTargetDimensions(orientedW, orientedH)
    val needsResize = targetW < orientedW || targetH < orientedH
    if (!needsResize && isDirectSupported && bytes.size <= IMAGE_COMPRESS_SKIP_BYTES && matrix.isIdentity) {
        return baseName to bytes
    }

    val decodeOpts = BitmapFactory.Options().apply {
        inSampleSize = 1
        while ((orientedW / (inSampleSize * 2)) >= targetW && (orientedH / (inSampleSize * 2)) >= targetH) {
            inSampleSize *= 2
        }
    }
    val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOpts)
        ?: if (isDirectSupported && bytes.size <= MAX_IMAGE_BYTES) return baseName to bytes
        else throw HubError(context.getString(R.string.image_types))

    val oriented = if (matrix.isIdentity) decoded else {
        Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true).also {
            if (it !== decoded) decoded.recycle()
        }
    }
    val scaled = if (oriented.width == targetW && oriented.height == targetH) oriented else {
        Bitmap.createScaledBitmap(oriented, targetW, targetH, true).also {
            if (it !== oriented) oriented.recycle()
        }
    }

    val mayHaveAlpha = mime in setOf("image/png", "image/webp") || origExt in setOf(".png", ".webp")
    val hasAlpha = mayHaveAlpha && bitmapUsesTransparency(scaled)
    val out = ByteArrayOutputStream()
    val outExt: String
    if (hasAlpha) {
        @Suppress("DEPRECATION")
        val fmt = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) Bitmap.CompressFormat.WEBP_LOSSY else Bitmap.CompressFormat.WEBP
        scaled.compress(fmt, 86, out)
        outExt = ".webp"
        scaled.recycle()
    } else {
        val toEncode = if (scaled.hasAlpha()) {
            Bitmap.createBitmap(scaled.width, scaled.height, Bitmap.Config.ARGB_8888).also { flat ->
                val c = Canvas(flat)
                c.drawColor(android.graphics.Color.WHITE)
                c.drawBitmap(scaled, 0f, 0f, null)
                scaled.recycle()
            }
        } else {
            scaled
        }
        toEncode.compress(Bitmap.CompressFormat.JPEG, 85, out)
        if (out.size() > MAX_IMAGE_BYTES) {
            out.reset()
            toEncode.compress(Bitmap.CompressFormat.JPEG, 72, out)
        }
        toEncode.recycle()
        outExt = ".jpg"
    }

    val compressed = out.toByteArray()
    if (isDirectSupported && !needsResize && matrix.isIdentity && bytes.size <= MAX_IMAGE_BYTES && compressed.size >= (bytes.size * 95) / 100) {
        return baseName to bytes
    }
    if (compressed.isEmpty() || compressed.size > MAX_IMAGE_BYTES) {
        if (isDirectSupported && bytes.size <= MAX_IMAGE_BYTES) return baseName to bytes
        throw HubError(context.getString(R.string.mobile_size))
    }
    return replaceFileExtension(baseName, outExt, "image") to compressed
}

private fun replaceFileExtension(name: String, nextExt: String, fallbackStem: String = "video"): String {
    val clean = name.trim().ifBlank { "$fallbackStem$nextExt" }
    val dot = clean.lastIndexOf('.')
    return (if (dot > 0) clean.substring(0, dot) else clean) + nextExt
}

internal suspend fun inspectPickedAttachment(context: Context, uri: Uri): PickedDraftResult = withContext(Dispatchers.IO) {
    if (uri.scheme != "content") throw HubError(context.getString(R.string.device_image))
    val resolver = context.contentResolver
    var rawName = ""
    var reportedSize = -1L
    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) {
            val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
            if (nameIdx >= 0 && !cursor.isNull(nameIdx)) rawName = cursor.getString(nameIdx).orEmpty()
            if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) reportedSize = cursor.getLong(sizeIdx)
        }
    }
    val mime = resolver.getType(uri).orEmpty().lowercase()
    val ext = lowerFileExt(rawName)
    val looksAudio = mime.startsWith("audio/") || ext in AUDIO_EXTS
    val looksVideo = !looksAudio && (mime.startsWith("video/") || ext in VIDEO_EXTS)
    if (looksVideo) {
        val displayName = rawName.ifBlank {
            when (mime) {
                "video/webm" -> "video.webm"
                "video/quicktime" -> "video.mov"
                else -> "video.mp4"
            }
        }
        val probe = probeVideoMetadata(context, uri)
        val placeholder = Photo(
            name = displayName,
            kind = "video",
            poster = probe?.poster,
            compressing = true,
            progress = 2,
        )
        return@withContext PickedDraftResult.NeedsVideoCompression(placeholder, uri, reportedSize, probe)
    }

    val looksImage = mime.startsWith("image/") || ext in IMAGE_EXTS || ext in DECODABLE_IMAGE_EXTS
    val limit = when {
        looksImage -> MAX_IMAGE_SOURCE_BYTES
        looksAudio -> MAX_AUDIO_BYTES
        else -> MAX_AUDIO_BYTES
    }
    val sizeErrRes = when {
        looksImage -> R.string.mobile_size
        looksAudio -> R.string.audio_size
        else -> R.string.doc_size
    }
    if (looksImage && reportedSize > MAX_IMAGE_SOURCE_BYTES) throw HubError(context.getString(R.string.mobile_size))
    if (looksAudio && reportedSize > MAX_AUDIO_BYTES) throw HubError(context.getString(R.string.audio_size))
    if (!looksImage && !looksAudio && reportedSize > MAX_AUDIO_BYTES) throw HubError(context.getString(R.string.doc_size))

    val bytes = resolver.openInputStream(uri)?.use { input ->
        readBoundedBytes(input, limit) { HubError(context.getString(sizeErrRes)) }
    } ?: throw HubError(context.getString(R.string.photo_failed))
    if (bytes.isEmpty()) throw HubError(context.getString(R.string.photo_failed))

    val imgInfo = bounds(bytes)
    if (imgInfo.outWidth > 0 && (imgInfo.outMimeType in setOf("image/png", "image/jpeg", "image/webp", "image/gif") || looksImage)) {
        val (finalName, finalBytes) = compressPickedImageBytes(context, rawName, bytes, imgInfo.outMimeType)
        return@withContext PickedDraftResult.Ready(Photo(finalName, finalBytes, kind = "image"))
    }
    if (looksImage) {
        throw HubError(context.getString(R.string.image_types))
    }

    val audioExt = detectAudioExtension(bytes, rawName)
    if (audioExt.isNotEmpty()) {
        if (bytes.size > MAX_AUDIO_BYTES) throw HubError(context.getString(R.string.audio_size))
        return@withContext PickedDraftResult.Ready(Photo(rawName.ifBlank { "audio$audioExt" }, bytes, kind = "audio"))
    }
    if (looksAudio) {
        throw HubError(context.getString(R.string.image_types))
    }

    if (hasVideoHeader(bytes, rawName)) {
        val displayName = rawName.ifBlank { "video.mp4" }
        val probe = probeVideoMetadata(context, uri)
        val placeholder = Photo(
            name = displayName,
            kind = "video",
            poster = probe?.poster,
            compressing = true,
            progress = 2,
        )
        return@withContext PickedDraftResult.NeedsVideoCompression(placeholder, uri, bytes.size.toLong(), probe)
    }

    if (bytes.size > MAX_DOC_BYTES) throw HubError(context.getString(R.string.doc_size))
    val fallbackDocName = rawName.ifBlank {
        when (mime) {
            "application/pdf" -> "document.pdf"
            "application/json" -> "data.json"
            "text/markdown" -> "notes.md"
            "text/html" -> "page.html"
            "text/csv" -> "table.csv"
            else -> if (mime.startsWith("text/")) "notes.txt" else ""
        }
    }
    if (fallbackDocName.isNotEmpty() && isValidDocumentPayload(bytes, fallbackDocName)) {
        return@withContext PickedDraftResult.Ready(Photo(fallbackDocName, bytes, kind = "document"))
    }
    throw HubError(context.getString(R.string.image_types))
}

private suspend fun copyUriToTempFile(context: Context, uri: Uri, suffix: String, maxBytes: Long): File =
    withContext(Dispatchers.IO) {
        val out = File.createTempFile("sw-vid-orig-", suffix, context.cacheDir)
        try {
            val stream = context.contentResolver.openInputStream(uri)
                ?: throw HubError(context.getString(R.string.photo_failed))
            var total = 0L
            stream.use { input ->
                out.outputStream().buffered().use { output ->
                    val buf = ByteArray(32768)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        total += n
                        if (total > maxBytes) throw HubError(context.getString(R.string.video_size))
                        output.write(buf, 0, n)
                    }
                }
            }
            val header = out.inputStream().use { it.readNBytes(64) }
            if (total == 0L || !hasVideoHeader(header, out.name)) {
                throw HubError(context.getString(R.string.image_types))
            }
            out
        } catch (e: Throwable) {
            out.delete()
            throw e
        }
    }

@androidx.annotation.OptIn(UnstableApi::class)
internal suspend fun compressPickedVideo(
    context: Context,
    job: PickedDraftResult.NeedsVideoCompression,
    onProgress: (Int) -> Unit,
): Pair<String, File> {
    val ext = lowerFileExt(job.placeholder.name).let {
        if (it in setOf(".mp4", ".webm", ".mov")) it else ".mp4"
    }
    val probe = job.probe
    val maxEdge = if (probe != null) maxOf(probe.width, probe.height) else 0
    val minEdge = if (probe != null) minOf(probe.width, probe.height) else 0
    val needsResize = maxEdge > VIDEO_MAX_LONG_EDGE || minEdge > VIDEO_MAX_SHORT_EDGE
    val alreadyCompact = job.sourceSize in 1..VIDEO_COMPRESS_SKIP_BYTES && !needsResize && (ext == ".mp4" || ext == ".webm")
    if (alreadyCompact || probe == null) {
        val copied = copyUriToTempFile(context, job.uri, ext, MAX_VIDEO_UPLOAD_BYTES)
        onProgress(100)
        return job.placeholder.name to copied
    }

    val durationSec = (probe.durationMs / 1000.0).coerceAtLeast(1.0)
    val budgetTotalBps = ((18L * 1024L * 1024L * 8L) / durationSec).toLong()
    val targetVideoBitrate = (budgetTotalBps - 96_000L).coerceIn(280_000L, 1_200_000L).toInt()
    val outFile = withContext(Dispatchers.IO) {
        File.createTempFile("sw-vid-comp-", ".mp4", context.cacheDir)
    }

    val transcodeSucceeded = try {
        withContext(Dispatchers.Main) {
            val done = CompletableDeferred<Boolean>()
            val videoSettings = VideoEncoderSettings.Builder().setBitrate(targetVideoBitrate).build()
            val encoderFactory = DefaultEncoderFactory.Builder(context.applicationContext)
                .setRequestedVideoEncoderSettings(videoSettings)
                .build()
            val listener = object : Transformer.Listener {
                override fun onCompleted(composition: Composition, exportResult: ExportResult) {
                    done.complete(true)
                }

                override fun onError(
                    composition: Composition,
                    exportResult: ExportResult,
                    exportException: ExportException,
                ) {
                    done.complete(false)
                }
            }
            val transformer = Transformer.Builder(context.applicationContext)
                .setVideoMimeType(MimeTypes.VIDEO_H264)
                .setAudioMimeType(MimeTypes.AUDIO_AAC)
                .setEncoderFactory(encoderFactory)
                .addListener(listener)
                .build()

            val videoEffects = if (minEdge > VIDEO_MAX_SHORT_EDGE || maxEdge > VIDEO_MAX_LONG_EDGE) {
                val scale = minOf(
                    VIDEO_MAX_LONG_EDGE.toFloat() / maxEdge.coerceAtLeast(1),
                    VIDEO_MAX_SHORT_EDGE.toFloat() / minEdge.coerceAtLeast(1),
                )
                val targetHeight = ((probe.height * scale).toInt().let { it - (it % 2) }).coerceAtLeast(2)
                listOf<Effect>(Presentation.createForHeight(targetHeight))
            } else {
                emptyList()
            }
            val edited = EditedMediaItem.Builder(MediaItem.fromUri(job.uri))
                .setEffects(Effects(emptyList(), videoEffects))
                .build()

            try {
                transformer.start(edited, outFile.absolutePath)
                val holder = ProgressHolder()
                while (isActive && !done.isCompleted) {
                    if (transformer.getProgress(holder) == Transformer.PROGRESS_STATE_AVAILABLE) {
                        onProgress(holder.progress.coerceIn(5, 99))
                    }
                    delay(120)
                }
                done.await()
            } catch (e: CancellationException) {
                withContext(NonCancellable) {
                    runCatching { transformer.cancel() }
                    outFile.delete()
                }
                throw e
            }
        }
    } catch (e: CancellationException) {
        outFile.delete()
        throw e
    } catch (_: Exception) {
        false
    }

    return withContext(Dispatchers.IO) {
        val compSize = if (transcodeSucceeded && outFile.exists()) outFile.length() else 0L
        val canKeepOriginal = job.sourceSize in 1..MAX_VIDEO_UPLOAD_BYTES && !needsResize
        if (compSize in 1..MAX_VIDEO_UPLOAD_BYTES && (!canKeepOriginal || compSize < job.sourceSize)) {
            onProgress(100)
            replaceFileExtension(job.placeholder.name, ".mp4", "video") to outFile
        } else {
            outFile.delete()
            if (job.sourceSize > MAX_VIDEO_UPLOAD_BYTES) {
                throw HubError(context.getString(R.string.video_size))
            }
            val copied = copyUriToTempFile(context, job.uri, ext, MAX_VIDEO_UPLOAD_BYTES)
            onProgress(100)
            job.placeholder.name to copied
        }
    }
}

private fun bounds(bytes: ByteArray) = BitmapFactory.Options().apply {
    inJustDecodeBounds = true
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, this)
}

internal fun decodeBitmap(bytes: ByteArray, max: Int): Bitmap? {
    val options = bounds(bytes)
    options.inJustDecodeBounds = false
    options.inSampleSize = 1
    while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize > max) options.inSampleSize *= 2
    val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) ?: return null
    val angle = runCatching {
        when (ExifInterface(bytes.inputStream()).getAttributeInt(ExifInterface.TAG_ORIENTATION, 1)) {
            3 -> 180f
            6 -> 90f
            8 -> 270f
            else -> 0f
        }
    }.getOrDefault(0f)
    return if (angle == 0f) bitmap else Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height,
        Matrix().apply { postRotate(angle) }, true)
}

private fun formatAttachmentSize(bytes: Long): String = when {
    bytes < 1024L -> "$bytes B"
    bytes < 1024L * 1024L -> String.format(java.util.Locale.US, "%.1f KB", bytes / 1024.0)
    else -> String.format(java.util.Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0))
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun DraftAttachmentTile(photo: Photo, modifier: Modifier) {
    var previewOpen by remember(photo.id) { mutableStateOf(false) }
    when (photo.kind) {
        "video" -> {
            val badge = remember(photo.name) { attachmentBadgeSpec(photo.name, kind = "video") }
            Box(
                modifier
                    .clip(RoundedCornerShape(10.dp))
                    .background(Brush.linearGradient(listOf(Color(0xFF282436), Color(0xFF17151F))))
                    .border(1.dp, Ink.copy(alpha = 0.25f), RoundedCornerShape(10.dp))
                    .clickable(enabled = !photo.compressing && photo.tempFile != null) { previewOpen = true },
                contentAlignment = Alignment.Center,
            ) {
                photo.poster?.let { bmp ->
                    Image(bmp.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                    Box(Modifier.fillMaxSize().background(Color(0x6614121B)))
                }
                if (photo.compressing) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(16.dp),
                            color = Sun,
                            strokeWidth = 2.dp,
                        )
                        if (photo.progress > 0) {
                            Text(
                                "${photo.progress}%",
                                color = Color.White,
                                fontSize = 9.sp,
                                fontWeight = FontWeight.Bold,
                                lineHeight = 11.sp,
                            )
                        }
                    }
                } else {
                    Box(
                        Modifier.size(23.dp).clip(CircleShape).background(Color(0xEBFFFFFF)),
                        contentAlignment = Alignment.Center,
                    ) {
                        WireIcon(R.drawable.ic_play, null, size = 13, tint = Color(0xFF1C1926))
                    }
                }
                Box(
                    Modifier.align(Alignment.BottomStart).padding(4.dp)
                        .clip(RoundedCornerShape(4.dp))
                        .background(badge.bg)
                        .border(0.8.dp, Color.White.copy(alpha = 0.2f), RoundedCornerShape(4.dp))
                        .padding(horizontal = 4.dp, vertical = 1.dp),
                ) {
                    Text(badge.tag, color = Color.White, fontSize = 8.sp, fontWeight = FontWeight.ExtraBold, lineHeight = 10.sp)
                }
            }
            if (previewOpen && photo.tempFile != null) {
                FullscreenDialog({ previewOpen = false }, dark = true) {
                    Box(Modifier.fillMaxSize().background(Color(0xFF101016)).safeDrawingPadding(), contentAlignment = Alignment.Center) {
                        AndroidView(
                            modifier = Modifier.fillMaxWidth().padding(12.dp).clip(RoundedCornerShape(12.dp)),
                            factory = { ctx ->
                                VideoView(ctx).apply {
                                    val controller = MediaController(ctx)
                                    controller.setAnchorView(this)
                                    setMediaController(controller)
                                    setVideoPath(photo.tempFile!!.absolutePath)
                                    start()
                                }
                            },
                        )
                        IconButton({ previewOpen = false }, Modifier.align(Alignment.TopEnd)) {
                            WireIcon(R.drawable.ic_x, stringResource(R.string.close_preview), tint = Color.White)
                        }
                    }
                }
            }
        }
        "audio" -> {
            val context = androidx.compose.ui.platform.LocalContext.current
            val badge = remember(photo.name) { attachmentBadgeSpec(photo.name, kind = "audio") }
            Column(
                modifier
                    .clip(RoundedCornerShape(10.dp))
                    .background(Brush.linearGradient(listOf(Color(0xFFF5F1FF), Color(0xFFEAE3FC))))
                    .border(1.dp, Color(0x405B38C9), RoundedCornerShape(10.dp))
                    .clickable { previewOpen = true }
                    .padding(horizontal = 5.dp, vertical = 4.dp),
                verticalArrangement = Arrangement.SpaceBetween,
            ) {
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        Modifier.clip(RoundedCornerShape(4.dp)).background(badge.bg).padding(horizontal = 4.dp, vertical = 1.dp),
                    ) {
                        Text(badge.tag, color = Color.White, fontSize = 8.5.sp, fontWeight = FontWeight.ExtraBold, lineHeight = 10.sp)
                    }
                    Box(
                        Modifier.size(17.dp).clip(CircleShape).background(Color(0xD9FFFFFF)),
                        contentAlignment = Alignment.Center,
                    ) {
                        WireIcon(R.drawable.ic_music, null, size = 11, tint = Color(0xFF5B38C9))
                    }
                }
                Text(
                    photo.name,
                    color = Color(0xFF271F42),
                    fontSize = 9.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    lineHeight = 11.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (previewOpen) {
                var playing by remember { mutableStateOf(false) }
                var player by remember { mutableStateOf<MediaPlayer?>(null) }
                DisposableEffect(photo.id) {
                    val tmp = runCatching {
                        val ext = lowerFileExt(photo.name).ifBlank { ".mp3" }
                        File.createTempFile("sw-aud-draft-", ext, context.cacheDir).apply { writeBytes(photo.data) }
                    }.getOrNull()
                    val mp = tmp?.let { f ->
                        runCatching {
                            MediaPlayer().apply {
                                setDataSource(f.absolutePath)
                                prepare()
                                setOnCompletionListener { playing = false }
                                start()
                                playing = true
                            }
                        }.getOrNull()
                    }
                    player = mp
                    onDispose {
                        runCatching { mp?.release() }
                        runCatching { tmp?.delete() }
                    }
                }
                AlertDialog(
                    onDismissRequest = { previewOpen = false },
                    title = { Text("${photo.name} (${formatAttachmentSize(photo.byteSize)})", fontSize = 15.sp, fontWeight = FontWeight.Bold) },
                    text = {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            Box(
                                Modifier.size(40.dp).clip(CircleShape).background(Sun).border(1.5.dp, Ink, CircleShape)
                                    .clickable {
                                        val mp = player ?: return@clickable
                                        if (mp.isPlaying) {
                                            mp.pause()
                                            playing = false
                                        } else {
                                            mp.start()
                                            playing = true
                                        }
                                    },
                                contentAlignment = Alignment.Center,
                            ) {
                                WireIcon(if (playing) R.drawable.ic_pause else R.drawable.ic_play, null, size = 17, tint = Ink)
                            }
                            Text(badge.tag, fontWeight = FontWeight.Bold, color = Muted, fontSize = 13.sp)
                        }
                    },
                    confirmButton = {
                        TextButton({ previewOpen = false }) { Text(stringResource(R.string.dismiss)) }
                    },
                )
            }
        }
        "document" -> {
            val badge = remember(photo.name) { attachmentBadgeSpec(photo.name, kind = "document") }
            Column(
                modifier
                    .clip(RoundedCornerShape(10.dp))
                    .background(Color(0xFFFFFDF8))
                    .border(1.dp, Ink.copy(alpha = 0.24f), RoundedCornerShape(10.dp))
                    .clickable { previewOpen = true }
                    .padding(horizontal = 5.dp, vertical = 4.dp),
                verticalArrangement = Arrangement.SpaceBetween,
            ) {
                Box(
                    Modifier.clip(RoundedCornerShape(4.dp)).background(badge.bg).padding(horizontal = 4.dp, vertical = 1.dp),
                ) {
                    Text(badge.tag, color = Color.White, fontSize = 8.5.sp, fontWeight = FontWeight.ExtraBold, lineHeight = 10.sp)
                }
                Text(
                    photo.name,
                    color = Ink,
                    fontSize = 9.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    lineHeight = 11.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (previewOpen) {
                val snippet = remember(photo.id) {
                    val sample = if (photo.data.size > 16384) photo.data.copyOfRange(0, 16384) else photo.data
                    if (isValidUtf8Text(sample)) String(sample, Charsets.UTF_8) else null
                }
                AlertDialog(
                    onDismissRequest = { previewOpen = false },
                    title = { Text("${photo.name} (${formatAttachmentSize(photo.byteSize)})", fontSize = 15.sp, fontWeight = FontWeight.Bold) },
                    text = if (snippet != null) ({
                        Box(Modifier.heightIn(max = 320.dp).verticalScroll(rememberScrollState()).background(Paper, RoundedCornerShape(8.dp)).padding(10.dp)) {
                            Text(snippet, fontFamily = FontFamily.Monospace, fontSize = 12.sp, lineHeight = 17.sp, color = Ink)
                        }
                    }) else null,
                    confirmButton = {
                        TextButton({ previewOpen = false }) { Text(stringResource(R.string.dismiss)) }
                    },
                )
            }
        }
        else -> {
            Thumbnail(photo.id, photo.name, modifier, draft = true) { photo.data }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun SentAttachmentTile(
    attachment: Attachment,
    modifier: Modifier,
    onDoubleTap: (() -> Unit)? = null,
    onOpen: (() -> Unit)? = null,
    imageBytes: suspend (full: Boolean) -> ByteArray,
) {
    when (attachment.resolvedKind) {
        "video" -> {
            val badge = remember(attachment.name, attachment.id) {
                attachmentBadgeSpec(attachment.name, attachment.id, kind = "video")
            }
            Box(
                modifier
                    .clip(RoundedCornerShape(10.dp))
                    .background(Brush.linearGradient(listOf(Color(0xFF282436), Color(0xFF17151F))))
                    .border(1.dp, Ink.copy(alpha = 0.22f), RoundedCornerShape(10.dp))
                    .combinedClickable(
                        onDoubleClick = onDoubleTap,
                        onClick = { onOpen?.invoke() },
                    ),
                contentAlignment = Alignment.Center,
            ) {
                Box(
                    Modifier.size(23.dp).clip(CircleShape).background(Color(0xEBFFFFFF)),
                    contentAlignment = Alignment.Center,
                ) {
                    WireIcon(R.drawable.ic_play, null, size = 13, tint = Color(0xFF1C1926))
                }
                Box(
                    Modifier.align(Alignment.BottomStart).padding(4.dp)
                        .clip(RoundedCornerShape(4.dp))
                        .background(badge.bg)
                        .border(0.8.dp, Color.White.copy(alpha = 0.2f), RoundedCornerShape(4.dp))
                        .padding(horizontal = 4.dp, vertical = 1.dp),
                ) {
                    Text(badge.tag, color = Color.White, fontSize = 8.sp, fontWeight = FontWeight.ExtraBold, lineHeight = 10.sp)
                }
            }
        }
        "audio" -> {
            val badge = remember(attachment.name, attachment.id) {
                attachmentBadgeSpec(attachment.name, attachment.id, kind = "audio")
            }
            Column(
                modifier
                    .clip(RoundedCornerShape(10.dp))
                    .background(Brush.linearGradient(listOf(Color(0xFFF5F1FF), Color(0xFFEAE3FC))))
                    .border(1.dp, Color(0x385B38C9), RoundedCornerShape(10.dp))
                    .combinedClickable(
                        onDoubleClick = onDoubleTap,
                        onClick = { onOpen?.invoke() },
                    )
                    .padding(horizontal = 5.dp, vertical = 4.dp),
                verticalArrangement = Arrangement.SpaceBetween,
            ) {
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        Modifier.clip(RoundedCornerShape(4.dp)).background(badge.bg).padding(horizontal = 4.dp, vertical = 1.dp),
                    ) {
                        Text(badge.tag, color = Color.White, fontSize = 8.5.sp, fontWeight = FontWeight.ExtraBold, lineHeight = 10.sp)
                    }
                    Box(
                        Modifier.size(17.dp).clip(CircleShape).background(Color(0xD9FFFFFF)),
                        contentAlignment = Alignment.Center,
                    ) {
                        WireIcon(R.drawable.ic_music, null, size = 11, tint = Color(0xFF5B38C9))
                    }
                }
                Text(
                    attachment.name,
                    color = Color(0xFF271F42),
                    fontSize = 9.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    lineHeight = 11.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        "document" -> {
            val badge = remember(attachment.name, attachment.id) {
                attachmentBadgeSpec(attachment.name, attachment.id, kind = "document")
            }
            Column(
                modifier
                    .clip(RoundedCornerShape(10.dp))
                    .background(Color(0xFFFFFDF8))
                    .border(1.dp, Ink.copy(alpha = 0.2f), RoundedCornerShape(10.dp))
                    .combinedClickable(
                        onDoubleClick = onDoubleTap,
                        onClick = { onOpen?.invoke() },
                    )
                    .padding(horizontal = 5.dp, vertical = 4.dp),
                verticalArrangement = Arrangement.SpaceBetween,
            ) {
                Box(
                    Modifier.clip(RoundedCornerShape(4.dp)).background(badge.bg).padding(horizontal = 4.dp, vertical = 1.dp),
                ) {
                    Text(badge.tag, color = Color.White, fontSize = 8.5.sp, fontWeight = FontWeight.ExtraBold, lineHeight = 10.sp)
                }
                Text(
                    attachment.name,
                    color = Ink,
                    fontSize = 9.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    lineHeight = 11.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        else -> {
            Thumbnail(
                id = attachment.id,
                name = attachment.name,
                modifier = modifier,
                onDoubleTap = onDoubleTap,
                onOpen = onOpen,
                bytes = imageBytes,
            )
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun Thumbnail(id: String, name: String, modifier: Modifier, draft: Boolean = false,
              fit: Boolean = false, onDoubleTap: (() -> Unit)? = null,
              onOpen: (() -> Unit)? = null, bytes: suspend (full: Boolean) -> ByteArray) {
    var preview by remember(id) { mutableStateOf(false) }
    var retry by remember(id) { mutableIntStateOf(0) }
    var failed by remember(id) { mutableStateOf(false) }
    var image by remember(id) { mutableStateOf<Bitmap?>(null) }
    var fullSize by remember(id) { mutableStateOf<Bitmap?>(null) }
    LaunchedEffect(id, retry, preview) {
        if (!preview) {
            fullSize = null
            if (image != null) return@LaunchedEffect
        }
        failed = false
        try {
            val data = bytes(preview)
            val decoded = withContext(Dispatchers.Default) { decodeBitmap(data, if (preview) 2560 else if (draft) 224 else 768) }
            if (preview) fullSize = decoded else image = decoded
            failed = decoded == null
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            failed = true
        }
    }
    val bitmap = image
    val frame = if (fit) modifier.aspectRatio(bitmap?.let { (it.width.toFloat() / it.height).coerceIn(.6f, 3f) } ?: 1.5f)
        else modifier
    val backgroundAlpha = if (bitmap == null && !failed) {
        val loadingPulse by rememberInfiniteTransition(label = "thumbnail-loading").animateFloat(
            initialValue = 0.05f,
            targetValue = 0.13f,
            animationSpec = infiniteRepeatable(tween(900, easing = LinearEasing), RepeatMode.Reverse),
            label = "thumbnail-pulse",
        )
        loadingPulse
    } else 0.06f
    Box(frame.clip(RoundedCornerShape(10.dp)).background(Ink.copy(alpha = backgroundAlpha))
        .combinedClickable(onDoubleClick = onDoubleTap, onClick = {
            if (failed && onOpen == null) retry++
            else if (onOpen != null) onOpen()
            else preview = true
        }),
        contentAlignment = Alignment.Center) {
        when {
            bitmap != null -> Image(bitmap.asImageBitmap(), name, Modifier.fillMaxSize(),
                contentScale = if (fit) ContentScale.Fit else ContentScale.Crop)
            failed -> Text(stringResource(R.string.retry))
            else -> CircularProgressIndicator(Modifier.size(18.dp), color = Ink.copy(alpha = .55f), strokeWidth = 1.8.dp)
        }
    }
    if (preview) FullscreenDialog({ preview = false }, dark = true) {
        var zoom by remember { mutableFloatStateOf(1f) }
        var pan by remember { mutableStateOf(Offset.Zero) }
        Box(Modifier.fillMaxSize().background(Color(0xFF101016)).safeDrawingPadding(), contentAlignment = Alignment.Center) {
            (fullSize ?: image)?.let {
                Image(it.asImageBitmap(), name, Modifier.fillMaxSize()
                    .pointerInput(Unit) {
                        detectTapGestures(onDoubleTap = { zoom = if (zoom > 1f) 1f else 2.5f; pan = Offset.Zero },
                            onTap = { preview = false })
                    }.pointerInput(Unit) {
                        detectTransformGestures { _, shift, scale, _ ->
                            zoom = (zoom * scale).coerceIn(1f, 6f)
                            val x = size.width * (zoom - 1) / 2
                            val y = size.height * (zoom - 1) / 2
                            pan = Offset((pan.x + shift.x).coerceIn(-x, x), (pan.y + shift.y).coerceIn(-y, y))
                        }
                    }.graphicsLayer { scaleX = zoom; scaleY = zoom; translationX = pan.x; translationY = pan.y })
            }
            if (fullSize == null && !failed) CircularProgressIndicator(color = Sun)
            if (failed) TextButton({ retry++ }) { Text(stringResource(R.string.reload), color = Sun) }
            IconButton({ preview = false }, Modifier.align(Alignment.TopEnd)) { WireIcon(R.drawable.ic_x, stringResource(R.string.close_preview), tint = Color.White) }
        }
    }
}
