package com.studiowire.app

import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.round
import androidx.compose.ui.unit.sp
import io.noties.markwon.Markwon
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.launch

private val timeFormat = DateTimeFormatter.ofPattern("HH:mm")

private val readerTime = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")
private const val readerFontSize = 17
private fun localTime(time: Long) = Instant.ofEpochMilli(time).atZone(ZoneId.systemDefault())
@Composable
private fun status(code: String) = when (code) {
    "posted" -> stringResource(R.string.posted)
    "sending" -> stringResource(R.string.sending)
    "queued" -> stringResource(R.string.queued)
    "accepted" -> stringResource(R.string.accepted)
    "failed" -> stringResource(R.string.failed)
    "unknown" -> stringResource(R.string.unconfirmed)
    "not_sent" -> stringResource(R.string.unsent)
    else -> code
}

private class Timeline {
    var messages by mutableStateOf(listOf<Message>())
    var more by mutableStateOf(false)
    var loaded by mutableStateOf(false)
    var error by mutableStateOf("")
    var paging by mutableStateOf(false)
    var retry by mutableIntStateOf(0)

    fun merge(page: List<Message>) {
        messages = (page + messages).distinctBy { it.id }.sortedByDescending { it.id }
    }
}

@Composable
fun Chat(room: Room, api: Hub.Api, id: String, notice: String, menu: () -> Unit, edit: () -> Unit,
         waitingElsewhere: Boolean, archive: () -> Unit, refresh: () -> Unit, read: (Long) -> Unit, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    var mine by rememberSaveable { mutableStateOf(false) }
    val locale = androidx.compose.ui.platform.LocalConfiguration.current.locales[0]
    val dateFormat = remember(locale) {
        DateTimeFormatter.ofLocalizedDate(java.time.format.FormatStyle.LONG).withLocale(locale)
    }
    val partialDelivery = stringResource(R.string.partial_delivery)
    val feed = remember(mine) { Timeline() }
    val scroll = key(mine) { rememberLazyListState() }
    val scope = rememberCoroutineScope()
    val draft = rememberDraft(room, id)
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val markdown = rememberMarkdown()
    var reading by remember { mutableStateOf<Long?>(null) }
    var focusedNotes by remember { mutableStateOf<List<Long>?>(null) }
    var batch by remember { mutableStateOf<List<Note>?>(null) }
    var artifactReq by remember { mutableStateOf<ArtifactRequest?>(null) }
    val atBottom by remember(scroll) { derivedStateOf { scroll.firstVisibleItemIndex == 0 && scroll.firstVisibleItemScrollOffset < 36 } }
    val latest by rememberUpdatedState(atBottom)
    LaunchedEffect(feed, room.revision, feed.retry) {
        try {
            val page = api.history(room.id, mine)
            val follow = !feed.loaded || latest
            if (!feed.loaded) feed.more = page.size == 50
            feed.merge(page)
            feed.loaded = true
            feed.error = ""
            if (follow && feed.messages.isNotEmpty()) scroll.requestScrollToItem(0)
        } catch (e: Exception) { feed.error = e.notice(context) }
    }
    LaunchedEffect(atBottom, feed.messages.firstOrNull()?.id, mine) {
        if (atBottom && !mine) feed.messages.firstOrNull { it.from != "user" }?.let { read(it.id) }
    }
    fun older() {
        val first = feed.messages.lastOrNull() ?: return
        if (feed.paging) return
        feed.paging = true
        scope.launch {
            try {
                val page = api.history(room.id, mine, first.id)
                feed.merge(page)
                feed.more = page.size == 50
                feed.error = ""
            } catch (e: Exception) { feed.error = e.notice(context) }
            finally { feed.paging = false }
        }
    }
    Column(modifier.screen(Color.White)) {
        if (!draft.expanded) {
            if (notice.isNotEmpty() || feed.error.isNotEmpty()) Text(stringResource(R.string.retry_notice, notice.ifBlank { feed.error }),
                Modifier.fillMaxWidth().background(Paper).clickable { feed.retry++; refresh() }.padding(8.dp),
                maxLines = 2, color = Red, fontSize = 13.sp)
            Box(Modifier.weight(1f).fillMaxWidth()) {
                val rows = feed.messages
                if (rows.isEmpty()) Box(Modifier.align(Alignment.Center)) {
                    when {
                        !feed.loaded && feed.error.isEmpty() -> CircularProgressIndicator(Modifier.size(28.dp))
                        feed.loaded -> Text(if (mine) stringResource(R.string.no_personal) else stringResource(R.string.no_messages), color = Muted)
                    }
                }
                if (rows.isNotEmpty()) LazyColumn(Modifier.fillMaxSize(), state = scroll, reverseLayout = true,
                    contentPadding = PaddingValues(start = 10.dp, end = 10.dp, top = 56.dp, bottom = 6.dp)) {
                    itemsIndexed(rows, key = { _, m -> m.id }) { index, m ->
                        Column {
                            val prev = rows.getOrNull(index + 1)
                            if (prev == null || localTime(prev.time).toLocalDate() != localTime(m.time).toLocalDate()) {
                                Box(Modifier.fillMaxWidth().padding(10.dp), contentAlignment = Alignment.Center) {
                                    Text(localTime(m.time).format(dateFormat), color = Muted, fontSize = 12.sp)
                                }
                            }
                            Bubble(m, room.id, api, markdown, !room.archived && m.from in room.members,
                                inspect = { batch = m.batch }, highlight = {
                                    focus.clearFocus()
                                    keyboard?.hide()
                                    focusedNotes = it
                                    reading = m.id
                                }, openArtifact = { req ->
                                    focus.clearFocus()
                                    keyboard?.hide()
                                    artifactReq = req
                                }, open = {
                                focus.clearFocus()
                                keyboard?.hide()
                                focusedNotes = null
                                reading = m.id
                            }) {
                                draft.insert(m.from)
                                keyboard?.show()
                            }
                        }
                    }
                    if (feed.more) item("older") {
                        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                            TextButton(::older, enabled = !feed.paging) { Text(if (feed.paging) stringResource(R.string.loading_more) else stringResource(R.string.load_older)) }
                        }
                    }
                }
                Header(room, waitingElsewhere, mine, { mine = it }, { focus.clearFocus(); menu() }, edit, archive) { agent ->
                    draft.insert(agent)
                    keyboard?.show()
                }
                if (!atBottom) Row(Modifier.align(Alignment.BottomEnd).padding(12.dp)
                    .panel(Sun, 14).clickable { scope.launch { scroll.scrollToItem(0) } }.padding(14.dp, 11.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    WireIcon(R.drawable.ic_arrow_down, size = 16)
                    Text(stringResource(R.string.latest), Modifier.padding(start = 6.dp), fontWeight = FontWeight.Bold, fontSize = 13.sp)
                }
            }
        }
        if (!room.archived) key(id, room.id) {
            Questions(room, api, draft.expanded, refresh)
        }
        if (room.archived) Text(stringResource(R.string.read_only), Modifier.fillMaxWidth().background(Paper).padding(16.dp), color = Muted)
        else Composer(room, draft, if (draft.expanded) Modifier.weight(1f) else Modifier) { key, to, body, images ->
            val msg = api.send(room.id, key, to, body, images, draft.comments)
            feed.merge(listOf(msg))
            refresh()
            scroll.requestScrollToItem(0)
            if (msg.receipt.status == "failed" && draft.comments.isNotEmpty()) {
                draft.resetKey()
                throw HubError(partialDelivery)
            }
        }
    }
    feed.messages.firstOrNull { it.id == reading }?.let { message ->
        MessageReader(message, api, room, draft, focusedNotes, { batch = message.batch }, { req ->
            reading = null
            artifactReq = req
        }, { notes ->
            feed.merge(listOf(message.copy(comments = notes)))
            refresh()
        }) { reading = null }
    }
    artifactReq?.let { req ->
        ArtifactViewer(
            request = req,
            api = api,
            room = room,
            draft = draft,
            onNavigate = { next -> artifactReq = next },
            onChanged = { feed.retry++; refresh() },
            close = { artifactReq = null }
        )
    }
    batch?.let { NoteList(stringResource(R.string.sent_comments), it) { batch = null } }
}

