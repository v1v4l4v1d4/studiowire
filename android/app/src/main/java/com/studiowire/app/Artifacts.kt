package com.studiowire.app

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Rect
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.ActionMode
import android.view.View
import android.view.ViewConfiguration
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.MediaController
import android.widget.PopupMenu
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
import androidx.compose.ui.unit.IntRect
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
    var htmlSelecting by remember(request) { mutableStateOf(false) }
    var writing by remember(request) { mutableStateOf<ArtifactDraft?>(null) }
    var selectedNotes by remember(request) { mutableStateOf<List<Long>?>(null) }
    val selection = remember(request, mode) { ReaderSelection() }
    val selecting = editable && (selection.active || htmlSelecting)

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
                        writingOpen = writing != null || selectedNotes != null,
                        onSelectingChange = { htmlSelecting = it },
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

private data class HtmlSelectionPick(
    val mode: String, // "text" | "region"
    val quote: String,
    val meta: String,
    val jsRect: IntRect?,
)

// Intercepts Chromium WebView's floating text-selection ActionMode so ROM menus
// (copy/translate/assistant) never cover the HTML preview, while keeping native
// teardrop drag handles and magnification alive.
private class ArtifactWebView(context: Context) : WebView(context) {
    var onActionHidden: ((Boolean) -> Unit)? = null
    var onNativeRect: ((IntRect) -> Unit)? = null
    var onActionFinished: (() -> Unit)? = null
    private var activeMode: WebReaderMode? = null

    override fun startActionMode(callback: ActionMode.Callback?): ActionMode? =
        startActionMode(callback, ActionMode.TYPE_FLOATING)

    override fun startActionMode(callback: ActionMode.Callback?, type: Int): ActionMode? {
        if (callback == null || type != ActionMode.TYPE_FLOATING) {
            return super.startActionMode(callback, type)
        }
        activeMode?.finish()
        val mode = WebReaderMode(callback)
        if (!callback.onCreateActionMode(mode, mode.menu)) return null
        activeMode = mode
        mode.invalidate()
        mode.reportRect()
        return mode
    }

    fun finishSelectionMode() {
        activeMode?.finish()
    }

    fun selectAllNative(): Boolean {
        val mode = activeMode ?: return false
        val item = mode.menu.findItem(android.R.id.selectAll) ?: return false
        return mode.performItem(item)
    }

