package com.studiowire.app

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Rect
import android.media.MediaPlayer
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.ActionMode
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewOutlineProvider
import android.webkit.JavascriptInterface
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.MediaController
import android.widget.PopupMenu
import android.widget.Toast
import android.widget.VideoView
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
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
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.isSpecified
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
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
import java.io.ByteArrayInputStream
import java.io.File
import java.util.Locale
import java.util.UUID
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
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

@Composable
private fun CornerLoading(modifier: Modifier = Modifier) {
    Box(
        modifier.size(28.dp).background(Color.White.copy(alpha = .9f), CircleShape)
            .border(1.dp, Ink.copy(alpha = .12f), CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        CircularProgressIndicator(Modifier.size(18.dp), color = Ink.copy(alpha = .65f), strokeWidth = 1.8.dp)
    }
}

@Composable
private fun ArtifactLoadingPlaceholder(modifier: Modifier = Modifier) {
    Box(modifier.fillMaxSize().background(Color.White), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
            CircularProgressIndicator(Modifier.size(28.dp))
            Text(stringResource(R.string.artifact_loading), color = Muted, fontSize = 13.sp)
        }
    }
}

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
        val mode = j.optString("mode")
        if (mode.isNotEmpty() && mode != "region") return null
        val x = j.getDouble("x").toFloat()
        val y = j.getDouble("y").toFloat()
        val w = j.getDouble("w").toFloat()
        val h = j.getDouble("h").toFloat()
        if (!x.isFinite() || !y.isFinite() || !w.isFinite() || !h.isFinite() || w <= 0f || h <= 0f) null
        else NormalizedRegion(x.coerceIn(0f, 1f), y.coerceIn(0f, 1f), w.coerceIn(0f, 1f), h.coerceIn(0f, 1f))
    }.getOrNull()
}

private val htmlTitleRegex = Regex("<title[^>]*>([\\s\\S]*?)</title>", RegexOption.IGNORE_CASE)