@Composable
private fun AgentStatusOrb(agent: String, state: String, detail: String, onPick: () -> Unit) {
    val context = LocalContext.current
    val stateText = when (state) {
        "waiting" -> stringResource(R.string.question_wait)
        "working" -> stringResource(R.string.status_working)
        "error" -> stringResource(R.string.status_error)
        else -> stringResource(R.string.status_idle)
    }
    val description = buildString {
        append(agentName(agent))
        append(" · ")
        append(stateText)
        if (detail.isNotBlank()) {
            append("：")
            append(detail.trim())
        }
    }
    val transition = rememberInfiniteTransition(label = "orb-$agent")
    val angle by transition.animateFloat(
        initialValue = -90f,
        targetValue = 270f,
        animationSpec = infiniteRepeatable(tween(1100, easing = LinearEasing), RepeatMode.Restart),
        label = "spin-$agent"
    )
    Box(
        Modifier.size(28.dp).clip(CircleShape)
            .combinedClickable(
                onClickLabel = description,
                onClick = onPick,
                onLongClick = { Toast.makeText(context, description, Toast.LENGTH_SHORT).show() }
            ),
        contentAlignment = Alignment.Center
    ) {
        Avatar(agent, 18, Modifier.clip(CircleShape))
        Canvas(Modifier.fillMaxSize().padding(1.8.dp)) {
            when (state) {
                "waiting" -> drawCircle(Color(0xFFE59400), style = Stroke(width = 2.3.dp.toPx()))
                "working" -> {
                    drawCircle(Color(0xFFF3DFB6), style = Stroke(width = 2.2.dp.toPx()))
                    drawArc(
                        color = Color(0xFFE59400),
                        startAngle = angle,
                        sweepAngle = 210f,
                        useCenter = false,
                        style = Stroke(width = 2.3.dp.toPx(), cap = StrokeCap.Round)
                    )
                }
                "error" -> {
                    drawCircle(
                        color = Color(0xFFD9482B),
                        style = Stroke(
                            width = 2.2.dp.toPx(),
                            pathEffect = PathEffect.dashPathEffect(floatArrayOf(11f, 8f))
                        )
                    )
                }
                else -> {
                    drawCircle(Color(0xFF00A67E), style = Stroke(width = 2.1.dp.toPx()))
                }
            }
        }
    }
}