    private inner class WebReaderMode(private val callback: Callback) : ActionMode() {
        private val actions = PopupMenu(context, this@ArtifactWebView)
        init { type = TYPE_FLOATING }

        fun performItem(item: android.view.MenuItem): Boolean =
            callback.onActionItemClicked(this, item)

        private val reveal = Runnable {
            if (activeMode === this) {
                onActionHidden?.invoke(false)
                reportRect()
            }
        }

        fun reportRect() {
            if (activeMode !== this) return
            if (callback is Callback2) {
                val r = Rect()
                callback.onGetContentRect(this, this@ArtifactWebView, r)
                if (r.width() > 0 || r.height() > 0) {
                    onNativeRect?.invoke(IntRect(r.left, r.top, r.right, r.bottom))
                }
            }
        }

        override fun hide(duration: Long) {
            if (activeMode !== this) return
            removeCallbacks(reveal)
            val hiding = duration != 0L
            onActionHidden?.invoke(hiding)
            if (hiding) {
                postDelayed(
                    reveal,
                    if (duration < 0) ViewConfiguration.getDefaultActionModeHideDuration() else duration
                )
            } else {
                reportRect()
            }
        }

        override fun invalidate() {
            if (activeMode === this) {
                callback.onPrepareActionMode(this, menu)
                reportRect()
            }
        }

        override fun invalidateContentRect() {
            reportRect()
        }

        override fun finish() {
            if (activeMode !== this) return
            removeCallbacks(reveal)
            onActionHidden?.invoke(false)
            activeMode = null
            callback.onDestroyActionMode(this)
            onActionFinished?.invoke()
        }

        override fun getMenu() = actions.menu
        override fun getMenuInflater() = actions.menuInflater
        override fun setTitle(title: CharSequence?) = Unit
        override fun setTitle(resId: Int) = Unit
        override fun getTitle(): CharSequence? = null
        override fun setSubtitle(subtitle: CharSequence?) = Unit
        override fun setSubtitle(resId: Int) = Unit
        override fun getSubtitle(): CharSequence? = null
        override fun setCustomView(view: View?) = Unit
        override fun getCustomView(): View? = null
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun ArtifactHtmlStage(
    artifact: ArtifactData,
    regionMode: Boolean,
    editable: Boolean,
    writingOpen: Boolean,
    onSelectingChange: (Boolean) -> Unit,
    onPick: (ArtifactDraft) -> Unit,
    onOpenNotes: (List<Long>) -> Unit,
) {
    val context = LocalContext.current
    val mainHandler = remember { Handler(Looper.getMainLooper()) }
    val onOpenLatest by rememberUpdatedState(onOpenNotes)
    var webViewRef by remember { mutableStateOf<ArtifactWebView?>(null) }
    var ready by remember { mutableStateOf(false) }
    var loadedHtml by remember { mutableStateOf<String?>(null) }
    var pick by remember(artifact.path) { mutableStateOf<HtmlSelectionPick?>(null) }
    var nativeRect by remember(artifact.path) { mutableStateOf<IntRect?>(null) }
    var actionHidden by remember(artifact.path) { mutableStateOf(false) }

    fun clearHtmlPick() {
        pick = null
        nativeRect = null
        actionHidden = false
        webViewRef?.finishSelectionMode()
        webViewRef?.evaluateJavascript("window.__swClearPick && window.__swClearPick();", null)
    }

    LaunchedEffect(pick != null) {
        onSelectingChange(pick != null)
    }
    DisposableEffect(Unit) {
        onDispose { onSelectingChange(false) }
    }
    LaunchedEffect(regionMode) {
        clearHtmlPick()
    }
    BackHandler(enabled = pick != null, onBack = ::clearHtmlPick)

    val marksJson = remember(artifact.comments) {
        val arr = JSONArray()
        for (c in artifact.comments) {
            val item = JSONObject().put("id", c.id).put("quote", c.quote)
            if (c.targetMeta.isNotBlank()) runCatching { item.put("meta", JSONObject(c.targetMeta)) }
            arr.put(item)
        }
        arr.toString()
    }

    fun syncOverlayState(view: WebView) {
        val payload = JSONObject()
            .put("regionMode", regionMode && editable)
            .put("marks", JSONArray(marksJson))
            .toString()
        view.evaluateJavascript("window.__swSync && window.__swSync($payload);", null)
    }

    LaunchedEffect(webViewRef, artifact.content) {
        val view = webViewRef ?: return@LaunchedEffect
        if (loadedHtml != artifact.content) {
            loadedHtml = artifact.content
            ready = false
            clearHtmlPick()
            view.loadDataWithBaseURL(
                ANDROID_ARTIFACT_BASE_URL,
                composeAndroidArtifactHtml(artifact.content),
                "text/html",
                "UTF-8",
                null,
            )
        }
    }

    LaunchedEffect(webViewRef, ready, marksJson, regionMode, editable) {
        val view = webViewRef ?: return@LaunchedEffect
        if (ready) syncOverlayState(view)
    }

    fun ratioRect(view: WebView?, l: Double, t: Double, r: Double, b: Double): IntRect? {
        val w = view?.width ?: return null
        val h = view.height
        if (w <= 0 || h <= 0 || !l.isFinite() || !t.isFinite() || !r.isFinite() || !b.isFinite()) return null
        return IntRect(
            (l * w).roundToInt(),
            (t * h).roundToInt(),
            (r * w).roundToInt(),
            (b * h).roundToInt(),
        )
    }

    Column(Modifier.fillMaxSize()) {
        Box(Modifier.fillMaxWidth().weight(1f)) {
            AndroidView(
                modifier = Modifier.fillMaxSize(),
                factory = { ctx ->
                    ArtifactWebView(ctx).apply {
                        settings.javaScriptEnabled = true
                        settings.allowFileAccess = false
                        settings.allowContentAccess = false
                        settings.domStorageEnabled = false
                        settings.setSupportZoom(true)
                        settings.builtInZoomControls = true
                        settings.displayZoomControls = false
                        onActionHidden = { hidden -> mainHandler.post { actionHidden = hidden } }
                        onNativeRect = { rect -> mainHandler.post { nativeRect = rect } }
                        addJavascriptInterface(object {
                            @JavascriptInterface
                            fun onReady() {
                                mainHandler.post { ready = true }
                            }
                            @JavascriptInterface
                            fun onSelectText(quote: String, selector: String, l: Double, t: Double, r: Double, b: Double) {
                                val clean = quote.trim()
                                if (clean.isEmpty()) return
                                val meta = JSONObject().put("mode", "text").put("selector", selector.take(240)).toString()
                                mainHandler.post {
                                    pick = HtmlSelectionPick(
                                        mode = "text",
                                        quote = clean.take(2000),
                                        meta = meta,
                                        jsRect = ratioRect(webViewRef, l, t, r, b),
                                    )
                                }
                            }
                            @JavascriptInterface
                            fun onClearText() {
                                mainHandler.post {
                                    if (pick?.mode == "text") {
                                        pick = null
                                        nativeRect = null
                                    }
                                }
                            }
                            @JavascriptInterface
                            fun onSelectRegion(quote: String, metaRaw: String, l: Double, t: Double, r: Double, b: Double) {
                                val clean = quote.trim().ifEmpty { "region" }
                                mainHandler.post {
                                    nativeRect = null
                                    actionHidden = false
                                    pick = HtmlSelectionPick(
                                        mode = "region",
                                        quote = clean.take(240),
                                        meta = metaRaw.take(1000),
                                        jsRect = ratioRect(webViewRef, l, t, r, b),
                                    )
                                }
                            }
                            @JavascriptInterface
                            fun onUpdateRect(l: Double, t: Double, r: Double, b: Double) {
                                mainHandler.post {
                                    val current = pick ?: return@post
                                    pick = current.copy(jsRect = ratioRect(webViewRef, l, t, r, b))
                                }
                            }
                            @JavascriptInterface
                            fun onOpenPin(id: Long) {
                                mainHandler.post { onOpenLatest(listOf(id)) }
                            }
                        }, "StudioWireBridge")
                        webViewClient = object : WebViewClient() {
                            override fun shouldOverrideUrlLoading(view: WebView?, req: WebResourceRequest?): Boolean {
                                val url = req?.url ?: return true
                                val scheme = url.scheme?.lowercase().orEmpty()
                                if (!req.isForMainFrame) {
                                    return scheme !in listOf("http", "https", "about", "data", "blob")
                                }
                                if (url.host == ANDROID_ARTIFACT_HOST && !url.fragment.isNullOrEmpty()) {
                                    return false
                                }
                                if (scheme in listOf("http", "https") && url.host != ANDROID_ARTIFACT_HOST) {
                                    runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, url)) }
                                }
                                return true
                            }
                        }
                        loadedHtml = artifact.content
                        ready = false
                        webViewRef = this
                        loadDataWithBaseURL(
                            ANDROID_ARTIFACT_BASE_URL,
                            composeAndroidArtifactHtml(artifact.content),
                            "text/html",
                            "UTF-8",
                            null,
                        )
                    }
                }
            )
            val activePick = pick
            val bounds = if (activePick?.mode == "text") (nativeRect ?: activePick.jsRect) else activePick?.jsRect
            if (editable && activePick != null && bounds != null && !actionHidden && !writingOpen) {
                if (activePick.mode == "text") {
                    FloatingActions(
                        bounds = bounds,
                        selectAll = {
                            if (webViewRef?.selectAllNative() != true) {
                                webViewRef?.evaluateJavascript("window.__swSelectAll && window.__swSelectAll();", null)
                            }
                        },
                        copy = {
                            context.copy(activePick.quote)
                            clearHtmlPick()
                        },
                        comment = {
                            val draft = ArtifactDraft("html", 0, 0, activePick.quote, activePick.meta)
                            clearHtmlPick()
                            onPick(draft)
                        }
                    )
                } else {
                    FloatingActions(
                        bounds = bounds,
                        cancel = ::clearHtmlPick,
                        comment = {
                            val draft = ArtifactDraft("html", 0, 0, activePick.quote, activePick.meta)
                            clearHtmlPick()
                            onPick(draft)
                        }
                    )
                }
            }
        }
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

private const val ANDROID_ARTIFACT_HOST = "artifact.studiowire.invalid"
private const val ANDROID_ARTIFACT_BASE_URL = "https://artifact.studiowire.invalid/"

private val htmlHeadOpenRegex = Regex("<head(?:\\s[^>]*)?>", RegexOption.IGNORE_CASE)
private val htmlRootOpenRegex = Regex("<html(?:\\s[^>]*)?>", RegexOption.IGNORE_CASE)
private val htmlDoctypeRegex = Regex("^\\s*<!doctype[^>]*>", RegexOption.IGNORE_CASE)
private val htmlBodyOrScriptRegex = Regex("<(?:body|script)\\b", RegexOption.IGNORE_CASE)
private val htmlBodyOpenRegex = Regex("<body\\b", RegexOption.IGNORE_CASE)
private val htmlViewportMetaRegex = Regex("<meta\\b[^>]*\\bname\\s*=\\s*['\"]?viewport['\"]?", RegexOption.IGNORE_CASE)
private val htmlCharsetMetaRegex = Regex("<meta\\b[^>]*\\bcharset\\s*=", RegexOption.IGNORE_CASE)

// Injects the StudioWire selection/annotation overlay harness into a full HTML
// document so Chromium's native parser executes inline/external <script> tags,
// <link rel="stylesheet">, DOMContentLoaded, and interactive widgets identically
// to desktop browsers.
internal fun composeAndroidArtifactHtml(rawHtml: String): String {
    val cutoff = htmlBodyOrScriptRegex.find(rawHtml)?.range?.first ?: rawHtml.length
    val prologue = rawHtml.substring(0, cutoff)
    val snippet = buildString {
        if (!htmlCharsetMetaRegex.containsMatchIn(prologue)) {
            append("""<meta charset="utf-8">""")
        }
        if (!htmlViewportMetaRegex.containsMatchIn(prologue)) {
            append("""<meta name="viewport" content="width=device-width,initial-scale=1">""")
        }
        append(ANDROID_HTML_HARNESS_HEAD)
    }
    val headMatch = htmlHeadOpenRegex.find(rawHtml)
    if (headMatch != null && headMatch.range.first < cutoff) {
        val at = headMatch.range.last + 1
        return rawHtml.substring(0, at) + snippet + rawHtml.substring(at)
    }
    val htmlMatch = htmlRootOpenRegex.find(rawHtml)
    if (htmlMatch != null && htmlMatch.range.first < cutoff) {
        val at = htmlMatch.range.last + 1
        return rawHtml.substring(0, at) + "<head>" + snippet + "</head>" + rawHtml.substring(at)
    }
    val docMatch = htmlDoctypeRegex.find(rawHtml)
    if (docMatch != null) {
        val at = docMatch.range.last + 1
        return rawHtml.substring(0, at) + "<head>" + snippet + "</head>" + rawHtml.substring(at)
    }
    return if (htmlBodyOpenRegex.containsMatchIn(rawHtml)) {
        "<!doctype html><html><head>$snippet</head>$rawHtml</html>"
    } else {
        "<!doctype html><html><head>$snippet</head><body>$rawHtml</body></html>"
    }
}

private const val ANDROID_HTML_HARNESS_HEAD = """<style id="sw-base">
html.sw-region,html.sw-region *{user-select:none!important;-webkit-user-select:none!important;touch-action:pinch-zoom!important}
.sw-overlay{position:absolute;left:0;top:0;pointer-events:none;z-index:2147483647}
.sw-box{position:absolute;box-sizing:border-box;border:2px solid #e9a400;border-radius:6px;background:rgba(255,220,98,.22);pointer-events:none}
.sw-text-mark{position:absolute;box-sizing:border-box;border-bottom:2px solid #d18c00;border-radius:4px;background:rgba(255,224,112,.38);pointer-events:none}
.sw-draft{position:absolute;box-sizing:border-box;border:2px dashed #d18c00;border-radius:6px;background:rgba(255,220,98,.24);pointer-events:none}
.sw-pin{position:absolute;display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:22px;padding:0 5px;border:1.5px solid #2a2533;border-radius:999px;background:#ffdc62;color:#24222c;box-shadow:1px 2px 0 #24222c;font:700 11px/1 system-ui,sans-serif;pointer-events:auto}
</style><script id="sw-harness">
(function(){
  var bridge=window.StudioWireBridge;
  try{delete window.StudioWireBridge;}catch(_){}
  try{
    if(!window.localStorage){
      var _mem=Object.create(null);
      var _store={
        getItem:function(k){return Object.prototype.hasOwnProperty.call(_mem,k)?_mem[k]:null;},
        setItem:function(k,v){_mem[k]=String(v);},
        removeItem:function(k){delete _mem[k];},
        clear:function(){_mem=Object.create(null);},
        key:function(i){return Object.keys(_mem)[i]||null;},
        get length(){return Object.keys(_mem).length;}
      };
      Object.defineProperty(window,'localStorage',{value:_store,configurable:true});
      Object.defineProperty(window,'sessionStorage',{value:_store,configurable:true});
    }
  }catch(_){}
  var state={regionMode:false,marks:[],drag:null,draftDoc:null};
  function root(){
    var r=document.getElementById('sw-ov');
    if(!r&&document.documentElement){
      r=document.createElement('div');r.id='sw-ov';r.className='sw-overlay';
      document.documentElement.appendChild(r);
    }
    return r;
  }
  function docSize(){
    var r=document.getElementById('sw-ov');
    if(r){r.style.width='0px';r.style.height='0px';}
    var d=document.documentElement,b=document.body;
    return {w:Math.max(window.innerWidth,d?d.scrollWidth:0,b?b.scrollWidth:0),h:Math.max(window.innerHeight,d?d.scrollHeight:0,b?b.scrollHeight:0)};
  }
  function toRatios(clientLeft,clientTop,clientRight,clientBottom){
    var vv=window.visualViewport;
    var ox=vv?vv.offsetLeft:0, oy=vv?vv.offsetTop:0;
    var vw=Math.max(1,vv?vv.width:window.innerWidth), vh=Math.max(1,vv?vv.height:window.innerHeight);
    return [(clientLeft-ox)/vw, (clientTop-oy)/vh, (clientRight-ox)/vw, (clientBottom-oy)/vh];
  }
  function selFor(el){
    if(!el||el.nodeType!==1||el===document.body||el===document.documentElement)return 'body';
    if(el.id)return el.tagName.toLowerCase()+'#'+el.id;
    var parts=[],n=el;
    while(n&&n.nodeType===1&&n!==document.body&&parts.length<5){
      var p=n.tagName.toLowerCase();
      if(n.id){parts.unshift(p+'#'+n.id);break;}
      var cls=Array.prototype.slice.call(n.classList||[]).filter(function(c){return c.indexOf('sw-')!==0;}).slice(0,2);
      cls.forEach(function(c){p+='.'+c;});
      var sibs=n.parentElement?Array.prototype.filter.call(n.parentElement.children,function(x){return x.tagName===n.tagName;}):[];
      if(sibs.length>1)p+=':nth-of-type('+(sibs.indexOf(n)+1)+')';
      parts.unshift(p);
      n=n.parentElement;
    }
    return parts.join(' > ')||'body';
  }
  function quoteFor(el){
    var t=String((el&&(el.innerText||el.textContent))||'').replace(/\s+/g,' ').trim();
    return t.slice(0,180)||selFor(el);
  }
  function locateQuote(quote){
    var needle=String(quote||'').trim();
    if(!needle||!document.body)return null;
    var walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT,null);
    var node;
    while((node=walker.nextNode())){
      var text=node.nodeValue||'';
      var idx=text.indexOf(needle);
      if(idx>=0){
        var range=document.createRange();
        range.setStart(node,idx);
        range.setEnd(node,idx+needle.length);
        var rects=range.getClientRects();
        var rect=rects.length?rects[0]:range.getBoundingClientRect();
        if(rect.width>0||rect.height>0)return rect;
      }
    }
    return null;
  }
  function renderMarks(){
    var r=root();
    if(!r)return;
    var s=docSize();
    r.innerHTML='';r.style.width=s.w+'px';r.style.height=s.h+'px';
    (state.marks||[]).forEach(function(m,i){
      var meta=m.meta;
      var bx,by,bw,bh;
      if(meta&&meta.element&&meta.selector){
        try{var el=document.querySelector(meta.selector);if(el&&el!==document.body&&el!==document.documentElement){var er=el.getBoundingClientRect();if(er.width>0){bx=er.left+scrollX;by=er.top+scrollY;bw=er.width;bh=er.height;}}}catch(_){}
      }
      if(bw===undefined&&meta&&typeof meta.w==='number'&&meta.w>0){
        bx=meta.x*s.w;by=meta.y*s.h;bw=Math.max(8,meta.w*s.w);bh=Math.max(8,meta.h*s.h);
      }
      if(bw!==undefined){
        var b=document.createElement('div');b.className='sw-box';
        b.style.left=bx+'px';b.style.top=by+'px';b.style.width=bw+'px';b.style.height=bh+'px';
        r.appendChild(b);
      }else{
        var qr=locateQuote(m.quote);
        if(qr){
          bx=qr.left+scrollX;by=qr.top+scrollY;
          var tm=document.createElement('div');tm.className='sw-text-mark';
          tm.style.left=bx+'px';tm.style.top=by+'px';tm.style.width=qr.width+'px';tm.style.height=qr.height+'px';
          r.appendChild(tm);
        }
      }
      var pin=document.createElement('button');pin.className='sw-pin';pin.textContent=String(i+1);
      pin.style.left=Math.max(2,(bx!==undefined?bx-9:s.w-32))+'px';
      pin.style.top=Math.max(2,(by!==undefined?by-11:12+i*28))+'px';
      pin.onclick=function(e){e.preventDefault();e.stopPropagation();bridge&&bridge.onOpenPin(m.id);};
      r.appendChild(pin);
    });
    if(state.draftDoc){
      var d=document.createElement('div');d.className='sw-draft';
      d.style.left=state.draftDoc.x+'px';d.style.top=state.draftDoc.y+'px';
      d.style.width=Math.max(6,state.draftDoc.w)+'px';d.style.height=Math.max(6,state.draftDoc.h)+'px';
      r.appendChild(d);
    }
  }
  function emitActiveRect(){
    if(state.draftDoc){
      var cl=state.draftDoc.x-scrollX, ct=state.draftDoc.y-scrollY;
      var rr=toRatios(cl,ct,cl+state.draftDoc.w,ct+state.draftDoc.h);
      bridge&&bridge.onUpdateRect(rr[0],rr[1],rr[2],rr[3]);
      return;
    }
    var sel=window.getSelection();
    if(sel&&sel.rangeCount&&!sel.isCollapsed){
      var rect=sel.getRangeAt(0).getBoundingClientRect();
      if(rect.width>0||rect.height>0){
        var tr=toRatios(rect.left,rect.top,rect.right,rect.bottom);
        bridge&&bridge.onUpdateRect(tr[0],tr[1],tr[2],tr[3]);
      }
    }
  }
  window.__swClearPick=function(){
    state.draftDoc=null;
    try{var s=window.getSelection();if(s)s.removeAllRanges();}catch(_){}
    renderMarks();
  };
  window.__swSelectAll=function(){
    try{
      if(!document.body)return;
      var range=document.createRange();
      range.selectNodeContents(document.body);
      var s=window.getSelection();
      s.removeAllRanges();
      s.addRange(range);
    }catch(_){}
  };
  window.__swSync=function(p){
    if(!p)return;
    if(!p.regionMode)state.draftDoc=null;
    state.regionMode=!!p.regionMode;
    state.marks=p.marks||[];
    document.documentElement.classList.toggle('sw-region',state.regionMode);
    renderMarks();
  };
  document.addEventListener('pointerdown',function(e){
    if(!state.regionMode||!e.isPrimary)return;
    if(e.target&&e.target.closest&&e.target.closest('.sw-pin'))return;
    state.drag={x:e.clientX,y:e.clientY,target:e.target,moved:false,id:e.pointerId};
    try{e.target.setPointerCapture&&e.target.setPointerCapture(e.pointerId);}catch(_){}
    e.preventDefault();
  },true);
  document.addEventListener('pointermove',function(e){
    if(!state.regionMode||!state.drag||e.pointerId!==state.drag.id)return;
    var dx=e.clientX-state.drag.x, dy=e.clientY-state.drag.y;
    if(Math.hypot(dx,dy)>8)state.drag.moved=true;
    if(state.drag.moved){
      state.draftDoc={
        x:Math.min(state.drag.x,e.clientX)+scrollX,
        y:Math.min(state.drag.y,e.clientY)+scrollY,
        w:Math.abs(dx),
        h:Math.abs(dy)
      };
      renderMarks();
    }
  },true);
  document.addEventListener('pointerup',function(e){
    if(!state.regionMode||!state.drag||e.pointerId!==state.drag.id)return;
    var d=state.drag;state.drag=null;
    e.preventDefault();e.stopPropagation();
    var s=docSize(),dx=e.clientX-d.x,dy=e.clientY-d.y;
    if(d.moved||Math.hypot(dx,dy)>8){
      var left=Math.min(d.x,e.clientX),top=Math.min(d.y,e.clientY),w=Math.abs(dx),h=Math.abs(dy);
      state.draftDoc={x:left+scrollX,y:top+scrollY,w:w,h:h};
      renderMarks();
      var startEl=document.elementFromPoint(d.x,d.y)||document.body;
      var meta={mode:'region',x:Math.max(0,(left+scrollX)/s.w),y:Math.max(0,(top+scrollY)/s.h),w:Math.min(1,w/s.w),h:Math.min(1,h/s.h),selector:selFor(startEl)};
      var rr=toRatios(left,top,left+w,top+h);
      bridge&&bridge.onSelectRegion(quoteFor(startEl),JSON.stringify(meta),rr[0],rr[1],rr[2],rr[3]);
    }else{
      var el=d.target&&d.target.nodeType===1?d.target:(document.elementFromPoint(e.clientX,e.clientY)||document.body);
      var r=el.getBoundingClientRect();
      state.draftDoc={x:r.left+scrollX,y:r.top+scrollY,w:r.width,h:r.height};
      renderMarks();
      var metaEl={mode:'region',x:Math.max(0,(r.left+scrollX)/s.w),y:Math.max(0,(r.top+scrollY)/s.h),w:Math.min(1,r.width/s.w),h:Math.min(1,r.height/s.h),selector:selFor(el),element:true};
      var er=toRatios(r.left,r.top,r.right,r.bottom);
      bridge&&bridge.onSelectRegion(quoteFor(el),JSON.stringify(metaEl),er[0],er[1],er[2],er[3]);
    }
  },true);
  document.addEventListener('pointercancel',function(){state.drag=null;},true);
  document.addEventListener('click',function(e){
    if(!state.regionMode)return;
    if(e.target&&e.target.closest&&e.target.closest('.sw-pin'))return;
    e.preventDefault();e.stopPropagation();
  },true);
  document.addEventListener('selectionchange',function(){
    if(state.regionMode)return;
    var sel=window.getSelection();
    if(!sel||!sel.rangeCount||sel.isCollapsed){
      bridge&&bridge.onClearText();
      return;
    }
    var q=sel.toString().trim();
    if(!q){
      bridge&&bridge.onClearText();
      return;
    }
    var range=sel.getRangeAt(0);
    var rect=range.getBoundingClientRect();
    var a=range.commonAncestorContainer;if(a&&a.nodeType!==1)a=a.parentElement;
    var rr=toRatios(rect.left,rect.top,rect.right,rect.bottom);
    bridge&&bridge.onSelectText(q,selFor(a),rr[0],rr[1],rr[2],rr[3]);
  });
  window.addEventListener('scroll',emitActiveRect,{passive:true});
  window.addEventListener('resize',function(){renderMarks();emitActiveRect();});
  if(window.visualViewport){
    window.visualViewport.addEventListener('resize',emitActiveRect);
    window.visualViewport.addEventListener('scroll',emitActiveRect);
  }
  function boot(){
    try{
      if(window.ResizeObserver&&document.body){
        new ResizeObserver(function(){renderMarks();emitActiveRect();}).observe(document.body);
      }
    }catch(_){}
    renderMarks();
    bridge&&bridge.onReady();
  }
  if(document.readyState==='loading'){
    document.addEventListener('DOMContentLoaded',boot,{once:true});
  }else{
    setTimeout(boot,0);
  }
  window.addEventListener('load',function(){renderMarks();emitActiveRect();});
})();
</script>"""