private fun extractHtmlTitle(raw: String): String {
    if (raw.isBlank()) return ""
    val m = htmlTitleRegex.find(raw) ?: return ""
    return m.groupValues[1]
        .replace("&lt;", "<", ignoreCase = true)
        .replace("&gt;", ">", ignoreCase = true)
        .replace("&amp;", "&", ignoreCase = true)
        .replace("&quot;", "\"", ignoreCase = true)
        .replace("&#39;", "'", ignoreCase = true)
        .replace(Regex("\\s+"), " ")
        .trim()
        .take(200)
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
    onBack: (() -> Unit)? = null,
    inSharedDialog: Boolean = false,
    isTopLayer: Boolean = true,
    onSelectingChange: ((Boolean) -> Unit)? = null,
    onPinsChanged: (Room) -> Unit = {},
) {
    val context = LocalContext.current
    val switchHint = stringResource(R.string.switch_source)
    val wholeImageQuote = stringResource(R.string.artifact_whole_image)
    val editable = !room.archived && !draft.sending && request.messageId > 0L
    var artifact by remember(request) { mutableStateOf<ArtifactData?>(null) }
    var loading by remember(request) { mutableStateOf(true) }
    var previewThumb by remember(request) { mutableStateOf<Bitmap?>(null) }
    var loadError by remember(request) { mutableStateOf("") }
    var mode by remember(request) { mutableStateOf("preview") }
    var regionMode by remember(request) { mutableStateOf(false) }
    var htmlSelecting by remember(request) { mutableStateOf(false) }
    var htmlVisualReady by remember(request) { mutableStateOf(false) }
    var urlReloadTick by remember(request) { mutableIntStateOf(0) }
    var urlSubNavigated by remember(request) { mutableStateOf(false) }
    var urlNavSeq by remember(request) { mutableIntStateOf(0) }
    var pageTitle by remember(request) { mutableStateOf("") }
    var infoOpen by remember(request) { mutableStateOf(false) }
    var videoTimeSec by remember(request) { mutableDoubleStateOf(0.0) }
    var videoReader by remember(request) { mutableStateOf<(() -> Double)?>(null) }
    var writing by remember(request) { mutableStateOf<ArtifactDraft?>(null) }
    var editingNote by remember(request) { mutableStateOf<Note?>(null) }
    var selectedNotes by remember(request) { mutableStateOf<List<Long>?>(null) }
    val selection = remember(request, mode) { ReaderSelection() }
    val scope = rememberCoroutineScope()
    val selecting = editable && (selection.active || htmlSelecting)

    LaunchedEffect(request) {
        loading = true
        loadError = ""
        artifact = null
        previewThumb = null
        pageTitle = ""
        htmlVisualReady = false
        infoOpen = false
        val mediaId = request.mediaId
        if (mediaId != null) launch {
            try {
                val cached = api.peekImage(mediaId, full = false)
                val bytes = cached ?: api.image(mediaId, full = false)
                val decoded = withContext(Dispatchers.Default) { decodeBitmap(bytes, 768) }
                if (decoded != null) previewThumb = decoded
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
            }
        }
        try {
            val loaded = api.artifact(room.id, request.path, request.sender)
            artifact = loaded
            if (loaded.kind == "html") {
                pageTitle = extractHtmlTitle(loaded.content)
            }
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
    val fallbackTitle = if (isLocalhostPreviewUrl(request.path)) {
        request.path.removePrefix("http://").removePrefix("https://").trimEnd('/')
    } else {
        request.path.substringAfterLast('/').ifBlank { request.path }
    }
    val rawFallbackTitle = (if (urlSubNavigated && current?.kind == "url") null else request.nameHint?.takeIf { it.isNotBlank() })
        ?: current?.name?.takeIf { it.isNotBlank() }
        ?: fallbackTitle
    val useHtmlPageTitle = pageTitle.isNotBlank() && (current?.kind == "url" || (current?.kind == "html" && mode == "preview"))
    val displayTitle = if (useHtmlPageTitle) pageTitle else rawFallbackTitle
    val displayPath = current?.path ?: request.path
    val livePreviewUrl = if (current?.kind == "url") api.previewUrl(current.previewPath) else null
    val isSourceView = current != null && (current.kind == "text" || (current.kind in setOf("markdown", "html") && mode == "source"))

    val infoMeta = when {
        current == null -> ""
        current.kind == "url" -> stringResource(R.string.live_localhost_preview)
        else -> "${formatBytes(current.size)} · ${current.kind}"
    }

    val refreshLabel = stringResource(R.string.artifact_refresh)
    val openTabLabel = stringResource(R.string.artifact_open_tab)
    val copyUrlLabel = stringResource(R.string.artifact_copy_url)
    val copyPathLabel = stringResource(R.string.artifact_copy_path)
    val viewSourceLabel = stringResource(R.string.artifact_view_source)
    val viewPreviewLabel = stringResource(R.string.artifact_view_preview)

    val isUrlTarget = current?.kind == "url" || (current == null && isLocalhostPreviewUrl(request.path))
    val isUnresolvedMediaPlaceholder = current == null && (
        ARTIFACT_MEDIA_SHORTCUT_RE.matches(displayPath) ||
            (request.mediaId != null && displayPath == "media/${request.mediaId}")
        )
    val hasCopyableAddress = isUrlTarget || current != null || !isUnresolvedMediaPlaceholder
    val pinMenu = if (!room.archived && !loading && current != null && current.kind != "unsupported") {
        pinAction(room, api, Pin(
            id = 0L, targetType = "artifact", messageId = request.messageId, path = displayPath,
            kind = artifactPinKind(current.kind, displayPath), sender = request.sender,
            mediaId = request.mediaId.orEmpty(), line = request.line ?: 0, endLine = request.endLine ?: 0,
            title = displayTitle,
        ), onPinsChanged, if (urlSubNavigated) displayPath else request.path)
    } else null
    val menuItems = when {
        current?.kind == "url" -> buildList {
            add(InspectorMenuAction(R.drawable.ic_refresh_cw, refreshLabel) {
                selection.clear()
                urlReloadTick++
            })
            if (!livePreviewUrl.isNullOrBlank()) {
                add(InspectorMenuAction(R.drawable.ic_external_link, openTabLabel) {
                    runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(livePreviewUrl))) }
                })
            }
            add(InspectorMenuAction(R.drawable.ic_copy, copyUrlLabel) {
                context.copy(displayPath)
            })
        }
        current != null && current.kind in setOf("markdown", "html") -> buildList {
            if (current.kind == "html") {
                add(InspectorMenuAction(R.drawable.ic_refresh_cw, refreshLabel) {
                    selection.clear()
                    val targetPath = current.path
                    val seq = ++urlNavSeq
                    scope.launch {
                        try {
                            val fresh = api.artifact(room.id, targetPath, request.sender)
                            if (urlNavSeq == seq && artifact?.path == targetPath) {
                                artifact = fresh
                                pageTitle = extractHtmlTitle(fresh.content)
                                urlReloadTick++
                            }
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            Toast.makeText(context, e.notice(context), Toast.LENGTH_SHORT).show()
                        }
                    }
                })
            }
            add(
                InspectorMenuAction(
                    icon = if (mode == "source") R.drawable.ic_eye else R.drawable.ic_code2,
                    label = if (mode == "source") viewPreviewLabel else viewSourceLabel,
                ) {
                    selection.clear()
                    regionMode = false
                    mode = if (mode == "source") "preview" else "source"
                },
            )
            add(InspectorMenuAction(R.drawable.ic_copy, copyPathLabel) {
                context.copy(displayPath)
            })
        }
        hasCopyableAddress -> listOf(
            InspectorMenuAction(R.drawable.ic_copy, if (isUrlTarget) copyUrlLabel else copyPathLabel) {
                context.copy(displayPath)
            }
        )
        else -> emptyList()
    }

    val canSelectRegion = editable && ((current?.kind == "html" && mode == "preview") || current?.kind == "url" || current?.kind == "image")
    val showCommentOrb = current != null && current.kind != "unsupported" && (editable || current.comments.isNotEmpty())
    val directPlaceholder = when (current?.kind) {
        "image" -> stringResource(R.string.comment_whole_image_placeholder)
        "url", "html" -> stringResource(R.string.comment_whole_page_placeholder)
        "video", "audio" -> stringResource(R.string.comment_video_time_placeholder, formatTimestamp(videoTimeSec))
        else -> stringResource(R.string.comment_whole_file_placeholder)
    }

    LaunchedEffect(isTopLayer) {
        if (!isTopLayer) {
            infoOpen = false
            selection.clear()
            videoReader?.invoke()
        }
    }
    LaunchedEffect(isTopLayer, selecting) {
        if (isTopLayer) onSelectingChange?.invoke(selecting)
    }

    val allowInteractiveIme = isTopLayer && isUrlTarget && writing == null && editingNote == null && selectedNotes == null
    val viewerBody: @Composable () -> Unit = {
        BackHandler(enabled = isTopLayer && selecting, onBack = selection::clear)
        Column(Modifier.readerScreen(Color.White, applyIme = allowInteractiveIme)) {
            InspectorHeader(
                title = displayTitle,
                preferMiddle = !useHtmlPageTitle,
                infoAddress = if (hasCopyableAddress) displayPath else displayTitle,
                infoMeta = infoMeta,
                infoEnabled = hasCopyableAddress,
                infoOpen = infoOpen,
                onToggleInfo = { infoOpen = !infoOpen },
                onCloseInfo = { infoOpen = false },
                menuItems = listOfNotNull(pinMenu) + menuItems,
                reserveMenuSlot = true,
                menuEnabled = !loading,
                onBack = onBack,
                onClose = close,
            )
            HorizontalDivider(color = Ink.copy(alpha = .12f))

            Box(Modifier.fillMaxWidth().weight(1f).testTag("artifact-stage-box")) {
                when {
                    loading -> {
                        val preview = previewThumb
                        if (request.mediaId != null && preview != null) {
                            val ratio = (preview.width.toFloat() / preview.height).coerceIn(.35f, 3.2f)
                            Box(Modifier.fillMaxSize().padding(12.dp), contentAlignment = Alignment.Center) {
                                Box(Modifier.fillMaxWidth().aspectRatio(ratio).clip(RoundedCornerShape(10.dp)).background(Color.White)) {
                                    Image(preview.asImageBitmap(), request.nameHint ?: request.path,
                                        Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
                                    CornerLoading(Modifier.align(Alignment.TopEnd).padding(8.dp))
                                }
                            }
                        } else ArtifactLoadingPlaceholder()
                    }
                    loadError.isNotEmpty() -> ArtifactNotice(
                        stringResource(R.string.artifact_load_failed),
                        loadError,
                        if (hasCopyableAddress) displayPath else "",
                    )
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
                        writingPassage = writing?.let { Passage(it.start, it.end, it.quote, it.key) },
                        onOpenNotes = { selectedNotes = it },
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
                            else writing = ArtifactDraft("markdown", p.start, p.end, p.quote, """{"mode":"preview"}""", p.key)
                        }
                    )
                    current.kind == "html" || current.kind == "url" -> ArtifactHtmlStage(
                        artifact = current,
                        livePreviewUrl = livePreviewUrl,
                        reloadTick = urlReloadTick,
                        regionMode = regionMode,
                        editable = editable,
                        writingOpen = writing != null || selectedNotes != null,
                        activeNoteIds = selectedNotes.orEmpty(),
                        onSelectingChange = { htmlSelecting = it },
                        onVisualReadyChange = { htmlVisualReady = it },
                        onPick = { draftPick -> if (editable) writing = draftPick },
                        onOpenNotes = { ids -> selectedNotes = ids },
                        onPageTitle = { nextTitle -> pageTitle = nextTitle.trim() },
                        onSubNavigate = if (current.kind != "url") null else { nextUrl, nextSuffix ->
                            val active = artifact
                            if (active != null && active.kind == "url" && nextUrl != active.path) {
                                val curUri = runCatching { Uri.parse(active.path) }.getOrNull()
                                val nextUri = runCatching { Uri.parse(nextUrl) }.getOrNull()
                                val sameOrigin = curUri != null && nextUri != null
                                    && curUri.scheme == nextUri.scheme && curUri.authority == nextUri.authority
                                val tok = active.previewPath.removePrefix("preview/").substringBefore('/')
                                if (sameOrigin && tok.length == 48 && nextSuffix.startsWith("/")) {
                                    val sessionPreviewPath = "preview/$tok$nextSuffix"
                                    selection.clear()
                                    writing = null
                                    editingNote = null
                                    selectedNotes = null
                                    urlSubNavigated = true
                                    val nextName = nextUrl.removePrefix("http://").removePrefix("https://").trimEnd('/')
                                    artifact = active.copy(
                                        path = nextUrl,
                                        name = nextName,
                                        previewPath = sessionPreviewPath,
                                        comments = emptyList(),
                                    )
                                    val seq = ++urlNavSeq
                                    scope.launch {
                                        try {
                                            val fresh = api.artifact(room.id, nextUrl, request.sender)
                                            if (urlNavSeq == seq && artifact?.path == nextUrl) {
                                                // Keep the active preview session token so comment metadata sync
                                                // never changes stableContentKey or reloads the live WebView.
                                                artifact = artifact?.copy(
                                                    name = fresh.name.ifBlank { nextName },
                                                    previewPath = sessionPreviewPath,
                                                    comments = fresh.comments,
                                                )
                                            }
                                        } catch (e: CancellationException) {
                                            throw e
                                        } catch (_: Exception) {
                                        }
                                    }
                                }
                            }
                        }
                    )
                    current.kind == "image" -> ArtifactImageStage(
                        artifact = current,
                        request = request,
                        api = api,
                        roomId = room.id,
                        regionMode = regionMode,
                        editable = editable,
                        infoOpen = infoOpen,
                        onOpenNotes = { ids -> selectedNotes = ids },
                        onCommentRegion = { draftPick -> writing = draftPick }
                    )
                    current.kind == "video" -> ArtifactVideoStage(
                        artifact = current,
                        request = request,
                        api = api,
                        roomId = room.id,
                        onBindTimeReader = { reader -> videoReader = reader },
                    )
                    current.kind == "audio" -> ArtifactAudioStage(
                        artifact = current,
                        request = request,
                        api = api,
                        roomId = room.id,
                        infoMeta = infoMeta,
                        onBindTimeReader = { reader -> videoReader = reader },
                    )
                }
                val hideHtmlFloatUntilPainted =
                    current != null && (current.kind == "html" || current.kind == "url") && !isSourceView && !htmlVisualReady
                if (!loading && loadError.isEmpty() && !hideHtmlFloatUntilPainted) {
                    InspectorFloatDock(
                        modifier = Modifier.align(Alignment.BottomEnd).padding(end = 14.dp, bottom = 18.dp),
                        canSelectRegion = canSelectRegion,
                        regionActive = regionMode,
                        onToggleRegion = {
                            infoOpen = false
                            selection.clear()
                            regionMode = !regionMode
                        },
                        showComment = showCommentOrb,
                        commentCount = current?.comments?.size ?: 0,
                        onOpenComments = {
                            infoOpen = false
                            selection.clear()
                            if (current?.kind == "video" || current?.kind == "audio") {
                                videoTimeSec = videoReader?.invoke() ?: 0.0
                            }
                            selectedNotes = emptyList()
                        },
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

        editingNote?.let { targetNote ->
            NoteWriter(
                selection = Passage(targetNote.start, targetNote.end, targetNote.quote),
                close = { editingNote = null },
                initialText = targetNote.text,
            ) { text ->
                val target = artifact ?: return@NoteWriter
                val updated = api.updateComment(room.id, targetNote.id, text)
                artifact = target.copy(comments = target.comments.map { if (it.id == updated.id) updated else it })
                draft.attach(updated)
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
                    edit = if (!editable) null else { note -> editingNote = note },
                    remove = if (!editable) null else { note ->
                        api.deleteComment(room.id, note.id)
                        artifact = target.copy(comments = target.comments.filterNot { it.id == note.id })
                        draft.detach(note)
                        onChanged()
                    },
                    directPlaceholder = if (editable) directPlaceholder else null,
                    onAddDirect = if (!editable) null else { text ->
                        val activeTarget = artifact ?: return@NoteList
                        val fileNameFallback = activeTarget.path.removePrefix("http://").removePrefix("https://").trimEnd('/').substringAfterLast('/').ifBlank { activeTarget.path }
                        val (quote, meta) = when (activeTarget.kind) {
                            "image" -> wholeImageQuote to """{"x":0,"y":0,"w":1,"h":1}"""
                            "video", "audio" -> {
                                val sec = videoReader?.invoke() ?: videoTimeSec
                                videoTimeSec = sec
                                formatTimestamp(sec) to JSONObject().put("time", sec).toString()
                            }
                            "url" -> displayTitle.ifBlank { fileNameFallback } to """{"mode":"whole"}"""
                            else -> fileNameFallback to """{"mode":"whole"}"""
                        }
                        val note = api.artifactComment(
                            room = room.id,
                            message = request.messageId,
                            targetPath = activeTarget.path,
                            targetKind = activeTarget.kind,
                            targetMeta = meta,
                            start = 0,
                            end = 0,
                            quote = quote,
                            text = text,
                            key = UUID.randomUUID().toString(),
                        )
                        artifact = activeTarget.copy(comments = activeTarget.comments.filterNot { it.id == note.id } + note)
                        draft.attach(note)
                        onChanged()
                    },
                ) { selectedNotes = null }
            }
        }
    }
    if (inSharedDialog) {
        viewerBody()
    } else {
        FullscreenDialog(onBack ?: close, enabled = !selecting) {
            viewerBody()
        }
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
        if (path.isNotBlank()) {
            Text(
                path,
                Modifier.padding(top = 14.dp).panel(Paper, 10, false).clickable { context.copy(path) }.padding(12.dp, 8.dp),
                fontSize = 12.sp, fontFamily = FontFamily.Monospace, color = Ink
            )
        }
    }
}

private val ARTIFACT_MEDIA_SHORTCUT_RE = Regex("^media/[0-9]{4}-[0-9]{2}-[0-9]{2}/[a-zA-Z0-9._-]+$")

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

    var didInitialJump by remember(artifact.path, targetLine) { mutableStateOf(false) }

    LaunchedEffect(targetLine, lines.size) {
        if (!didInitialJump && targetLine != null && targetLine > 1 && lines.size > 1) {
            didInitialJump = true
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
            DisableFocusAutoScroll {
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
            }
            if (selecting && !selection.hidden && !vScroll.isScrollInProgress && !hScroll.isScrollInProgress) {
                selection.bounds?.let { bounds ->
                    ReaderToolbar(selection, bounds.translate(textOrigin - viewportOrigin), onComment)
                }
            }
        }
    }
}