@Composable
private fun Header(room: Room, waitingElsewhere: Boolean, mine: Boolean, filter: (Boolean) -> Unit, menu: () -> Unit, edit: () -> Unit,
                   archive: () -> Unit, onMention: (String) -> Unit) {
    var dropdown by remember { mutableStateOf("") }
    Row(Modifier.fillMaxWidth().background(Brush.verticalGradient(0f to Color.White, .68f to Color.White.copy(alpha = .94f),
        1f to Color.Transparent)).padding(bottom = 7.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(menu) {
            Box {
                WireIcon(R.drawable.ic_menu, stringResource(R.string.studio_list), tint = Ink)
                if (waitingElsewhere) Box(Modifier.align(Alignment.TopEnd).offset(3.dp, (-3).dp)
                    .size(9.dp).background(Color(0xFFFFBD30), CircleShape).border(1.dp, Ink, CircleShape))
            }
        }
        // Messages scroll behind the translucent title. Keep taps from reaching them.
        Row(Modifier.weight(1f).heightIn(min = 48.dp).pointerInput(Unit) { detectTapGestures() }
            .padding(vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Text(room.name, Modifier.weight(1f, fill = false), fontSize = 17.sp, fontWeight = FontWeight.Bold,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text("  (${room.members.size + 1})", color = Muted, fontSize = 13.sp, maxLines = 1)
        }
        if (!room.archived && room.members.isNotEmpty()) {
            Row(
                Modifier.padding(end = 2.dp),
                horizontalArrangement = Arrangement.spacedBy(2.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                for ((agent, sess) in room.members) {
                    val waiting = agent == "codex" && room.prompts.any { it.blocking }
                    Box {
                        AgentStatusOrb(agent, if (waiting) "waiting" else sess.state, sess.stateDetail) { onMention(agent) }
                        if (waiting) Box(Modifier.align(Alignment.BottomEnd).size(12.dp)
                            .background(Sun, CircleShape).border(1.dp, Ink, CircleShape), contentAlignment = Alignment.Center) {
                            Text("?", fontWeight = FontWeight.Bold, fontSize = 9.sp, lineHeight = 10.sp)
                        }
                    }
                }
            }
        }
        Box {
            if (mine) {
                Box(Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp).clip(round).clickable { dropdown = "filter" },
                    contentAlignment = Alignment.Center) {
                    Row(Modifier.panel(Color(0xFFEEE8FF), 10, false).padding(9.dp, 7.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        WireIcon(R.drawable.ic_list_filter, stringResource(R.string.filter_active), tint = Ink)
                        if (LocalDensity.current.fontScale <= 1.5f) {
                            Text(stringResource(R.string.mine), Modifier.padding(start = 5.dp), maxLines = 1, fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            } else IconButton({ dropdown = "filter" }) {
                WireIcon(R.drawable.ic_list_filter, stringResource(R.string.filter), tint = Ink)
            }
            DropdownMenu(dropdown == "filter", { dropdown = "" }, containerColor = Color.White) {
                for (value in listOf(false, true)) DropdownMenuItem(
                    text = { Text(if (value) stringResource(R.string.involved) else stringResource(R.string.all_messages)) },
                    trailingIcon = { if (mine == value) WireIcon(R.drawable.ic_check, stringResource(R.string.is_selected), 15) },
                    onClick = { filter(value); dropdown = "" })
            }
        }
        Box {
            IconButton({ dropdown = "more" }) {
                WireIcon(R.drawable.ic_ellipsis, stringResource(R.string.more_actions), tint = Ink)
            }
            DropdownMenu(dropdown == "more", { dropdown = "" }, containerColor = Color.White) {
                DropdownMenuItem(text = { Text(if (room.archived) stringResource(R.string.studio_info) else stringResource(R.string.manage)) },
                    onClick = { dropdown = ""; edit() })
                DropdownMenuItem(text = { Text(if (room.archived) stringResource(R.string.delete_forever) else stringResource(R.string.archive_studio), color = Red) },
                    onClick = { dropdown = ""; archive() })
            }
        }
    }
}

@Composable
private fun Bubble(m: Message, roomId: String, api: Hub.Api, markdown: Markwon, canMention: Boolean,
                   inspect: () -> Unit, highlight: (List<Long>) -> Unit,
                   openArtifact: (ArtifactRequest) -> Unit,
                   open: () -> Unit, choose: () -> Unit) {
    val context = LocalContext.current
    val readerLabel = stringResource(R.string.open_reader)
    val user = m.from == "user"
    val bg = when (m.from) {
        "user" -> Color(0xFFFFF3C5)
        "codex" -> Color(0xFFF4F1FF)
        "antigravity" -> Color(0xFFECFCF6)
        else -> Color(0xFFEAF5FF)
    }
    var details by remember { mutableStateOf(false) }
    var expand by rememberSaveable { mutableStateOf(false) }
    val long = m.body.length > 700 || m.body.count { it == '\n' } >= 12
    val messageNotes = remember(m.comments) { m.comments.filter { it.targetPath.isBlank() } }
    val inlineImages = remember(m.body) { extractLocalMarkdownImages(m.body) }
    Row(Modifier.fillMaxWidth().padding(top = 7.dp, start = if (user) 38.dp else 0.dp),
        horizontalArrangement = if (user) Arrangement.End else Arrangement.Start) {
        if (!user) {
            Avatar(m.from, 32, Modifier.clip(round).clickable(enabled = canMention, onClick = choose))
            Spacer(Modifier.width(7.dp))
        }
        Column(Modifier.weight(1f), horizontalAlignment = if (user) Alignment.End else Alignment.Start) {
            Row(Modifier.padding(bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(label(m.from), fontSize = 13.sp, fontWeight = FontWeight.Bold)
                Spacer(Modifier.width(5.dp))
                WireIcon(R.drawable.ic_arrow_right, size = 13, tint = Muted)
                Text("  ${label(m.to)}   ${localTime(m.time).format(timeFormat)}", fontSize = 12.sp, color = Muted)
            }
            Column(Modifier.clip(round).background(bg).border(1.dp, Ink, round)
                .semantics { onClick(readerLabel) { open(); true } }
                .pointerInput(open) { detectTapGestures(onDoubleTap = { open() }) }
                .padding(12.dp, 10.dp)) {
                if (m.photos.isNotEmpty()) {
                    val columns = if (m.photos.size > 4) 3 else 2
                    for (row in m.photos.chunked(columns)) Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                        val width = when {
                            columns == 3 -> 75.dp
                            row.size == 1 -> 185.dp
                            else -> 116.dp
                        }
                        for (photo in row) key(photo.id) {
                            Thumbnail(photo.id, photo.name, Modifier.width(width)
                                .padding(bottom = 5.dp).aspectRatio(1.25f), onDoubleTap = open,
                                onOpen = if (m.id > 0L) ({
                                    openArtifact(ArtifactRequest(photo.path.ifBlank { "media/${photo.id}" }, m.from, m.id, mediaId = photo.id, nameHint = photo.name))
                                }) else null) { full -> api.image(photo.id, full) }
                        }
                    }
                }
                if (inlineImages.isNotEmpty()) {
                    for (img in inlineImages) key(img.path) {
                        Thumbnail("inline:${m.id}:${img.path}", img.alt, Modifier.width(185.dp)
                            .padding(bottom = 5.dp).aspectRatio(1.35f), onDoubleTap = open,
                            onOpen = { openArtifact(ArtifactRequest(img.path, m.from, m.id, nameHint = img.alt)) }) { full ->
                            api.artifactRaw(roomId, img.path, m.from, thumb = !full)
                        }
                    }
                }
                if (m.body.isNotBlank()) RichText(markdown, m.body, long && !expand, onDoubleTap = open,
                    notes = messageNotes, onHighlight = highlight,
                    onOpenLink = { link -> openArtifact(ArtifactRequest(link.path, m.from, m.id, link.line, link.endLine)) })
                if (m.batch.isNotEmpty()) NoteChip(m.batch.size, open = inspect)
                if (long) Row(Modifier.clickable { expand = !expand }.padding(top = 9.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Text(if (expand) stringResource(R.string.collapse) else stringResource(R.string.expand_full), color = MentionBlue, fontSize = 13.sp)
                    WireIcon(if (expand) R.drawable.ic_chevron_up else R.drawable.ic_chevron_down,
                        size = 15, tint = MentionBlue)
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                val code = m.receipt.status
                val bad = code in listOf("failed", "unknown", "not_sent")
                if (user || code != "posted") Row(Modifier.clip(round).clickable { details = true }
                    .padding(vertical = 7.dp, horizontal = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                    val icon = when {
                        bad -> R.drawable.ic_triangle_alert
                        code == "sending" -> R.drawable.ic_clock3
                        else -> R.drawable.ic_check_check
                    }
                    val color = if (bad) Red else if (user) Green else Muted
                    WireIcon(icon, size = 15, tint = color)
                    Text(status(code), Modifier.padding(start = 4.dp), color = color, fontSize = 12.sp)
                }
                if (m.body.isNotBlank()) Text(stringResource(R.string.copy), Modifier.clip(round).clickable { context.copy(m.body) }
                    .padding(horizontal = 9.dp, vertical = 7.dp), fontSize = 12.sp, color = Muted)
                if (messageNotes.isNotEmpty()) Text(pluralStringResource(R.plurals.comment_count, messageNotes.size, messageNotes.size),
                    Modifier.clip(round).clickable { highlight(emptyList()) }.padding(6.dp), fontSize = 12.sp, color = Muted)
            }
        }
    }
    if (details) AlertDialog({ details = false }, title = { Text(stringResource(R.string.delivery)) },
        text = { Column(Modifier.verticalScroll(rememberScrollState())) {
            for (d in m.deliveries.ifEmpty { listOf(m.receipt) }) {
                Text(label(d.to) + "    " + status(d.status), Modifier.padding(vertical = 6.dp), fontWeight = FontWeight.Bold)
                if (d.detail.isNotBlank()) Text(d.detail)
            }
        } }, confirmButton = { TextButton({ details = false }) { Text(stringResource(R.string.dismiss)) } })
}

@Composable
private fun MessageReader(m: Message, api: Hub.Api, room: Room, draft: Draft, initial: List<Long>?,
                          inspect: () -> Unit, openArtifact: (ArtifactRequest) -> Unit,
                          update: (List<Note>) -> Unit, close: () -> Unit) {
    val context = LocalContext.current
    val switchHint = stringResource(R.string.switch_source)
    var writing by remember { mutableStateOf<Passage?>(null) }
    var selected by remember { mutableStateOf(initial) }
    var raw by remember { mutableStateOf(false) }
    val editable = !room.archived && !draft.sending
    val selection = remember(m.id) { ReaderSelection() }
    val selecting = editable && selection.active
    val scroll = rememberScrollState()
    var viewportOrigin by remember { mutableStateOf(IntOffset.Zero) }
    var textOrigin by remember { mutableStateOf(IntOffset.Zero) }
    val messageNotes = remember(m.comments) { m.comments.filter { it.targetPath.isBlank() } }
    val inlineImages = remember(m.body) { extractLocalMarkdownImages(m.body) }
    FullscreenDialog(close, enabled = !selecting) {
        BackHandler(enabled = selecting, onBack = selection::clear)
        Column(Modifier.screen(Color.White)) {
            Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Avatar(m.from, 32)
                Column(Modifier.weight(1f).padding(horizontal = 9.dp)) {
                    Text("${label(m.from)} → ${label(m.to)}", fontWeight = FontWeight.Bold, fontSize = 14.sp,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(localTime(m.time).format(readerTime), color = Muted, fontSize = 12.sp)
                }
                if (selecting) {
                    TextButton(selection::clear) { Text(stringResource(R.string.clear_selection)) }
                } else if (m.body.isNotBlank()) {
                    TextButton({ raw = !raw }) { Text(if (raw) stringResource(R.string.preview) else stringResource(R.string.source)) }
                    TextButton({ context.copy(m.body) }) { Text(stringResource(R.string.copy)) }
                }
                IconButton(close) { WireIcon(R.drawable.ic_x, stringResource(R.string.close_reader)) }
            }
            HorizontalDivider(color = Ink.copy(alpha = .12f))
            Box(Modifier.fillMaxWidth().weight(1f).onGloballyPositioned {
                viewportOrigin = it.positionInRoot().round()
            }) {
                Column(Modifier.fillMaxSize().verticalScroll(scroll)
                    .padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    for (photo in m.photos) key(photo.id) {
                        Thumbnail(photo.id, photo.name, Modifier.fillMaxWidth(), fit = true,
                            onOpen = if (m.id > 0L) ({
                                openArtifact(ArtifactRequest(photo.path.ifBlank { "media/${photo.id}" }, m.from, m.id, mediaId = photo.id, nameHint = photo.name))
                            }) else null) { full -> api.image(photo.id, full) }
                    }
                    for (img in inlineImages) key(img.path) {
                        Thumbnail("reader-inline:${m.id}:${img.path}", img.alt, Modifier.fillMaxWidth(), fit = true,
                            onOpen = { openArtifact(ArtifactRequest(img.path, m.from, m.id, nameHint = img.alt)) }) { full ->
                            api.artifactRaw(room.id, img.path, m.from, thumb = !full)
                        }
                    }
                    if (m.body.isNotBlank()) RichText(rememberMarkdown(readerFontSize), m.body, collapsed = false,
                        modifier = Modifier.fillMaxWidth().onGloballyPositioned { textOrigin = it.positionInRoot().round() },
                        fontSize = readerFontSize, raw = raw, notes = messageNotes, onHighlight = { selected = it },
                        onOpenLink = { link -> openArtifact(ArtifactRequest(link.path, m.from, m.id, link.line, link.endLine)) },
                        writing = writing, selection = selection.takeIf { editable })
                    if (m.batch.isNotEmpty()) NoteChip(m.batch.size, open = inspect)
                }
                if (selecting && !selection.hidden && !scroll.isScrollInProgress && writing == null && selected == null) {
                    selection.bounds?.let { bounds ->
                        ReaderToolbar(selection, bounds.translate(textOrigin - viewportOrigin)) {
                            val passage = selection.takePassage()
                            if (passage == null) android.widget.Toast.makeText(context, switchHint, android.widget.Toast.LENGTH_SHORT).show()
                            else writing = passage
                        }
                    }
                }
            }
            if (messageNotes.isNotEmpty()) Box(Modifier.align(Alignment.End).padding(end = 8.dp)) {
                NoteChip(messageNotes.size) {
                    selection.clear()
                    selected = emptyList()
                }
            }
        }
        writing?.let { passage ->
            NoteWriter(passage, { writing = null }) { text ->
                val note = api.comment(room.id, m.id, passage, text)
                update(m.comments.filterNot { it.id == note.id } + note)
                draft.attach(note)
            }
        }
        selected?.let { ids ->
            NoteList(stringResource(R.string.message_comments), messageNotes.filter { ids.isEmpty() || it.id in ids },
                draft = draft, remove = if (!editable) null else { note ->
                    api.deleteComment(room.id, note.id)
                    update(m.comments.filterNot { it.id == note.id })
                    draft.detach(note)
                }) { selected = null }
        }
    }
}
