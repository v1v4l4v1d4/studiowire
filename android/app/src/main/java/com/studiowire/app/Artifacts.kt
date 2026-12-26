package com.studiowire.app

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.MediaController
import android.widget.Toast
import android.widget.VideoView
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.round
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import java.io.File
import java.util.Locale
import java.util.UUID
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

private data class ArtifactDraft(
    val kind: String,
    val start: Int,
    val end: Int,
    val quote: String,
    val meta: String = "",
    val key: String = UUID.randomUUID().toString(),
)

private data class NormalizedRegion(val x: Float, val y: Float, val w: Float, val h: Float)

private fun formatBytes(bytes: Long): String = when {
    bytes < 1024L -> "$bytes B"
    bytes < 1024L * 1024L -> String.format(Locale.US, "%.1f KB", bytes / 1024.0)
    else -> String.format(Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0))
}

private fun formatTimestamp(seconds: Double): String {
    val total = max(0, seconds.toInt())
    return String.format(Locale.US, "%02d:%02d", total / 60, total % 60)
}

private fun round5(v: Float): Double = (v.coerceIn(0f, 1f) * 100000.0).roundToInt() / 100000.0

private fun parseRegionMeta(raw: String): NormalizedRegion? {
    if (raw.isBlank()) return null
    return runCatching {
        val j = JSONObject(raw)
        val x = j.getDouble("x").toFloat()
        val y = j.getDouble("y").toFloat()
        val w = j.getDouble("w").toFloat()
        val h = j.getDouble("h").toFloat()
        if (!x.isFinite() || !y.isFinite() || !w.isFinite() || !h.isFinite() || w <= 0f || h <= 0f) null
        else NormalizedRegion(x.coerceIn(0f, 1f), y.coerceIn(0f, 1f), w.coerceIn(0f, 1f), h.coerceIn(0f, 1f))
    }.getOrNull()
}