@Composable
private fun ArtifactMarkdownStage(
    artifact: ArtifactData,
    editable: Boolean,
    selection: ReaderSelection,
    selecting: Boolean,
    writingPassage: Passage?,
    onOpenNotes: (List<Long>) -> Unit,
    onNavigate: (LocalArtifactLink) -> Unit,
    onComment: () -> Unit,
) {
    val scroll = rememberScrollState()
    var viewportOrigin by remember { mutableStateOf(IntOffset.Zero) }
    var textOrigin by remember { mutableStateOf(IntOffset.Zero) }
    val markdownNotes = remember(artifact.comments) {
        artifact.comments.filter { it.targetKind == "markdown" && !it.targetMeta.contains("\"mode\":\"whole\"") }
    }
    Box(
        Modifier.fillMaxWidth().fillMaxHeight().onGloballyPositioned {
            viewportOrigin = it.positionInRoot().round()
        }
    ) {
        DisableFocusAutoScroll {
            Column(Modifier.fillMaxSize().verticalScroll(scroll).padding(16.dp)) {
                RichText(
                    markdown = rememberMarkdown(16),
                    body = artifact.content,
                    collapsed = false,
                    modifier = Modifier.fillMaxWidth().onGloballyPositioned { textOrigin = it.positionInRoot().round() },
                    fontSize = 16,
                    notes = markdownNotes,
                    onHighlight = onOpenNotes,
                    onOpenLink = onNavigate,
                    selection = selection.takeIf { editable },
                    writing = writingPassage,
                )
            }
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
internal class ArtifactWebView(context: Context) : WebView(context) {
    var onActionHidden: ((Boolean) -> Unit)? = null
    var onNativeRect: ((IntRect) -> Unit)? = null
    var onActionFinished: (() -> Unit)? = null
    var loadedKey: String? = null
    var loadedTick: Int = Int.MIN_VALUE
    var navGen: Long = 0L
    var loadCount: Int = 0
    private var activeMode: WebReaderMode? = null

    init {
        outlineProvider = ViewOutlineProvider.BOUNDS
        clipToOutline = true
    }

    override fun onSizeChanged(w: Int, h: Int, ow: Int, oh: Int) {
        super.onSizeChanged(w, h, ow, oh)
        clipBounds = if (w > 0 && h > 0) Rect(0, 0, w, h) else null
    }

    override fun requestRectangleOnScreen(rect: Rect?, immediate: Boolean): Boolean = false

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

private data class PreviewScope(val scheme: String, val authority: String, val basePath: String) {
    fun matches(uri: Uri?): Boolean {
        if (uri == null) return false
        if (!uri.scheme.equals(scheme, ignoreCase = true) || !uri.encodedAuthority.equals(authority, ignoreCase = true)) {
            return false
        }
        val p = uri.encodedPath ?: return false
        return p == basePath || p.startsWith("$basePath/")
    }
}

private fun parsePreviewScope(liveUrl: String?): PreviewScope? {
    if (liveUrl.isNullOrBlank()) return null
    val uri = runCatching { Uri.parse(liveUrl) }.getOrNull() ?: return null
    val scheme = uri.scheme?.lowercase() ?: return null
    val authority = uri.encodedAuthority ?: return null
    val path = uri.encodedPath ?: return null
    val parts = path.split('/')
    if (parts.size < 5 || parts[1] != "hub" || parts[2] != "preview" || parts[3].isBlank() || parts[4].length != 48) {
        return null
    }
    return PreviewScope(scheme, authority, "/hub/preview/${parts[3]}/${parts[4]}")
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun ArtifactHtmlStage(
    artifact: ArtifactData,
    livePreviewUrl: String? = null,
    reloadTick: Int = 0,
    regionMode: Boolean,
    editable: Boolean,
    writingOpen: Boolean,
    activeNoteIds: List<Long> = emptyList(),
    onSelectingChange: (Boolean) -> Unit,
    onVisualReadyChange: (Boolean) -> Unit = {},
    onPick: (ArtifactDraft) -> Unit,
    onOpenNotes: (List<Long>) -> Unit,
    onPageTitle: ((String) -> Unit)? = null,
    onSubNavigate: ((String, String) -> Unit)? = null,
) {
    val context = LocalContext.current
    val mainHandler = remember { Handler(Looper.getMainLooper()) }
    val onOpenLatest by rememberUpdatedState(onOpenNotes)
    val onPageTitleLatest by rememberUpdatedState(onPageTitle)
    val onSubNavigateLatest by rememberUpdatedState(onSubNavigate)
    val onVisualReadyLatest by rememberUpdatedState(onVisualReadyChange)
    val allowedScope = remember(livePreviewUrl) { parsePreviewScope(livePreviewUrl) }
    val allowedScopeLatest by rememberUpdatedState(allowedScope)
    var webViewRef by remember { mutableStateOf<ArtifactWebView?>(null) }
    var ready by remember { mutableStateOf(false) }
    var visualReady by remember { mutableStateOf(false) }
    var activeNavGen by remember { mutableLongStateOf(1L) }
    var committedNavGen by remember { mutableLongStateOf(0L) }
    var pick by remember { mutableStateOf<HtmlSelectionPick?>(null) }
    var nativeRect by remember { mutableStateOf<IntRect?>(null) }
    var actionHidden by remember { mutableStateOf(false) }

    fun clearHtmlPick() {
        pick = null
        nativeRect = null
        actionHidden = false
        webViewRef?.finishSelectionMode()
        webViewRef?.evaluateJavascript("window.__swClearPick && window.__swClearPick();", null)
    }

    LaunchedEffect(visualReady) {
        onVisualReadyLatest(visualReady)
    }
    LaunchedEffect(pick != null) {
        onSelectingChange(pick != null)
    }
    DisposableEffect(Unit) {
        onDispose {
            onSelectingChange(false)
            onVisualReadyLatest(false)
        }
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
    val marksJsonLatest by rememberUpdatedState(marksJson)
    val activeNoteIdsLatest by rememberUpdatedState(activeNoteIds)
    val regionActiveLatest by rememberUpdatedState(regionMode && editable)

    fun syncOverlayState(view: WebView) {
        val activeArr = JSONArray()
        for (id in activeNoteIdsLatest) activeArr.put(id)
        val payload = JSONObject()
            .put("regionMode", regionActiveLatest)
            .put("marks", JSONArray(marksJsonLatest))
            .put("activeIds", activeArr)
            .toString()
        view.evaluateJavascript("window.__swSync && window.__swSync($payload);", null)
    }

    fun revealWhenPainted(view: ArtifactWebView?, gen: Long) {
        val target = view ?: return
        if (gen <= 0L || target.navGen != gen || visualReady) return
        target.postVisualStateCallback(gen, object : WebView.VisualStateCallback() {
            override fun onComplete(requestId: Long) {
                if (target.navGen == requestId) {
                    visualReady = true
                }
            }
        })
    }

    val stableContentKey = remember(allowedScope, livePreviewUrl, artifact.content) {
        if (allowedScope != null) "scope:${allowedScope.scheme}://${allowedScope.authority}${allowedScope.basePath}"
        else livePreviewUrl ?: ("html:" + artifact.content)
    }

    // Single unified navigation effect so concurrent content + reloadTick updates (e.g. manual
    // HTML refresh when file content also changed on disk) never load the document twice.
    LaunchedEffect(webViewRef, stableContentKey, reloadTick) {
        val view = webViewRef ?: return@LaunchedEffect
        val keyChanged = view.loadedKey != stableContentKey
        val tickChanged = view.loadedTick != reloadTick
        if (keyChanged || tickChanged) {
            val gen = ++view.navGen
            view.loadedKey = stableContentKey
            view.loadedTick = reloadTick
            view.loadCount++
            activeNavGen = gen
            committedNavGen = 0L
            ready = false
            visualReady = false
            clearHtmlPick()
            if (livePreviewUrl != null) {
                if (!keyChanged && tickChanged) view.reload() else view.loadUrl(livePreviewUrl)
            } else {
                view.loadDataWithBaseURL(
                    ANDROID_ARTIFACT_BASE_URL,
                    composeAndroidArtifactHtml(artifact.content),
                    "text/html",
                    "UTF-8",
                    ANDROID_ARTIFACT_BASE_URL,
                )
            }
        }
    }

    // Safety fallback for live URLs where CSP or non-HTML responses omit StudioWireBridge
    // and streaming resources delay onPageFinished after Chromium has already committed pixels.
    LaunchedEffect(activeNavGen, committedNavGen, visualReady) {
        if (!visualReady && activeNavGen > 0L && committedNavGen == activeNavGen) {
            delay(450)
            if (!visualReady && webViewRef?.navGen == activeNavGen) {
                revealWhenPainted(webViewRef, activeNavGen)
                delay(450)
                if (!visualReady && webViewRef?.navGen == activeNavGen) {
                    visualReady = true
                }
            }
        }
    }
    LaunchedEffect(activeNavGen, visualReady) {
        if (!visualReady && activeNavGen > 0L) {
            delay(6000)
            if (!visualReady && webViewRef?.navGen == activeNavGen) {
                visualReady = true
            }
        }
    }

    LaunchedEffect(webViewRef, ready, marksJson, activeNoteIds, regionMode, editable) {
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
                modifier = Modifier.fillMaxSize().clipToBounds(),
                factory = { ctx ->
                    ArtifactWebView(ctx).apply {
                        setBackgroundColor(android.graphics.Color.WHITE)
                        isVerticalScrollBarEnabled = false
                        isHorizontalScrollBarEnabled = false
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
                            private fun trustedMainFrame(): Boolean {
                                val currentUrl = webViewRef?.url ?: return false
                                val uri = runCatching { Uri.parse(currentUrl) }.getOrNull() ?: return false
                                val scopeObj = allowedScopeLatest
                                return if (scopeObj != null) scopeObj.matches(uri)
                                else uri.host == ANDROID_ARTIFACT_HOST
                            }
                            @JavascriptInterface
                            fun onReady() {
                                mainHandler.post {
                                    val view = webViewRef ?: return@post
                                    if (trustedMainFrame()) {
                                        ready = true
                                        syncOverlayState(view)
                                        revealWhenPainted(view, view.navGen)
                                    }
                                }
                            }
                            @JavascriptInterface
                            fun onTitle(title: String) {
                                mainHandler.post {
                                    if (trustedMainFrame()) onPageTitleLatest?.invoke(title)
                                }
                            }
                            @JavascriptInterface
                            fun onNavigate(pageUrl: String, suffix: String) {
                                mainHandler.post {
                                    val view = webViewRef ?: return@post
                                    if (!trustedMainFrame()) return@post
                                    val scopeObj = allowedScopeLatest
                                    if (scopeObj != null && suffix.startsWith("/") && !suffix.startsWith("//")) {
                                        val activeViewUri = runCatching { Uri.parse(view.url.orEmpty()) }.getOrNull()
                                        if (scopeObj.matches(activeViewUri)) {
                                            pick = null
                                            nativeRect = null
                                            actionHidden = false
                                            view.finishSelectionMode()
                                            ready = true
                                            revealWhenPainted(view, view.navGen)
                                            onSubNavigateLatest?.invoke(pageUrl, suffix)
                                        }
                                    } else {
                                        ready = true
                                        revealWhenPainted(view, view.navGen)
                                    }
                                }
                            }
                            @JavascriptInterface
                            fun onSelectText(quote: String, selector: String, tag: String, l: Double, t: Double, r: Double, b: Double) {
                                onSelectTextAt(quote, selector, tag, -1, l, t, r, b)
                            }
                            @JavascriptInterface
                            fun onSelectTextAt(quote: String, selector: String, tag: String, textOffset: Int, l: Double, t: Double, r: Double, b: Double) {
                                val clean = quote.trim()
                                if (clean.isEmpty()) return
                                val metaObj = JSONObject().put("mode", "text").put("selector", selector.take(240))
                                if (tag.isNotBlank()) metaObj.put("tag", tag.take(180))
                                if (textOffset >= 0) metaObj.put("textOffset", textOffset)
                                val meta = metaObj.toString()
                                mainHandler.post {
                                    if (!trustedMainFrame()) return@post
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
                                    if (!trustedMainFrame()) return@post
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
                                    if (!trustedMainFrame()) return@post
                                    val current = pick ?: return@post
                                    pick = current.copy(jsRect = ratioRect(webViewRef, l, t, r, b))
                                }
                            }
                            @JavascriptInterface
                            fun onOpenPin(id: Long) {
                                mainHandler.post { if (trustedMainFrame()) onOpenLatest(listOf(id)) }
                            }
                            @JavascriptInterface
                            fun onOpenNotes(idsJson: String) {
                                val ids = runCatching {
                                    val arr = JSONArray(idsJson)
                                    buildList {
                                        for (i in 0 until arr.length()) {
                                            val v = arr.optLong(i, -1L)
                                            if (v > 0L) add(v)
                                        }
                                    }
                                }.getOrDefault(emptyList())
                                if (ids.isEmpty()) return
                                mainHandler.post { if (trustedMainFrame()) onOpenLatest(ids) }
                            }
                        }, "StudioWireBridge")
                        webViewClient = object : WebViewClient() {
                            override fun shouldInterceptRequest(view: WebView?, req: WebResourceRequest?): WebResourceResponse? {
                                val url = req?.url ?: return null
                                if (allowedScopeLatest == null && !req.isForMainFrame && url.host.equals(ANDROID_ARTIFACT_HOST, ignoreCase = true)) {
                                    return WebResourceResponse("text/plain", "UTF-8", 204, "No Content", emptyMap(), ByteArrayInputStream(ByteArray(0)))
                                }
                                return super.shouldInterceptRequest(view, req)
                            }
                            override fun onPageCommitVisible(view: WebView?, url: String?) {
                                super.onPageCommitVisible(view, url)
                                val wv = view as? ArtifactWebView ?: return
                                if (!url.isNullOrBlank() && url != "about:blank") {
                                    committedNavGen = wv.navGen
                                }
                            }
                            override fun onPageFinished(view: WebView?, url: String?) {
                                super.onPageFinished(view, url)
                                val wv = view as? ArtifactWebView ?: return
                                if (!url.isNullOrBlank() && url != "about:blank") {
                                    revealWhenPainted(wv, wv.navGen)
                                }
                            }
                            override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: WebResourceError?) {
                                super.onReceivedError(view, request, error)
                                if (request?.isForMainFrame == true) {
                                    val wv = view as? ArtifactWebView ?: return
                                    revealWhenPainted(wv, wv.navGen)
                                }
                            }
                            override fun onReceivedHttpError(view: WebView?, request: WebResourceRequest?, errorResponse: WebResourceResponse?) {
                                super.onReceivedHttpError(view, request, errorResponse)
                                if (request?.isForMainFrame == true) {
                                    val wv = view as? ArtifactWebView ?: return
                                    revealWhenPainted(wv, wv.navGen)
                                }
                            }
                            override fun shouldOverrideUrlLoading(view: WebView?, req: WebResourceRequest?): Boolean {
                                val url = req?.url ?: return true
                                val scheme = url.scheme?.lowercase().orEmpty()
                                val scopeObj = allowedScopeLatest
                                if (!req.isForMainFrame) {
                                    if (scheme in listOf("about", "data", "blob")) return false
                                    return if (scopeObj != null) !scopeObj.matches(url)
                                    else scheme !in listOf("http", "https")
                                }
                                if (scopeObj != null && scopeObj.matches(url)) {
                                    return false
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
                        navGen = 1L
                        loadedKey = stableContentKey
                        loadedTick = reloadTick
                        loadCount = 1
                        webViewRef = this
                        if (livePreviewUrl != null) {
                            loadUrl(livePreviewUrl)
                        } else {
                            loadDataWithBaseURL(
                                ANDROID_ARTIFACT_BASE_URL,
                                composeAndroidArtifactHtml(artifact.content),
                                "text/html",
                                "UTF-8",
                                ANDROID_ARTIFACT_BASE_URL,
                            )
                        }
                    }
                }
            )
            if (!visualReady) {
                ArtifactLoadingPlaceholder()
            }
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
                            val draft = ArtifactDraft(artifact.kind, 0, 0, activePick.quote, activePick.meta)
                            clearHtmlPick()
                            onPick(draft)
                        }
                    )
                } else {
                    FloatingActions(
                        bounds = bounds,
                        cancel = ::clearHtmlPick,
                        comment = {
                            val draft = ArtifactDraft(artifact.kind, 0, 0, activePick.quote, activePick.meta)
                            clearHtmlPick()
                            onPick(draft)
                        }
                    )
                }
            }
        }
    }
}

