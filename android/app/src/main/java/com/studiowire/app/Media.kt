package com.studiowire.app

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.net.Uri
import android.provider.OpenableColumns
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.exifinterface.media.ExifInterface
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

class Photo(val name: String, val data: ByteArray)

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

suspend fun readPhoto(context: Context, uri: Uri): Photo = withContext(Dispatchers.IO) {
    if (uri.scheme != "content") throw HubError(context.getString(R.string.device_image))
    val resolver = context.contentResolver
    val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
        if (it.moveToFirst()) it.getString(0) else null
    } ?: "image"
    val bytes = resolver.openInputStream(uri)?.use { input ->
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(32768)
        while (true) {
            val n = input.read(buffer)
            if (n < 0) break
            if (output.size() + n > 10 * 1024 * 1024) throw HubError(context.getString(R.string.mobile_size))
            output.write(buffer, 0, n)
        }
        output.toByteArray()
    } ?: throw HubError(context.getString(R.string.photo_failed))
    val info = bounds(bytes)
    if (info.outMimeType !in setOf("image/png", "image/jpeg", "image/webp", "image/gif") || info.outWidth <= 0)
        throw HubError(context.getString(R.string.image_types))
    Photo(name, bytes)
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