@Composable
internal fun ArtifactViewer(
    request: ArtifactRequest,
    api: Hub.Api,
    room: Room,
    draft: Draft,
    onNavigate: (ArtifactRequest) -> Unit,
    onChanged: () -> Unit,
    close: () -> Unit,
) {
    val context = LocalContext.current
    val switchHint = stringResource(R.string.switch_source)
    val editable = !room.archived && !draft.sending && request.messageId > 0L
    var artifact by remember(request) { mutableStateOf<ArtifactData?>(null) }
    var loading by remember(request) { mutableStateOf(true) }
    var loadError by remember(request) { mutableStateOf("") }
    var mode by remember(request) { mutableStateOf("preview") }
    var regionMode by remember(request) { mutableStateOf(false) }
    var writing by remember(request) { mutableStateOf<ArtifactDraft?>(null) }
    var selectedNotes by remember(request) { mutableStateOf<List<Long>?>(null) }
    val selection = remember(request, mode) { ReaderSelection() }
    val selecting = editable && selection.active

    LaunchedEffect(request) {
        loading = true
        loadError = ""
        artifact = null
        try {
            val loaded = api.artifact(room.id, request.path, request.sender)
            artifact = loaded
            mode = when {
                request.line != null && loaded.kind in setOf("text", "markdown", "html") -> "source"
                loaded.kind == "text" -> "source"
                else -> "preview"
            }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            loadError = e.notice(context)
        } finally {
            loading = false
        }
    }

    val current = artifact
    val displayTitle = request.nameHint?.takeIf { it.isNotBlank() }
        ?: current?.name?.takeIf { it.isNotBlank() }
        ?: request.path.substringAfterLast('/').ifBlank { request.path }
    val displayPath = current?.path ?: request.path
    val isSourceView = current != null && (current.kind == "text" || (current.kind in setOf("markdown", "html") && mode == "source"))

    FullscreenDialog(close, enabled = !selecting) {
        BackHandler(enabled = selecting, onBack = selection::clear)
        Column(Modifier.screen(Color.White)) {
            Row(
                Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(Modifier.weight(1f)) {
                    Text(displayTitle, fontWeight = FontWeight.Bold, fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (current != null) Text(formatBytes(current.size), color = Muted, fontSize = 11.sp)
                }
                if (selecting) {
                    TextButton(selection::clear) { Text(stringResource(R.string.clear_selection)) }
                } else if (current != null && current.kind in setOf("markdown", "html")) {
                    Row(Modifier.panel(Paper, 10, false).padding(2.dp), verticalAlignment = Alignment.CenterVertically) {
                        ModeChip(stringResource(R.string.preview), mode == "preview") {
                            selection.clear(); regionMode = false; mode = "preview"
                        }
                        ModeChip(stringResource(R.string.artifact_code), mode == "source") {
                            selection.clear(); regionMode = false; mode = "source"
                        }
                    }
                }
                IconButton(close) { WireIcon(R.drawable.ic_x, stringResource(R.string.dismiss)) }
            }

            Row(
                Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Row(
                    Modifier.weight(1f).clip(RoundedCornerShape(9.dp)).background(Paper)
                        .clickable { context.copy(displayPath) }.padding(horizontal = 10.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(displayPath, Modifier.weight(1f), color = Muted, fontSize = 11.sp, fontFamily = FontFamily.Monospace,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(stringResource(R.string.copy), Modifier.padding(start = 8.dp), color = MentionBlue,
                        fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                }
                if (current?.kind == "html" && mode == "preview" && editable) {
                    Row(
                        Modifier.panel(if (regionMode) Lilac else Color.White, 10, regionMode)
                            .clickable { regionMode = !regionMode }.padding(horizontal = 10.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(stringResource(R.string.artifact_select_region), fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
                if (current != null && current.comments.isNotEmpty()) {
                    NoteChip(current.comments.size) {
                        selection.clear()
                        selectedNotes = emptyList()
                    }
                }
            }
            HorizontalDivider(color = Ink.copy(alpha = .12f))

            Box(Modifier.fillMaxWidth().weight(1f)) {
                when {
                    loading -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            CircularProgressIndicator(Modifier.size(28.dp))
                            Text(stringResource(R.string.artifact_loading), color = Muted, fontSize = 13.sp)
                        }
                    }
                    loadError.isNotEmpty() -> ArtifactNotice(stringResource(R.string.artifact_load_failed), loadError, displayPath)
                    current == null -> Unit
                    current.kind == "unsupported" -> ArtifactNotice(
                        stringResource(R.string.artifact_unsupported_title),
                        current.reason.ifBlank { stringResource(R.string.artifact_unsupported_hint) },
                        current.path
                    )
                    isSourceView -> ArtifactSourceStage(
                        artifact = current,
                        targetLine = request.line,
                        targetEndLine = request.endLine,
                        editable = editable,
                        selection = selection,
                        selecting = selecting && writing == null && selectedNotes == null,
                        writingPassage = writing?.takeIf { it.end > it.start }?.let { Passage(it.start, it.end, it.quote, it.key) },
                        onOpenNotes = { selectedNotes = it },
                        onComment = {
                            val p = selection.takePassage()
                            if (p == null) Toast.makeText(context, switchHint, Toast.LENGTH_SHORT).show()
                            else writing = ArtifactDraft(current.kind, p.start, p.end, p.quote, """{"mode":"source"}""", p.key)
                        }
                    )
                    current.kind == "markdown" -> ArtifactMarkdownStage(
                        artifact = current,
                        editable = editable,
                        selection = selection,
                        selecting = selecting && writing == null && selectedNotes == null,
                        onNavigate = { link ->
                            onNavigate(ArtifactRequest(
                                path = resolveSiblingPath(current.path, link.path),
                                sender = request.sender,
                                messageId = request.messageId,
                                line = link.line,
                                endLine = link.endLine,
                            ))
                        },
                        onComment = {
                            val p = selection.takePassage()
                            if (p == null) Toast.makeText(context, switchHint, Toast.LENGTH_SHORT).show()
                            else writing = ArtifactDraft("markdown", 0, 0, p.quote, """{"mode":"preview"}""", p.key)
                        }
                    )
                    current.kind == "html" -> ArtifactHtmlStage(
                        artifact = current,
                        regionMode = regionMode,
                        editable = editable,
                        onPick = { draftPick -> if (editable) writing = draftPick },
                        onOpenNotes = { ids -> selectedNotes = ids }
                    )
                    current.kind == "image" -> ArtifactImageStage(
                        artifact = current,
                        request = request,
                        api = api,
                        roomId = room.id,
                        editable = editable,
                        onOpenNotes = { ids -> selectedNotes = ids },
                        onCommentRegion = { draftPick -> writing = draftPick }
                    )
                    current.kind == "video" -> ArtifactVideoStage(
                        artifact = current,
                        request = request,
                        api = api,
                        roomId = room.id,
                        editable = editable,
                        onCommentTime = { draftPick -> writing = draftPick }
                    )
                }
            }
        }

        writing?.let { pending ->
            NoteWriter(Passage(pending.start, pending.end, pending.quote, pending.key), { writing = null }) { text ->
                val target = artifact ?: return@NoteWriter
                val note = api.artifactComment(
                    room = room.id,
                    message = request.messageId,
                    targetPath = target.path,
                    targetKind = pending.kind,
                    targetMeta = pending.meta,
                    start = pending.start,
                    end = pending.end,
                    quote = pending.quote,
                    text = text,
                    key = pending.key,
                )
                artifact = target.copy(comments = target.comments.filterNot { it.id == note.id } + note)
                draft.attach(note)
                onChanged()
            }
        }

        selectedNotes?.let { ids ->
            val target = artifact
            if (target != null) {
                NoteList(
                    title = stringResource(R.string.artifact_comments),
                    notes = target.comments.filter { ids.isEmpty() || it.id in ids },
                    draft = draft,
                    remove = if (!editable) null else { note ->
                        api.deleteComment(room.id, note.id)
                        artifact = target.copy(comments = target.comments.filterNot { it.id == note.id })
                        draft.detach(note)
                        onChanged()
                    }
                ) { selectedNotes = null }
            }
        }
    }
}

@Composable
private fun ModeChip(text: String, active: Boolean, onClick: () -> Unit) {
    Box(
        Modifier.clip(RoundedCornerShape(8.dp))
            .background(if (active) Ink else Color.Transparent)
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 5.dp),
        contentAlignment = Alignment.Center
    ) {
        Text(text, color = if (active) Color.White else Ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun ArtifactNotice(title: String, detail: String, path: String) {
    val context = LocalContext.current
    Column(
        Modifier.fillMaxSize().padding(28.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Text(title, fontWeight = FontWeight.Bold, fontSize = 17.sp, textAlign = TextAlign.Center)
        if (detail.isNotBlank()) Text(detail, Modifier.padding(top = 8.dp), color = Muted, fontSize = 14.sp, textAlign = TextAlign.Center)
        Text(
            path,
            Modifier.padding(top = 14.dp).panel(Paper, 10, false).clickable { context.copy(path) }.padding(12.dp, 8.dp),
            fontSize = 12.sp, fontFamily = FontFamily.Monospace, color = Ink
        )
    }
}

@Composable
private fun ArtifactSourceStage(
    artifact: ArtifactData,
    targetLine: Int?,
    targetEndLine: Int?,
    editable: Boolean,
    selection: ReaderSelection,
    selecting: Boolean,
    writingPassage: Passage?,
    onOpenNotes: (List<Long>) -> Unit,
    onComment: () -> Unit,
) {
    val density = LocalDensity.current
    val vScroll = rememberScrollState()
    val hScroll = rememberScrollState()
    var viewportOrigin by remember { mutableStateOf(IntOffset.Zero) }
    var textOrigin by remember { mutableStateOf(IntOffset.Zero) }
    val lines = remember(artifact.content) { artifact.content.split('\n') }
    val lastTarget = if (targetLine != null && targetEndLine != null && targetEndLine >= targetLine) targetEndLine else targetLine
    val sourceNotes = remember(artifact.comments, artifact.kind) {
        artifact.comments.filter { it.targetKind == artifact.kind && it.end > it.start }
    }

    LaunchedEffect(targetLine, lines.size) {
        if (targetLine != null && targetLine > 1) {
            val approxLinePx = with(density) { 19.dp.toPx() }
            val targetPx = ((targetLine - 3).coerceAtLeast(0) * approxLinePx).roundToInt()
            vScroll.scrollTo(targetPx)
        }
    }

    Column(Modifier.fillMaxSize().background(Color(0xFFFBFAF7))) {
        Box(
            Modifier.fillMaxWidth().weight(1f).onGloballyPositioned {
                viewportOrigin = it.positionInRoot().round()
            }
        ) {
            Row(Modifier.fillMaxSize().verticalScroll(vScroll).padding(vertical = 8.dp)) {
                Column(Modifier.width(46.dp).background(Color(0xFFF3F1EB)).padding(end = 8.dp)) {
                    for (i in 1..lines.size) {
                        val isTarget = targetLine != null && i in targetLine..(lastTarget ?: targetLine)
                        Box(
                            Modifier.fillMaxWidth()
                                .background(if (isTarget) Color(0xFFFFEDAA) else Color.Transparent)
                                .padding(start = 4.dp),
                            contentAlignment = Alignment.CenterEnd
                        ) {
                            Text(
                                i.toString(),
                                fontSize = 13.sp,
                                lineHeight = (13 * 1.18).sp,
                                fontFamily = FontFamily.Monospace,
                                color = if (isTarget) Color(0xFF6E4A00) else Color(0xFF9D97A6),
                            )
                        }
                    }
                }
                Box(Modifier.weight(1f).horizontalScroll(hScroll).padding(horizontal = 10.dp)) {
                    RichText(
                        markdown = rememberMarkdown(13),
                        body = artifact.content,
                        collapsed = false,
                        modifier = Modifier.onGloballyPositioned { textOrigin = it.positionInRoot().round() },
                        fontSize = 13,
                        raw = true,
                        monospace = true,
                        notes = sourceNotes,
                        onHighlight = onOpenNotes,
                        selection = selection.takeIf { editable },
                        writing = writingPassage,
                    )
                }
            }
            if (selecting && !selection.hidden && !vScroll.isScrollInProgress && !hScroll.isScrollInProgress) {
                selection.bounds?.let { bounds ->
                    ReaderToolbar(selection, bounds.translate(textOrigin - viewportOrigin), onComment)
                }
            }
        }
        if (editable) {
            Text(stringResource(R.string.artifact_text_hint),
                Modifier.fillMaxWidth().background(Paper).padding(horizontal = 14.dp, vertical = 7.dp),
                color = Muted, fontSize = 11.sp)
        }
    }
}

@Composable
private fun ArtifactMarkdownStage(
    artifact: ArtifactData,
    editable: Boolean,
    selection: ReaderSelection,
    selecting: Boolean,
    onNavigate: (LocalArtifactLink) -> Unit,
    onComment: () -> Unit,
) {
    val scroll = rememberScrollState()
    var viewportOrigin by remember { mutableStateOf(IntOffset.Zero) }
    var textOrigin by remember { mutableStateOf(IntOffset.Zero) }
    Box(
        Modifier.fillMaxWidth().fillMaxHeight().onGloballyPositioned {
            viewportOrigin = it.positionInRoot().round()
        }
    ) {
        Column(Modifier.fillMaxSize().verticalScroll(scroll).padding(16.dp)) {
            RichText(
                markdown = rememberMarkdown(16),
                body = artifact.content,
                collapsed = false,
                modifier = Modifier.fillMaxWidth().onGloballyPositioned { textOrigin = it.positionInRoot().round() },
                fontSize = 16,
                onOpenLink = onNavigate,
                selection = selection.takeIf { editable },
            )
        }
        if (selecting && !selection.hidden && !scroll.isScrollInProgress) {
            selection.bounds?.let { bounds ->
                ReaderToolbar(selection, bounds.translate(textOrigin - viewportOrigin), onComment)
            }
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun ArtifactHtmlStage(
    artifact: ArtifactData,
    regionMode: Boolean,
    editable: Boolean,
    onPick: (ArtifactDraft) -> Unit,
    onOpenNotes: (List<Long>) -> Unit,
) {
    val mainHandler = remember { Handler(Looper.getMainLooper()) }
    val onPickLatest by rememberUpdatedState(onPick)
    val onOpenLatest by rememberUpdatedState(onOpenNotes)
    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var ready by remember { mutableStateOf(false) }

    val marksJson = remember(artifact.comments) {
        val arr = JSONArray()
        for (c in artifact.comments) {
            val item = JSONObject().put("id", c.id).put("quote", c.quote)
            if (c.targetMeta.isNotBlank()) runCatching { item.put("meta", JSONObject(c.targetMeta)) }
            arr.put(item)
        }
        arr.toString()
    }

    fun syncFrame(view: WebView) {
        val payload = JSONObject()
            .put("html", artifact.content)
            .put("regionMode", regionMode && editable)
            .put("marks", JSONArray(marksJson))
            .toString()
        view.evaluateJavascript("window.__swUpdate && window.__swUpdate($payload);", null)
    }

    LaunchedEffect(webViewRef, ready, artifact.content, marksJson, regionMode, editable) {
        val view = webViewRef ?: return@LaunchedEffect
        if (ready) syncFrame(view)
    }

    Column(Modifier.fillMaxSize()) {
        AndroidView(
            modifier = Modifier.fillMaxWidth().weight(1f),
            factory = { ctx ->
                WebView(ctx).apply {
                    settings.javaScriptEnabled = true
                    settings.allowFileAccess = false
                    settings.allowContentAccess = false
                    settings.domStorageEnabled = false
                    settings.setSupportZoom(true)
                    settings.builtInZoomControls = true
                    settings.displayZoomControls = false
                    addJavascriptInterface(object {
                        @JavascriptInterface
                        fun onReady() {
                            mainHandler.post { ready = true }
                        }
                        @JavascriptInterface
                        fun onSelectText(quote: String, selector: String) {
                            val clean = quote.trim()
                            if (clean.isEmpty()) return
                            val meta = JSONObject().put("mode", "text").put("selector", selector.take(240)).toString()
                            mainHandler.post { onPickLatest(ArtifactDraft("html", 0, 0, clean.take(2000), meta)) }
                        }
                        @JavascriptInterface
                        fun onSelectRegion(quote: String, metaRaw: String) {
                            val clean = quote.trim().ifEmpty { "region" }
                            mainHandler.post { onPickLatest(ArtifactDraft("html", 0, 0, clean.take(240), metaRaw.take(1000))) }
                        }
                        @JavascriptInterface
                        fun onOpenPin(id: Long) {
                            mainHandler.post { onOpenLatest(listOf(id)) }
                        }
                    }, "StudioWireBridge")
                    webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(view: WebView?, req: WebResourceRequest?): Boolean {
                            val url = req?.url ?: return true
                            if (url.scheme in listOf("http", "https")) {
                                runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, url)) }
                            }
                            return true
                        }
                    }
                    webViewRef = this
                    loadDataWithBaseURL("about:blank", ANDROID_HTML_HARNESS, "text/html", "UTF-8", null)
                }
            }
        )
        if (editable) {
            Text(stringResource(R.string.artifact_html_hint),
                Modifier.fillMaxWidth().background(Paper).padding(horizontal = 14.dp, vertical = 7.dp),
                color = Muted, fontSize = 11.sp)
        }
    }
}

@Composable
private fun ArtifactImageStage(
    artifact: ArtifactData,
    request: ArtifactRequest,
    api: Hub.Api,
    roomId: String,
    editable: Boolean,
    onOpenNotes: (List<Long>) -> Unit,
    onCommentRegion: (ArtifactDraft) -> Unit,
) {
    val wholeLabel = stringResource(R.string.artifact_whole_image)
    var rawBytes by remember(artifact.path, request.mediaId) { mutableStateOf<ByteArray?>(null) }
    var bitmap by remember(artifact.path, request.mediaId) { mutableStateOf<Bitmap?>(null) }
    var failed by remember(artifact.path, request.mediaId) { mutableStateOf(false) }
    var region by remember(artifact.path) { mutableStateOf<NormalizedRegion?>(null) }
    var boxSize by remember { mutableStateOf(IntSize.Zero) }
    val isSvg = artifact.mime.contains("svg", ignoreCase = true) || artifact.path.endsWith(".svg", ignoreCase = true)

    LaunchedEffect(artifact.path, request.mediaId) {
        failed = false
        try {
            val bytes = if (request.mediaId != null) api.image(request.mediaId, full = true)
            else api.artifactRaw(roomId, artifact.path, request.sender, thumb = false)
            rawBytes = bytes
            if (!isSvg) {
                val decoded = withContext(Dispatchers.Default) { decodeBitmap(bytes, 2560) }
                bitmap = decoded
                if (decoded == null) failed = true
            }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            failed = true
        }
    }

    val marks = remember(artifact.comments) {
        artifact.comments.mapIndexedNotNull { index, note ->
            parseRegionMeta(note.targetMeta)?.let { Triple(index + 1, note, it) }
        }
    }

    Column(Modifier.fillMaxSize().background(Paper)) {
        if (editable && (bitmap != null || (isSvg && rawBytes != null))) {
            val r = region ?: NormalizedRegion(0f, 0f, 1f, 1f)
            val whole = r.x == 0f && r.y == 0f && r.w >= 0.999f && r.h >= 0.999f
            val quoteText = if (whole) wholeLabel else stringResource(
                R.string.artifact_image_region,
                (r.x * 100).roundToInt(), (r.y * 100).roundToInt(),
                (r.w * 100).roundToInt(), (r.h * 100).roundToInt()
            )
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.End
            ) {
                Row(
                    Modifier.panel(Sun, 10).clickable {
                        val meta = JSONObject()
                            .put("x", round5(r.x)).put("y", round5(r.y))
                            .put("w", round5(r.w)).put("h", round5(r.h))
                            .toString()
                        onCommentRegion(ArtifactDraft("image", 0, 0, quoteText, meta))
                        region = null
                    }.padding(horizontal = 12.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    WireIcon(R.drawable.ic_message_square_text, size = 15)
                    Text(stringResource(R.string.artifact_comment_image), Modifier.padding(start = 6.dp),
                        fontSize = 12.sp, fontWeight = FontWeight.Bold)
                }
            }
        }

        Box(Modifier.fillMaxWidth().weight(1f).padding(12.dp), contentAlignment = Alignment.Center) {
            when {
                failed -> Text(stringResource(R.string.artifact_load_failed), color = Red)
                bitmap == null && (!isSvg || rawBytes == null) -> CircularProgressIndicator(Modifier.size(28.dp))
                else -> {
                    val ratio = bitmap?.let { (it.width.toFloat() / it.height.toFloat()).coerceIn(0.35f, 3.2f) } ?: 1.35f
                    Box(
                        Modifier.fillMaxWidth().aspectRatio(ratio, matchHeightConstraintsFirst = false)
                            .clip(RoundedCornerShape(10.dp)).background(Color.White)
                            .onSizeChanged { boxSize = it }
                            .then(if (!editable) Modifier else Modifier
                                .pointerInput(Unit) {
                                    detectTapGestures { offset ->
                                        if (boxSize.width > 0 && boxSize.height > 0) {
                                            val s = 0.08f
                                            val x = (offset.x / boxSize.width - s / 2f).coerceIn(0f, 1f - s)
                                            val y = (offset.y / boxSize.height - s / 2f).coerceIn(0f, 1f - s)
                                            region = NormalizedRegion(x, y, s, s)
                                        }
                                    }
                                }
                                .pointerInput(Unit) {
                                    var start = Offset.Zero
                                    detectDragGestures(
                                        onDragStart = { start = it },
                                        onDrag = { change, _ ->
                                            change.consume()
                                            if (boxSize.width > 0 && boxSize.height > 0) {
                                                val ax = (min(start.x, change.position.x) / boxSize.width).coerceIn(0f, 1f)
                                                val ay = (min(start.y, change.position.y) / boxSize.height).coerceIn(0f, 1f)
                                                val bx = (max(start.x, change.position.x) / boxSize.width).coerceIn(0f, 1f)
                                                val by = (max(start.y, change.position.y) / boxSize.height).coerceIn(0f, 1f)
                                                region = NormalizedRegion(ax, ay, max(0.02f, bx - ax), max(0.02f, by - ay))
                                            }
                                        }
                                    )
                                }
                            )
                    ) {
                        val bmp = bitmap
                        if (bmp != null) {
                            Image(bmp.asImageBitmap(), artifact.name, Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
                        } else if (isSvg && rawBytes != null) {
                            val b64 = remember(rawBytes) { Base64.encodeToString(rawBytes, Base64.NO_WRAP) }
                            AndroidView(
                                modifier = Modifier.fillMaxSize(),
                                factory = { ctx ->
                                    WebView(ctx).apply {
                                        settings.allowFileAccess = false
                                        settings.allowContentAccess = false
                                        isVerticalScrollBarEnabled = false
                                        isHorizontalScrollBarEnabled = false
                                        setOnTouchListener { _, _ -> true }
                                        loadDataWithBaseURL(
                                            "about:blank",
                                            """<!doctype html><style>html,body{margin:0;width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:#fff}img{max-width:100%;max-height:100%;object-fit:contain}</style><img src="data:image/svg+xml;base64,$b64">""",
                                            "text/html", "UTF-8", null
                                        )
                                    }
                                }
                            )
                        }
                        val density = LocalDensity.current
                        for ((num, note, m) in marks) {
                            if (boxSize.width > 0 && boxSize.height > 0) {
                                val leftDp = with(density) { (m.x * boxSize.width).toDp() }
                                val topDp = with(density) { (m.y * boxSize.height).toDp() }
                                val wDp = with(density) { (m.w.coerceAtMost(1f - m.x) * boxSize.width).coerceAtLeast(16f).toDp() }
                                val hDp = with(density) { (m.h.coerceAtMost(1f - m.y) * boxSize.height).coerceAtLeast(16f).toDp() }
                                Box(
                                    Modifier.offset(leftDp, topDp).size(wDp, hDp)
                                        .background(Color(0x3DFFDC62), RoundedCornerShape(4.dp))
                                        .border(2.dp, Color(0xFFE59400), RoundedCornerShape(4.dp))
                                        .clickable { onOpenNotes(listOf(note.id)) }
                                )
                                Box(
                                    Modifier.offset((leftDp - 9.dp).coerceAtLeast(0.dp), (topDp - 10.dp).coerceAtLeast(0.dp))
                                        .size(22.dp).clip(CircleShape).background(Sun).border(1.5.dp, Ink, CircleShape)
                                        .clickable { onOpenNotes(listOf(note.id)) },
                                    contentAlignment = Alignment.Center
                                ) {
                                    Text(num.toString(), fontSize = 11.sp, fontWeight = FontWeight.Bold, color = Ink)
                                }
                            }
                        }
                        region?.let { r ->
                            if (boxSize.width > 0 && boxSize.height > 0) {
                                val leftDp = with(density) { (r.x * boxSize.width).toDp() }
                                val topDp = with(density) { (r.y * boxSize.height).toDp() }
                                val wDp = with(density) { (r.w * boxSize.width).toDp() }
                                val hDp = with(density) { (r.h * boxSize.height).toDp() }
                                Box(
                                    Modifier.offset(leftDp, topDp).size(wDp, hDp)
                                        .background(Color(0x33FFDC62), RoundedCornerShape(4.dp))
                                        .border(2.dp, Color(0xFFD18C00), RoundedCornerShape(4.dp))
                                )
                            }
                        }
                    }
                }
            }
        }
        if (editable) {
            Text(stringResource(R.string.artifact_image_hint),
                Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 7.dp),
                color = Muted, fontSize = 11.sp, textAlign = TextAlign.Center)
        }
    }
}

@Composable
private fun ArtifactVideoStage(
    artifact: ArtifactData,
    request: ArtifactRequest,
    api: Hub.Api,
    roomId: String,
    editable: Boolean,
    onCommentTime: (ArtifactDraft) -> Unit,
) {
    val context = LocalContext.current
    var tempFile by remember(artifact.path) { mutableStateOf<File?>(null) }
    var failed by remember(artifact.path) { mutableStateOf(false) }
    var videoViewRef by remember { mutableStateOf<VideoView?>(null) }

    DisposableEffect(artifact.path) {
        onDispose { tempFile?.delete() }
    }

    LaunchedEffect(artifact.path) {
        failed = false
        try {
            val bytes = api.artifactRaw(roomId, artifact.path, request.sender, thumb = false, cacheable = false)
            val ext = artifact.path.substringAfterLast('.', "mp4").take(6)
            val file = withContext(Dispatchers.IO) {
                File.createTempFile("sw-video-", ".$ext", context.cacheDir).apply { writeBytes(bytes) }
            }
            tempFile = file
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            failed = true
        }
    }

    Column(Modifier.fillMaxSize().background(Paper)) {
        if (editable && tempFile != null) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp), horizontalArrangement = Arrangement.End) {
                Row(
                    Modifier.panel(Sun, 10).clickable {
                        val sec = ((videoViewRef?.currentPosition ?: 0) / 1000.0 * 1000.0).roundToInt() / 1000.0
                        videoViewRef?.pause()
                        val quote = formatTimestamp(sec)
                        onCommentTime(ArtifactDraft("video", 0, 0, quote, JSONObject().put("time", sec).toString()))
                    }.padding(horizontal = 12.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    WireIcon(R.drawable.ic_message_square_text, size = 15)
                    Text(stringResource(R.string.artifact_comment_time), Modifier.padding(start = 6.dp),
                        fontSize = 12.sp, fontWeight = FontWeight.Bold)
                }
            }
        }
        Box(Modifier.fillMaxWidth().weight(1f).padding(12.dp), contentAlignment = Alignment.Center) {
            val file = tempFile
            when {
                failed -> Text(stringResource(R.string.artifact_load_failed), color = Red)
                file == null -> CircularProgressIndicator(Modifier.size(28.dp))
                else -> AndroidView(
                    modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)),
                    factory = { ctx ->
                        VideoView(ctx).apply {
                            val controller = MediaController(ctx)
                            controller.setAnchorView(this)
                            setMediaController(controller)
                            setVideoPath(file.absolutePath)
                            videoViewRef = this
                            seekTo(1)
                        }
                    }
                )
            }
        }
        if (editable) {
            Text(stringResource(R.string.artifact_video_hint),
                Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 7.dp),
                color = Muted, fontSize = 11.sp, textAlign = TextAlign.Center)
        }
    }
}

private const val ANDROID_HTML_HARNESS = """<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style id="sw-base">
html.sw-region,html.sw-region *{user-select:none!important;-webkit-user-select:none!important}
.sw-overlay{position:absolute;left:0;top:0;pointer-events:none;z-index:2147483647}
.sw-box{position:absolute;box-sizing:border-box;border:2px solid #e9a400;border-radius:6px;background:rgba(255,220,98,.22);pointer-events:none}
.sw-pin{position:absolute;display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:22px;padding:0 5px;border:1.5px solid #2a2533;border-radius:999px;background:#ffdc62;color:#24222c;box-shadow:1px 2px 0 #24222c;font:700 11px/1 system-ui,sans-serif;pointer-events:auto}
</style></head><body><script>
(function(){
  var state={regionMode:false,marks:[],lastHtml:null,start:null};
  function root(){
    var r=document.getElementById('sw-ov');
    if(!r){r=document.createElement('div');r.id='sw-ov';r.className='sw-overlay';document.documentElement.appendChild(r);}
    return r;
  }
  function docSize(){
    var d=document.documentElement,b=document.body;
    return {w:Math.max(window.innerWidth,d?d.scrollWidth:0,b?b.scrollWidth:0),h:Math.max(window.innerHeight,d?d.scrollHeight:0,b?b.scrollHeight:0)};
  }
  function selFor(el){
    if(!el||el.nodeType!==1||el===document.body||el===document.documentElement)return 'body';
    if(el.id)return el.tagName.toLowerCase()+'#'+el.id;
    return el.tagName.toLowerCase()+(el.className&&typeof el.className==='string'?'.'+el.className.trim().split(/\s+/)[0]:'');
  }
  function quoteFor(el){
    var t=String((el&&(el.innerText||el.textContent))||'').replace(/\s+/g,' ').trim();
    return t.slice(0,180)||selFor(el);
  }
  function renderMarks(){
    var r=root(),s=docSize();
    r.innerHTML='';r.style.width=s.w+'px';r.style.height=s.h+'px';
    (state.marks||[]).forEach(function(m,i){
      var meta=m.meta;
      var bx,by,bw,bh;
      if(meta&&meta.element&&meta.selector){
        try{var el=document.querySelector(meta.selector);if(el){var er=el.getBoundingClientRect();if(er.width>0){bx=er.left+scrollX;by=er.top+scrollY;bw=er.width;bh=er.height;}}}catch(_){}
      }
      if(bw===undefined&&meta&&typeof meta.w==='number'&&meta.w>0){
        bx=meta.x*s.w;by=meta.y*s.h;bw=Math.max(8,meta.w*s.w);bh=Math.max(8,meta.h*s.h);
      }
      if(bw!==undefined){
        var b=document.createElement('div');b.className='sw-box';
        b.style.left=bx+'px';b.style.top=by+'px';b.style.width=bw+'px';b.style.height=bh+'px';
        r.appendChild(b);
      }
      var pin=document.createElement('button');pin.className='sw-pin';pin.textContent=String(i+1);
      pin.style.left=Math.max(2,(bx!==undefined?bx-9:s.w-32))+'px';
      pin.style.top=Math.max(2,(by!==undefined?by-11:12+i*28))+'px';
      pin.onclick=function(e){e.preventDefault();e.stopPropagation();window.StudioWireBridge&&StudioWireBridge.onOpenPin(m.id);};
      r.appendChild(pin);
    });
  }
  window.__swUpdate=function(p){
    if(p.html!==state.lastHtml){
      state.lastHtml=p.html;
      var parsed=new DOMParser().parseFromString(String(p.html||''),'text/html');
      document.head.querySelectorAll('[data-sw-u]').forEach(function(n){n.remove();});
      parsed.head.querySelectorAll('style').forEach(function(n){var c=document.importNode(n,true);c.setAttribute('data-sw-u','');document.head.appendChild(c);});
      document.body.innerHTML=parsed.body.innerHTML;
      document.body.className=parsed.body.className;
      var st=parsed.body.getAttribute('style');if(st)document.body.setAttribute('style',st);
    }
    state.regionMode=!!p.regionMode;
    state.marks=p.marks||[];
    document.documentElement.classList.toggle('sw-region',state.regionMode);
    renderMarks();
  };
  document.addEventListener('click',function(e){
    if(!state.regionMode)return;
    if(e.target&&e.target.closest&&e.target.closest('.sw-pin'))return;
    e.preventDefault();e.stopPropagation();
    var el=e.target&&e.target.nodeType===1?e.target:document.body;
    var r=el.getBoundingClientRect(),s=docSize();
    var meta={mode:'region',x:Math.max(0,(r.left+scrollX)/s.w),y:Math.max(0,(r.top+scrollY)/s.h),w:Math.min(1,r.width/s.w),h:Math.min(1,r.height/s.h),selector:selFor(el),element:true};
    window.StudioWireBridge&&StudioWireBridge.onSelectRegion(quoteFor(el),JSON.stringify(meta));
  },true);
  document.addEventListener('selectionchange',function(){
    if(state.regionMode)return;
    clearTimeout(window.__swSelT);
    window.__swSelT=setTimeout(function(){
      var sel=window.getSelection();
      if(!sel||sel.isCollapsed)return;
      var q=sel.toString().trim();
      if(!q)return;
      var a=sel.anchorNode;if(a&&a.nodeType!==1)a=a.parentElement;
      window.StudioWireBridge&&StudioWireBridge.onSelectText(q,selFor(a));
    },450);
  });
  window.addEventListener('resize',renderMarks);
  window.StudioWireBridge&&StudioWireBridge.onReady();
})();
</script></body></html>"""