private fun clampImagePanOffset(zoom: Float, raw: Offset, boxSize: IntSize, stageSize: IntSize): Offset {
    if (zoom <= 1.001f || boxSize.width <= 0 || boxSize.height <= 0) return Offset.Zero
    val baseW = boxSize.width.toFloat()
    val baseH = boxSize.height.toFloat()
    val viewW = if (stageSize.width > 0) stageSize.width.toFloat() else baseW
    val viewH = if (stageSize.height > 0) stageSize.height.toFloat() else baseH
    val maxX = max(0f, (baseW * zoom - min(baseW, viewW)) / 2f)
    val maxY = max(0f, (baseH * zoom - min(baseH, viewH)) / 2f)
    return Offset(raw.x.coerceIn(-maxX, maxX), raw.y.coerceIn(-maxY, maxY))
}

@Composable
private fun ArtifactImageStage(
    artifact: ArtifactData,
    request: ArtifactRequest,
    api: Hub.Api,
    roomId: String,
    regionMode: Boolean,
    editable: Boolean,
    infoOpen: Boolean,
    onOpenNotes: (List<Long>) -> Unit,
    onCommentRegion: (ArtifactDraft) -> Unit,
) {
    val wholeLabel = stringResource(R.string.artifact_whole_image)
    var rawBytes by remember(artifact.path, request.mediaId) { mutableStateOf<ByteArray?>(null) }
    var bitmap by remember(artifact.path, request.mediaId) { mutableStateOf<Bitmap?>(null) }
    var thumbBitmap by remember(artifact.path, request.mediaId) { mutableStateOf<Bitmap?>(null) }
    var failed by remember(artifact.path, request.mediaId) { mutableStateOf(false) }
    var region by remember(artifact.path) { mutableStateOf<NormalizedRegion?>(null) }
    var draggingRegion by remember { mutableStateOf(false) }
    var zoom by remember(artifact.path) { mutableFloatStateOf(1f) }
    var pan by remember(artifact.path) { mutableStateOf(Offset.Zero) }
    var stageSize by remember { mutableStateOf(IntSize.Zero) }
    var boxSize by remember { mutableStateOf(IntSize.Zero) }
    var boxOriginInStage by remember { mutableStateOf(Offset.Zero) }
    val isSvg = artifact.mime.contains("svg", ignoreCase = true) || artifact.path.endsWith(".svg", ignoreCase = true)

    LaunchedEffect(regionMode) {
        if (!regionMode) {
            region = null
            draggingRegion = false
        }
    }

    LaunchedEffect(artifact.path, request.mediaId) {
        failed = false
        if (!isSvg) launch {
            try {
                val cached = if (request.mediaId != null) api.peekImage(request.mediaId, full = false)
                else api.peekArtifactRaw(roomId, artifact.path, request.sender, thumb = true)
                val thumbBytes = if (cached != null) cached
                else if (request.mediaId != null) api.image(request.mediaId, full = false)
                else api.artifactRaw(roomId, artifact.path, request.sender, thumb = true)
                val decodedThumb = withContext(Dispatchers.Default) { decodeBitmap(thumbBytes, 768) }
                if (decodedThumb != null) thumbBitmap = decodedThumb
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
            }
        }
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
    val displayable = bitmap != null || thumbBitmap != null || (isSvg && rawBytes != null)

    val marks = remember(artifact.comments) {
        artifact.comments.mapNotNull { note ->
            parseRegionMeta(note.targetMeta)?.let { note to it }
        }.sortedWith(
            compareBy<Pair<Note, NormalizedRegion>> { it.second.y }
                .thenBy { it.second.x }
                .thenBy { it.first.id }
        ).mapIndexed { index, (note, reg) -> Triple(index + 1, note, reg) }
    }

    BackHandler(enabled = region != null) { region = null }

    val zoomMoved = zoom > 1.01f || pan.getDistance() > 2f
    Column(
        Modifier.fillMaxSize().background(Paper).clickable(
            enabled = region != null,
            interactionSource = null,
            indication = null,
        ) { region = null }
    ) {
        Box(
            Modifier.fillMaxWidth().weight(1f).clip(RoundedCornerShape(0.dp)).padding(12.dp)
                .onGloballyPositioned {
                    stageSize = it.size
                }
                .then(
                    if (regionMode && editable) Modifier
                    else Modifier
                        .pointerInput(regionMode, editable) {
                            detectTapGestures(
                                onDoubleTap = { tapOffset ->
                                    if (zoom > 1.05f) {
                                        zoom = 1f
                                        pan = Offset.Zero
                                    } else {
                                        val nextZoom = 2.2f
                                        val cx = stageSize.width / 2f
                                        val cy = stageSize.height / 2f
                                        val dx = tapOffset.x - cx
                                        val dy = tapOffset.y - cy
                                        zoom = nextZoom
                                        pan = clampImagePanOffset(
                                            nextZoom,
                                            Offset(dx * (1f - nextZoom), dy * (1f - nextZoom)),
                                            boxSize,
                                            stageSize,
                                        )
                                    }
                                }
                            )
                        }
                        .pointerInput(regionMode, editable) {
                            val touchSlop = viewConfiguration.touchSlop
                            awaitEachGesture {
                                awaitFirstDown(requireUnconsumed = false)
                                var gestureLocked = false
                                do {
                                    val event = awaitPointerEvent()
                                    val pressedCount = event.changes.count { it.pressed }
                                    if (pressedCount >= 2) {
                                        val zChange = event.calculateZoom()
                                        val pChange = event.calculatePan()
                                        val centroid = event.calculateCentroid(useCurrent = false)
                                        if (abs(zChange - 1f) > 0.004f || pChange.getDistance() > 0.5f) {
                                            val prevZoom = zoom
                                            val nextZoom = (prevZoom * zChange).coerceIn(1f, 6f)
                                            if (nextZoom <= 1.001f) {
                                                zoom = 1f
                                                pan = Offset.Zero
                                            } else {
                                                val cx = stageSize.width / 2f
                                                val cy = stageSize.height / 2f
                                                val dx = if (centroid.isSpecified) centroid.x - cx else 0f
                                                val dy = if (centroid.isSpecified) centroid.y - cy else 0f
                                                val ratio = nextZoom / prevZoom
                                                val nextPan = Offset(
                                                    dx - (dx - pan.x) * ratio + pChange.x,
                                                    dy - (dy - pan.y) * ratio + pChange.y,
                                                )
                                                zoom = nextZoom
                                                pan = clampImagePanOffset(nextZoom, nextPan, boxSize, stageSize)
                                            }
                                            event.changes.forEach { if (it.positionChanged()) it.consume() }
                                        }
                                    } else if (pressedCount == 1 && zoom > 1.001f) {
                                        val pChange = event.calculatePan()
                                        if (!gestureLocked && pChange.getDistance() > touchSlop * 0.45f) {
                                            gestureLocked = true
                                        }
                                        if (gestureLocked && pChange != Offset.Zero) {
                                            pan = clampImagePanOffset(zoom, pan + pChange, boxSize, stageSize)
                                            event.changes.forEach { if (it.positionChanged()) it.consume() }
                                        }
                                    }
                                } while (event.changes.any { it.pressed })
                            }
                        }
                ),
            contentAlignment = Alignment.Center
        ) {
            when {
                failed -> Text(stringResource(R.string.artifact_load_failed), color = Red)
                !displayable -> CircularProgressIndicator(Modifier.size(28.dp))
                else -> {
                    val shown = bitmap ?: thumbBitmap
                    val ratio = shown?.let { (it.width.toFloat() / it.height.toFloat()).coerceIn(0.35f, 3.2f) } ?: 1.35f
                    Box(
                        Modifier.fillMaxWidth().aspectRatio(ratio, matchHeightConstraintsFirst = false)
                            .onGloballyPositioned {
                                boxSize = it.size
                                boxOriginInStage = it.positionInParent()
                            }
                            .graphicsLayer {
                                scaleX = zoom
                                scaleY = zoom
                                translationX = pan.x
                                translationY = pan.y
                            }
                            .clip(RoundedCornerShape(10.dp)).background(Color.White)
                            .then(if (!editable || !regionMode) Modifier else Modifier
                                .pointerInput(regionMode, editable) {
                                    detectTapGestures {
                                        if (region != null) region = null
                                    }
                                }
                                .pointerInput(regionMode, editable) {
                                    var start = Offset.Zero
                                    detectDragGestures(
                                        onDragStart = { start = it; draggingRegion = true },
                                        onDragEnd = { draggingRegion = false },
                                        onDragCancel = { draggingRegion = false },
                                        onDrag = { change, _ ->
                                            change.consume()
                                            if (boxSize.width > 0 && boxSize.height > 0) {
                                                val ax = (min(start.x, change.position.x) / boxSize.width).coerceIn(0f, 1f)
                                                val ay = (min(start.y, change.position.y) / boxSize.height).coerceIn(0f, 1f)
                                                val bx = (max(start.x, change.position.x) / boxSize.width).coerceIn(0f, 1f)
                                                val by = (max(start.y, change.position.y) / boxSize.height).coerceIn(0f, 1f)
                                                region = NormalizedRegion(ax, ay, max(0.015f, bx - ax), max(0.015f, by - ay))
                                            }
                                        }
                                    )
                                }
                            )
                    ) {
                        val bmp = bitmap
                        val thumb = thumbBitmap
                        when {
                            bmp != null -> Image(bmp.asImageBitmap(), artifact.name, Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
                            thumb != null -> Image(thumb.asImageBitmap(), artifact.name, Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
                            isSvg && rawBytes != null -> {
                                val b64 = remember(rawBytes) { Base64.encodeToString(rawBytes, Base64.NO_WRAP) }
                                AndroidView(
                                    modifier = Modifier.fillMaxSize().clipToBounds(),
                                    factory = { ctx ->
                                        WebView(ctx).apply {
                                            outlineProvider = ViewOutlineProvider.BOUNDS
                                            clipToOutline = true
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
                        }
                        if (bitmap == null && !isSvg) {
                            CornerLoading(Modifier.align(Alignment.TopEnd).padding(8.dp))
                        }
                        val density = LocalDensity.current
                        val invZoom = (1f / zoom).coerceIn(0.16f, 1f)
                        for ((num, note, m) in marks) {
                            if (boxSize.width > 0 && boxSize.height > 0) {
                                val leftDp = with(density) { (m.x * boxSize.width).toDp() }
                                val topDp = with(density) { (m.y * boxSize.height).toDp() }
                                val wDp = with(density) { (m.w.coerceAtMost(1f - m.x) * boxSize.width).coerceAtLeast(16f * invZoom).toDp() }
                                val hDp = with(density) { (m.h.coerceAtMost(1f - m.y) * boxSize.height).coerceAtLeast(16f * invZoom).toDp() }
                                Box(
                                    Modifier.offset(leftDp, topDp).size(wDp, hDp)
                                        .background(Color(0x3DFFDC62), RoundedCornerShape((4f * invZoom).dp))
                                        .border((2f * invZoom).dp, Color(0xFFE59400), RoundedCornerShape((4f * invZoom).dp))
                                        .clickable { onOpenNotes(listOf(note.id)) }
                                )
                                Box(
                                    Modifier.offset((leftDp - 9.dp).coerceAtLeast(0.dp), (topDp - 10.dp).coerceAtLeast(0.dp))
                                        .graphicsLayer { scaleX = invZoom; scaleY = invZoom }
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
                                        .background(Color(0x33FFDC62), RoundedCornerShape((4f * invZoom).dp))
                                        .border((2f * invZoom).dp, Color(0xFFD18C00), RoundedCornerShape((4f * invZoom).dp))
                                )
                            }
                        }
                    }
                    val selectedRegion = region
                    if (editable && regionMode && !draggingRegion && selectedRegion != null && boxSize.width > 0 && boxSize.height > 0) {
                        val bw = boxSize.width.toFloat()
                        val bh = boxSize.height.toFloat()
                        val cx = bw / 2f
                        val cy = bh / 2f
                        fun mapX(nx: Float) = (boxOriginInStage.x + cx + (nx * bw - cx) * zoom + pan.x).roundToInt()
                        fun mapY(ny: Float) = (boxOriginInStage.y + cy + (ny * bh - cy) * zoom + pan.y).roundToInt()
                        val bounds = IntRect(
                            mapX(selectedRegion.x),
                            mapY(selectedRegion.y),
                            mapX(selectedRegion.x + selectedRegion.w),
                            mapY(selectedRegion.y + selectedRegion.h),
                        )
                        val whole = selectedRegion.x == 0f && selectedRegion.y == 0f
                            && selectedRegion.w >= 0.999f && selectedRegion.h >= 0.999f
                        val quoteText = if (whole) wholeLabel else stringResource(
                            R.string.artifact_image_region,
                            (selectedRegion.x * 100).roundToInt(), (selectedRegion.y * 100).roundToInt(),
                            (selectedRegion.w * 100).roundToInt(), (selectedRegion.h * 100).roundToInt()
                        )
                        FloatingActions(
                            bounds = bounds,
                            cancel = { region = null },
                            comment = {
                                val meta = JSONObject()
                                    .put("x", round5(selectedRegion.x)).put("y", round5(selectedRegion.y))
                                    .put("w", round5(selectedRegion.w)).put("h", round5(selectedRegion.h))
                                    .toString()
                                onCommentRegion(ArtifactDraft("image", 0, 0, quoteText, meta))
                                region = null
                            },
                            handle = 6.dp,
                        )
                    }
                    if (zoomMoved && !infoOpen) {
                        Box(
                            Modifier.align(Alignment.TopCenter)
                                .height(28.dp)
                                .clip(RoundedCornerShape(999.dp))
                                .background(Color(0xB818161F))
                                .pointerInput(Unit) {
                                    detectTapGestures(
                                        onDoubleTap = {
                                            zoom = 1f
                                            pan = Offset.Zero
                                        },
                                    )
                                }
                                .padding(horizontal = 13.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                "${(zoom * 100).roundToInt()}%",
                                color = Color.White,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                softWrap = false,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ArtifactVideoStage(
    artifact: ArtifactData,
    request: ArtifactRequest,
    api: Hub.Api,
    roomId: String,
    onBindTimeReader: (() -> Double) -> Unit,
) {
    val context = LocalContext.current
    var tempFile by remember(artifact.path) { mutableStateOf<File?>(null) }
    var failed by remember(artifact.path) { mutableStateOf(false) }
    var videoViewRef by remember { mutableStateOf<VideoView?>(null) }

    LaunchedEffect(videoViewRef) {
        onBindTimeReader {
            val view = videoViewRef
            view?.pause()
            ((view?.currentPosition ?: 0) / 1000.0 * 1000.0).roundToInt() / 1000.0
        }
    }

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

    Box(Modifier.fillMaxSize().background(Paper).padding(12.dp), contentAlignment = Alignment.Center) {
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
}

@Composable
private fun ArtifactAudioStage(
    artifact: ArtifactData,
    request: ArtifactRequest,
    api: Hub.Api,
    roomId: String,
    infoMeta: String,
    onBindTimeReader: (() -> Double) -> Unit,
) {
    val context = LocalContext.current
    var tempFile by remember(artifact.path) { mutableStateOf<File?>(null) }
    var failed by remember(artifact.path) { mutableStateOf(false) }
    var player by remember(artifact.path) { mutableStateOf<MediaPlayer?>(null) }
    var playing by remember(artifact.path) { mutableStateOf(false) }
    var positionMs by remember(artifact.path) { mutableIntStateOf(0) }
    var durationMs by remember(artifact.path) { mutableIntStateOf(0) }

    LaunchedEffect(player) {
        onBindTimeReader {
            val mp = player
            if (mp != null) {
                runCatching {
                    if (mp.isPlaying) {
                        mp.pause()
                        playing = false
                    }
                    positionMs = mp.currentPosition
                }
            }
            ((positionMs / 1000.0) * 1000.0).roundToInt() / 1000.0
        }
    }

    LaunchedEffect(playing, player) {
        val mp = player ?: return@LaunchedEffect
        while (playing) {
            runCatching { positionMs = mp.currentPosition }
            delay(120)
        }
    }

    DisposableEffect(artifact.path) {
        onDispose {
            runCatching { player?.release() }
            player = null
            tempFile?.delete()
        }
    }

    LaunchedEffect(artifact.path) {
        failed = false
        try {
            val bytes = api.artifactRaw(roomId, artifact.path, request.sender, thumb = false, cacheable = false)
            val ext = artifact.path.substringAfterLast('.', "mp3").take(6)
            val file = withContext(Dispatchers.IO) {
                File.createTempFile("sw-audio-", ".$ext", context.cacheDir).apply { writeBytes(bytes) }
            }
            tempFile = file
            val mp = MediaPlayer().apply {
                setDataSource(file.absolutePath)
                prepare()
                setOnCompletionListener {
                    playing = false
                    positionMs = duration.coerceAtLeast(0)
                }
            }
            durationMs = mp.duration.coerceAtLeast(0)
            player = mp
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            failed = true
        }
    }

    Box(Modifier.fillMaxSize().background(Paper).padding(18.dp), contentAlignment = Alignment.Center) {
        val mp = player
        when {
            failed -> Text(stringResource(R.string.artifact_load_failed), color = Red)
            mp == null -> CircularProgressIndicator(Modifier.size(28.dp))
            else -> Column(
                Modifier.widthIn(max = 420.dp).fillMaxWidth().panel(Color.White, 16).padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Box(
                        Modifier.size(44.dp).clip(RoundedCornerShape(12.dp))
                            .background(Color(0xFFF1EBFE))
                            .border(1.dp, Color(0x455B38C9), RoundedCornerShape(12.dp)),
                        contentAlignment = Alignment.Center,
                    ) {
                        WireIcon(R.drawable.ic_music, null, size = 21, tint = Color(0xFF5B38C9))
                    }
                    Column(Modifier.weight(1f)) {
                        Text(artifact.name, fontWeight = FontWeight.Bold, fontSize = 14.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, color = Ink)
                        if (infoMeta.isNotBlank()) {
                            Text(infoMeta, color = Muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Box(
                        Modifier.size(40.dp).clip(CircleShape).background(Sun).border(1.5.dp, Ink, CircleShape)
                            .clickable {
                                runCatching {
                                    if (mp.isPlaying) {
                                        mp.pause()
                                        playing = false
                                    } else {
                                        if (durationMs > 0 && mp.currentPosition >= durationMs - 80) {
                                            mp.seekTo(0)
                                        }
                                        mp.start()
                                        playing = true
                                    }
                                    positionMs = mp.currentPosition
                                }
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        WireIcon(if (playing) R.drawable.ic_pause else R.drawable.ic_play, null, size = 17, tint = Ink)
                    }
                    val total = durationMs.coerceAtLeast(1)
                    Slider(
                        value = (positionMs.toFloat() / total.toFloat()).coerceIn(0f, 1f),
                        onValueChange = { frac ->
                            val target = (frac * total).toInt().coerceIn(0, durationMs)
                            positionMs = target
                            runCatching { mp.seekTo(target) }
                        },
                        modifier = Modifier.weight(1f),
                    )
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(formatTimestamp(positionMs / 1000.0), fontFamily = FontFamily.Monospace, fontSize = 12.sp, color = Muted)
                    Text(formatTimestamp(durationMs / 1000.0), fontFamily = FontFamily.Monospace, fontSize = 12.sp, color = Muted)
                }
            }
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
html,body,*{scrollbar-width:none;-ms-overflow-style:none}
html::-webkit-scrollbar,body::-webkit-scrollbar,*::-webkit-scrollbar{display:none}
html.sw-region,html.sw-region *{user-select:none!important;-webkit-user-select:none!important;touch-action:pinch-zoom!important}
.sw-overlay{position:absolute;left:0;top:0;pointer-events:none;z-index:2147483647}
.sw-box,.sw-region-box{position:absolute;box-sizing:border-box;border:2px solid #e9a400;border-radius:6px;background:rgba(255,220,98,.22);pointer-events:none}
.sw-box.sw-active,.sw-region-box.sw-active{border-color:#d18c00;background:rgba(255,220,98,.36)}
.sw-text-mark{position:absolute;box-sizing:border-box;border-bottom:2px solid #f0c040;background:transparent;pointer-events:none}
.sw-text-mark.sw-active{border-bottom:2px solid #d18c00;border-radius:2px;background:rgba(240,192,64,.28)}
.sw-draft{position:absolute;box-sizing:border-box;border:2px dashed #d18c00;border-radius:6px;background:rgba(255,220,98,.24);pointer-events:none}
.sw-pin{position:absolute;display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:22px;padding:0 5px;border:1.5px solid #2a2533;border-radius:999px;background:#ffdc62;color:#24222c;box-shadow:1px 2px 0 #24222c;font:700 11px/1 system-ui,sans-serif;pointer-events:auto}
</style><script id="sw-harness">
(function(){
  var bridge=(window===window.top)?window.StudioWireBridge:null;
  try{delete window.StudioWireBridge;}catch(_){}
  (function(){
    var ok=false;
    try{ok=!!window.localStorage;if(ok)window.localStorage.getItem('__sw');}catch(_){ok=false;}
    if(!ok){
      function makeStore(){
        var _mem=Object.create(null);
        return {
          getItem:function(k){return Object.prototype.hasOwnProperty.call(_mem,k)?_mem[k]:null;},
          setItem:function(k,v){_mem[k]=String(v);},
          removeItem:function(k){delete _mem[k];},
          clear:function(){_mem=Object.create(null);},
          key:function(i){return Object.keys(_mem)[i]||null;},
          get length(){return Object.keys(_mem).length;}
        };
      }
      try{
        Object.defineProperty(window,'localStorage',{value:makeStore(),configurable:true});
        Object.defineProperty(window,'sessionStorage',{value:makeStore(),configurable:true});
      }catch(_){}
    }
  })();
  var state={regionMode:false,marks:[],activeIds:[],drag:null,draftDoc:null};
  var rafPending=0,bodyObserver=null,observedBody=null;
  function isOverlayNode(n){
    if(!n)return false;
    var el=n.nodeType===1?n:n.parentElement;
    return !!(el&&(el.id==='sw-ov'||el.id==='sw-overlay-root'||(el.closest&&el.closest('#sw-ov,#sw-overlay-root,.sw-overlay'))));
  }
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
  function tagFor(el){
    if(!el||el.nodeType!==1||el===document.body||el===document.documentElement)return '';
    try{
      var c=el.cloneNode(false);
      if(c.classList){
        Array.prototype.slice.call(c.classList).forEach(function(k){if(k.indexOf('sw-')===0)c.classList.remove(k);});
        if(!c.className)c.removeAttribute('class');
      }
      return String(c.outerHTML||'').replace(/<\/[^>]+>\s*$/,'').replace(/\s+/g,' ').trim().slice(0,180);
    }catch(_){return '<'+String(el.tagName||'').toLowerCase()+'>';}
  }
  function quoteFor(el){
    var t=String((el&&(el.innerText||el.textContent||el.getAttribute('aria-label')||el.getAttribute('alt')||el.getAttribute('title')||el.getAttribute('placeholder')))||'').replace(/\s+/g,' ').trim();
    return t.slice(0,180)||selFor(el);
  }
  function collapseWhitespace(raw){return String(raw||'').replace(/\s+/g,' ').trim();}
  function isElementHidden(el){
    if(!el||el.nodeType!==1||!el.isConnected)return true;
    var cur=el;
    while(cur&&cur.nodeType===1){
      if(cur.hasAttribute('hidden'))return true;
      var cs=window.getComputedStyle(cur);
      if(cs.display==='none'||parseFloat(cs.opacity)===0)return true;
      if(cur===el&&(cs.visibility==='hidden'||cs.visibility==='collapse'))return true;
      if(cur!==document.body&&cur!==document.documentElement){
        var ox=cs.overflowX||cs.overflow||'visible',oy=cs.overflowY||cs.overflow||'visible';
        if(ox!=='visible'||oy!=='visible'){
          var ar=cur.getBoundingClientRect();
          if(ox!=='visible'&&ar.width<=0)return true;
          if(oy!=='visible'&&ar.height<=0)return true;
        }
      }
      cur=cur.parentElement;
    }
    return false;
  }
  function visibleInAncestors(rc,node){
    if(!rc||rc.width<=0||rc.height<=0)return false;
    var l=rc.left,t=rc.top,r=rc.right,b=rc.bottom;
    var cur=node&&(node.nodeType===1?node:node.parentElement);
    while(cur&&cur.nodeType===1&&cur!==document.body&&cur!==document.documentElement){
      var cs=window.getComputedStyle(cur);
      var ox=cs.overflowX||cs.overflow||'visible',oy=cs.overflowY||cs.overflow||'visible';
      if(ox!=='visible'||oy!=='visible'){
        var ar=cur.getBoundingClientRect();
        if(ox!=='visible'){if(ar.width<=0)return false;if(ar.left>l)l=ar.left;if(ar.right<r)r=ar.right;}
        if(oy!=='visible'){if(ar.height<=0)return false;if(ar.top>t)t=ar.top;if(ar.bottom<b)b=ar.bottom;}
        if(r-l<=0.5||b-t<=0.5)return false;
      }
      cur=cur.parentElement;
    }
    return true;
  }
  function isElementBoxVisible(el){
    if(!el||isElementHidden(el))return false;
    if(el===document.body||el===document.documentElement)return true;
    var rects=el.getClientRects();
    for(var i=0;i<rects.length;i++){
      if(rects[i].width>0&&rects[i].height>0&&visibleInAncestors(rects[i],el.parentElement))return true;
    }
    return false;
  }
  function normalizedText(container){
    var chars=[],map=[],pending=null;
    if(!container||isElementHidden(container))return {text:'',map:map};
    var walker=document.createTreeWalker(container,NodeFilter.SHOW_TEXT,{acceptNode:function(node){
      var p=node.parentElement;
      if(!p||isOverlayNode(p)||p.closest('script,style,noscript,template,textarea'))return NodeFilter.FILTER_REJECT;
      if(isElementHidden(p))return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }});
    var node;
    while((node=walker.nextNode())){
      var raw=node.nodeValue||'';
      for(var i=0;i<raw.length;i++){
        var ch=raw.charAt(i);
        if(/\s/.test(ch)){if(chars.length&&chars[chars.length-1]!==' '&&!pending)pending={node:node,offset:i};}
        else{if(pending&&chars.length){chars.push(' ');map.push(pending);}pending=null;chars.push(ch);map.push({node:node,offset:i});}
      }
    }
    return {text:chars.join(''),map:map};
  }
  function rangeRects(range){
    var raw=range.getClientRects(),items=[],anc=range.commonAncestorContainer,i;
    for(i=0;i<raw.length;i++){
      var rc=raw[i];
      if(rc.width>0&&rc.height>0&&visibleInAncestors(rc,anc)){
        items.push({left:rc.left,top:rc.top,right:rc.right,bottom:rc.bottom,width:rc.width,height:rc.height});
      }
    }
    if(!items.length)return items;
    var lines=[];
    for(i=0;i<items.length;i++){
      var it=items[i],placed=false;
      for(var li=0;li<lines.length;li++){
        var ln=lines[li];
        var ov=Math.min(ln.bottom,it.bottom)-Math.max(ln.top,it.top);
        if(ov>Math.min(ln.bottom-ln.top,it.height)*0.45){
          ln.items.push(it);
          if(it.top<ln.top)ln.top=it.top;
          if(it.bottom>ln.bottom)ln.bottom=it.bottom;
          placed=true;break;
        }
      }
      if(!placed)lines.push({top:it.top,bottom:it.bottom,items:[it]});
    }
    var out=[];
    for(i=0;i<lines.length;i++){
      var arr=lines[i].items;
      arr.sort(function(a,b){return a.left-b.left;});
      var cur={left:arr[0].left,top:arr[0].top,right:arr[0].right,bottom:arr[0].bottom};
      for(var j=1;j<arr.length;j++){
        var nx=arr[j];
        if(nx.left<=cur.right+12){
          if(nx.left<cur.left)cur.left=nx.left;
          if(nx.top<cur.top)cur.top=nx.top;
          if(nx.right>cur.right)cur.right=nx.right;
          if(nx.bottom>cur.bottom)cur.bottom=nx.bottom;
        }else{
          cur.width=cur.right-cur.left;cur.height=cur.bottom-cur.top;out.push(cur);
          cur={left:nx.left,top:nx.top,right:nx.right,bottom:nx.bottom};
        }
      }
      cur.width=cur.right-cur.left;cur.height=cur.bottom-cur.top;out.push(cur);
    }
    return out;
  }
  function findNormalizedRange(container,needle,textOffset,mustIntersect){
    var normalized=normalizedText(container),from=0,bestRange=null,bestDist=Infinity,idx;
    while(from<=normalized.text.length-needle.length){
      idx=normalized.text.indexOf(needle,from);
      if(idx<0)break;
      var first=normalized.map[idx],last=normalized.map[idx+needle.length-1];
      if(first&&last){
        var range=document.createRange();
        range.setStart(first.node,first.offset);range.setEnd(last.node,last.offset+1);
        var hitsScope=!mustIntersect||(range.intersectsNode?range.intersectsNode(mustIntersect):true);
        if(hitsScope&&rangeRects(range).length>0){
          if(typeof textOffset==='number'&&isFinite(textOffset)&&textOffset>=0){
            var dist=Math.abs(idx-textOffset);
            if(dist<bestDist){bestDist=dist;bestRange=range;}
          }else{
            return range;
          }
        }
      }
      from=idx+1;
    }
    return bestRange;
  }
  function locateQuote(quote,meta){
    var needle=collapseWhitespace(quote);
    if(!needle||!document.body)return null;
    var scopedEl=null;
    if(meta&&typeof meta.selector==='string'&&meta.selector&&meta.selector!=='body'&&meta.selector!=='html'){
      try{
        var matched=document.querySelector(meta.selector);
        if(matched&&matched!==document.documentElement){
          if(!isElementBoxVisible(matched))return null;
          scopedEl=matched;
        }
      }catch(_){}
    }
    var offset=meta&&typeof meta.textOffset==='number'&&isFinite(meta.textOffset)?meta.textOffset:undefined;
    if(scopedEl){
      var inScoped=findNormalizedRange(scopedEl,needle,offset,null);
      if(inScoped)return inScoped;
      return findNormalizedRange(document.body,needle,offset,scopedEl);
    }
    return findNormalizedRange(document.body,needle,offset,null);
  }
  function computeTextOffset(container,range){
    if(!container||!range||!range.comparePoint)return -1;
    try{
      var norm=normalizedText(container);
      for(var i=0;i<norm.map.length;i++){
        if(norm.text.charAt(i)===' ')continue;
        var pt=norm.map[i];
        if(pt&&pt.node&&range.comparePoint(pt.node,pt.offset)===0)return i;
      }
    }catch(_){}
    return -1;
  }
  function isRegionMark(m){
    var meta=m&&m.meta;
    if(!meta||meta.mode==='whole'||meta.mode==='text'||meta.mode==='source')return false;
    if(meta.mode==='region')return true;
    if(meta.mode)return false;
    var hasQuote=collapseWhitespace(m.quote).length>0;
    if(hasQuote&&!meta.element)return false;
    return !!(meta.element||(typeof meta.w==='number'&&meta.w>0&&typeof meta.h==='number'&&meta.h>0));
  }
  function isActiveId(id){
    var list=state.activeIds||[];
    for(var i=0;i<list.length;i++){if(String(list[i])===String(id))return true;}
    return false;
  }
  function renderMarks(){
    var savedX=window.scrollX,savedY=window.scrollY;
    var r=root();
    if(!r)return;
    var s=docSize();
    r.innerHTML='';r.style.width=s.w+'px';r.style.height=s.h+'px';
    var regionItems=[];
    (state.marks||[]).forEach(function(m){
      var meta=m.meta;
      if(meta&&(meta.mode==='whole'||meta.mode==='source'))return;
      if(isRegionMark(m)){
        var bx,by,bw,bh;
        var sel=(meta&&typeof meta.selector==='string')?meta.selector.trim():'';
        var hint=(meta&&typeof meta.textHint==='string')?collapseWhitespace(meta.textHint):'';
        var el=null;
        if(sel&&sel!=='body'&&sel!=='html'){
          try{el=document.querySelector(sel);}catch(_){}
          if(!el||!isElementBoxVisible(el))return;
        }
        if(hint){
          var scopeEl=el||document.body;
          var visText=scopeEl?normalizedText(scopeEl).text:'';
          if(!visText||visText.indexOf(hint)<0)return;
        }
        if(meta&&meta.element&&el&&el!==document.body&&el!==document.documentElement){
          var er=el.getBoundingClientRect();
          if(er.width>0&&er.height>0){bx=er.left+scrollX;by=er.top+scrollY;bw=er.width;bh=er.height;}
          else return;
        }else if(meta&&typeof meta.w==='number'&&meta.w>0&&typeof meta.h==='number'&&meta.h>0&&typeof meta.x==='number'&&typeof meta.y==='number'){
          if(meta.w<=1&&meta.h<=1&&Math.abs(meta.x)<=1.5&&Math.abs(meta.y)<=1.5){
            bx=meta.x*s.w;by=meta.y*s.h;bw=Math.max(8,meta.w*s.w);bh=Math.max(8,meta.h*s.h);
          }else{
            var sx=(meta.docW&&meta.docW>0)?(s.w/meta.docW):1;
            var sy=(meta.docH&&meta.docH>0)?(s.h/meta.docH):sx;
            bx=meta.x*sx;by=meta.y*sy;bw=Math.max(8,meta.w*sx);bh=Math.max(8,meta.h*sy);
          }
        }
        if(bw!==undefined&&bh!==undefined&&bw>0&&bh>0){
          regionItems.push({m:m,bx:bx,by:by,bw:bw,bh:bh});
        }
      }else{
        var qr=locateQuote(m.quote,meta);
        if(qr){
          var rects=rangeRects(qr);
          var active=isActiveId(m.id);
          for(var qi=0;qi<rects.length;qi++){
            var qrc=rects[qi];
            var tm=document.createElement('div');
            tm.className=active?'sw-text-mark sw-active':'sw-text-mark';
            tm.setAttribute('data-note-id',String(m.id));
            tm.style.left=(qrc.left+scrollX)+'px';tm.style.top=(qrc.top+scrollY)+'px';tm.style.width=qrc.width+'px';tm.style.height=qrc.height+'px';
            r.appendChild(tm);
          }
        }
      }
    });
    regionItems.sort(function(a,b){
      if(Math.abs(a.by-b.by)>0.5)return a.by-b.by;
      if(Math.abs(a.bx-b.bx)>0.5)return a.bx-b.bx;
      return (Number(a.m.id)||0)-(Number(b.m.id)||0);
    });
    regionItems.forEach(function(item,idx){
      var active=isActiveId(item.m.id);
      var b=document.createElement('div');
      b.className=active?'sw-box sw-region-box sw-active':'sw-box sw-region-box';
      b.setAttribute('data-note-id',String(item.m.id));
      b.style.left=item.bx+'px';b.style.top=item.by+'px';b.style.width=item.bw+'px';b.style.height=item.bh+'px';
      r.appendChild(b);
      var pin=document.createElement('button');pin.className='sw-pin';pin.textContent=String(idx+1);
      pin.setAttribute('data-note-id',String(item.m.id));
      pin.style.left=Math.max(2,item.bx-9)+'px';pin.style.top=Math.max(2,item.by-11)+'px';
      pin.onclick=function(e){e.preventDefault();e.stopPropagation();state.activeIds=[item.m.id];renderMarks();bridge&&bridge.onOpenPin(item.m.id);};
      r.appendChild(pin);
    });
    if(state.draftDoc){
      var d=document.createElement('div');d.className='sw-draft';
      d.style.left=state.draftDoc.x+'px';d.style.top=state.draftDoc.y+'px';
      d.style.width=Math.max(6,state.draftDoc.w)+'px';d.style.height=Math.max(6,state.draftDoc.h)+'px';
      r.appendChild(d);
    }
    if(window.scrollX!==savedX||window.scrollY!==savedY)window.scrollTo(savedX,savedY);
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
  function scheduleRender(){
    if(rafPending)return;
    var raf=window.requestAnimationFrame||function(fn){return setTimeout(fn,16);};
    rafPending=raf(function(){
      rafPending=0;
      renderMarks();
      emitActiveRect();
    });
  }
  function ensureBodyObserver(){
    if(!window.MutationObserver||!document.body||observedBody===document.body)return;
    if(bodyObserver){try{bodyObserver.disconnect();}catch(_){}}
    observedBody=document.body;
    bodyObserver=new MutationObserver(function(records){
      for(var i=0;i<records.length;i++){
        var rec=records[i];
        if(isOverlayNode(rec.target))continue;
        if(rec.type==='childList'){
          var hasReal=false,j;
          for(j=0;j<rec.addedNodes.length;j++){if(!isOverlayNode(rec.addedNodes[j])){hasReal=true;break;}}
          if(!hasReal){for(j=0;j<rec.removedNodes.length;j++){if(!isOverlayNode(rec.removedNodes[j])){hasReal=true;break;}}}
          if(!hasReal&&(rec.addedNodes.length||rec.removedNodes.length))continue;
        }
        scheduleRender();
        return;
      }
    });
    bodyObserver.observe(document.body,{
      subtree:true,
      childList:true,
      characterData:true,
      attributes:true,
      attributeFilter:['class','style','hidden','open','aria-selected','aria-hidden','data-active','data-state','data-tab','data-step']
    });
  }
  function commonAncestor2(a,b){
    if(!a)return b;if(!b)return a;
    var cur=a;
    while(cur&&cur.nodeType===1){if(cur.contains(b))return cur;cur=cur.parentElement;}
    return document.body;
  }
  function regionContainer(left,top,w,h,fallback){
    var dx=Math.min(4,w/2),dy=Math.min(4,h/2);
    var a=document.elementFromPoint(left+dx,top+dy);
    var b=document.elementFromPoint(left+w/2,top+h/2);
    var c=document.elementFromPoint(left+Math.max(0,w-dx),top+Math.max(0,h-dy));
    var anc=commonAncestor2(commonAncestor2(a,b),c)||fallback||document.body;
    if(anc===document.documentElement||isOverlayNode(anc))anc=document.body;
    return anc;
  }
  function hitTextMarkIds(cx,cy){
    var r=document.getElementById('sw-ov');
    if(!r)return [];
    var nodes=r.querySelectorAll('.sw-text-mark'),exact=[],near=[],seen=Object.create(null),i;
    for(i=0;i<nodes.length;i++){
      var id=Number(nodes[i].getAttribute('data-note-id'));
      if(!id||!isFinite(id))continue;
      var rc=nodes[i].getBoundingClientRect();
      if(rc.width<=0||rc.height<=0)continue;
      if(cx>=rc.left-1&&cx<=rc.right+1&&cy>=rc.top-1&&cy<=rc.bottom+2){
        if(!seen['e'+id]){seen['e'+id]=true;exact.push(id);}
      }else if(cx>=rc.left-4&&cx<=rc.right+4&&cy>=rc.top-4&&cy<=rc.bottom+6){
        if(!seen['n'+id]){seen['n'+id]=true;near.push(id);}
      }
    }
    return exact.length?exact:near;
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
    if(Array.isArray(p.activeIds))state.activeIds=p.activeIds;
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
      var anchorEl=regionContainer(left,top,w,h,startEl);
      var st=tagFor(anchorEl);
      var hint=normalizedText(anchorEl).text.slice(0,36);
      var meta={mode:'region',x:Math.max(0,(left+scrollX)/s.w),y:Math.max(0,(top+scrollY)/s.h),w:Math.min(1,w/s.w),h:Math.min(1,h/s.h),selector:selFor(anchorEl)};
      if(st)meta.tag=st;
      if(hint)meta.textHint=hint;
      var rr=toRatios(left,top,left+w,top+h);
      bridge&&bridge.onSelectRegion(quoteFor(anchorEl),JSON.stringify(meta),rr[0],rr[1],rr[2],rr[3]);
    }else{
      var el=d.target&&d.target.nodeType===1?d.target:(document.elementFromPoint(e.clientX,e.clientY)||document.body);
      var r=el.getBoundingClientRect();
      state.draftDoc={x:r.left+scrollX,y:r.top+scrollY,w:r.width,h:r.height};
      renderMarks();
      var et=tagFor(el);
      var eh=normalizedText(el).text.slice(0,36);
      var metaEl={mode:'region',x:Math.max(0,(r.left+scrollX)/s.w),y:Math.max(0,(r.top+scrollY)/s.h),w:Math.min(1,r.width/s.w),h:Math.min(1,r.height/s.h),selector:selFor(el),element:true};
      if(et)metaEl.tag=et;
      if(eh)metaEl.textHint=eh;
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
  document.addEventListener('click',function(e){
    if(state.regionMode)return;
    if(e.target&&e.target.closest&&e.target.closest('.sw-pin'))return;
    if(!e.isTrusted&&e.clientX===0&&e.clientY===0&&!e.detail)return;
    var sel=window.getSelection();
    if(sel&&sel.rangeCount&&!sel.isCollapsed&&collapseWhitespace(sel.toString()).length>0)return;
    var ids=hitTextMarkIds(e.clientX,e.clientY);
    if(!ids.length)return;
    if(e.target&&e.target.closest&&e.target.closest('a[href]'))e.preventDefault();
    state.activeIds=ids;
    renderMarks();
    if(bridge){
      if(ids.length>1&&bridge.onOpenNotes)bridge.onOpenNotes(JSON.stringify(ids));
      else if(bridge.onOpenPin)bridge.onOpenPin(ids[0]);
    }
  },false);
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
    var off=computeTextOffset(a||document.body,range);
    if(bridge&&bridge.onSelectTextAt)bridge.onSelectTextAt(q,selFor(a),tagFor(a),off,rr[0],rr[1],rr[2],rr[3]);
    else if(bridge)bridge.onSelectText(q,selFor(a),tagFor(a),rr[0],rr[1],rr[2],rr[3]);
  });
  document.addEventListener('toggle',scheduleRender,true);
  document.addEventListener('transitionend',function(e){if(!isOverlayNode(e.target))scheduleRender();},true);
  window.addEventListener('scroll',emitActiveRect,{passive:true});
  window.addEventListener('resize',function(){renderMarks();emitActiveRect();});
  if(window.visualViewport){
    window.visualViewport.addEventListener('resize',emitActiveRect);
    window.visualViewport.addEventListener('scroll',emitActiveRect);
  }
  function reportTitle(){
    var t=String(document.title||'').replace(/\s+/g,' ').trim().slice(0,200);
    if(t!==state.lastTitle){state.lastTitle=t;bridge&&bridge.onTitle&&bridge.onTitle(t);}
  }
  function boot(){
    try{
      if(window.ResizeObserver&&document.body){
        new ResizeObserver(function(){renderMarks();emitActiveRect();}).observe(document.body);
      }
      ensureBodyObserver();
      if(window.MutationObserver&&document.head){
        new MutationObserver(reportTitle).observe(document.head,{subtree:true,childList:true,characterData:true});
      }
    }catch(_){}
    renderMarks();
    reportTitle();
    bridge&&bridge.onReady();
  }
  if(document.readyState==='loading'){
    document.addEventListener('DOMContentLoaded',boot,{once:true});
  }else{
    setTimeout(boot,0);
  }
  window.addEventListener('load',function(){ensureBodyObserver();renderMarks();emitActiveRect();reportTitle();});
})();
</script>"""
