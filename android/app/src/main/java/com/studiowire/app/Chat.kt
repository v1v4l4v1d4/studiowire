package com.studiowire.app

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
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
         archive: () -> Unit, refresh: () -> Unit, read: (Long) -> Unit, modifier: Modifier = Modifier) {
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
        } catch (e: Exception) { feed.error = e.notice() }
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
            } catch (e: Exception) { feed.error = e.notice() }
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
                            Bubble(m, api, markdown, !room.archived && m.from in room.members,
                                inspect = { batch = m.batch }, highlight = {
                                    focus.clearFocus()
                                    keyboard?.hide()
                                    focusedNotes = it
                                    reading = m.id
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
                Header(room, mine, { mine = it }, { focus.clearFocus(); menu() }, edit, archive)
                if (!atBottom) Row(Modifier.align(Alignment.BottomEnd).padding(12.dp)
                    .panel(Sun, 14).clickable { scope.launch { scroll.scrollToItem(0) } }.padding(14.dp, 11.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    WireIcon(R.drawable.ic_arrow_down, size = 16)
                    Text(stringResource(R.string.latest), Modifier.padding(start = 6.dp), fontWeight = FontWeight.Bold, fontSize = 13.sp)
                }
            }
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
        MessageReader(message, api, room, draft, focusedNotes, { batch = message.batch }, { notes ->
            feed.merge(listOf(message.copy(comments = notes)))
            refresh()
        }) { reading = null }
    }
    batch?.let { NoteList(stringResource(R.string.sent_comments), it) { batch = null } }
}

@Composable
private fun Header(room: Room, mine: Boolean, filter: (Boolean) -> Unit, menu: () -> Unit, edit: () -> Unit, archive: () -> Unit) {
    var dropdown by remember { mutableStateOf("") }
    Row(Modifier.fillMaxWidth().background(Brush.verticalGradient(0f to Color.White, .68f to Color.White.copy(alpha = .94f),
        1f to Color.Transparent)).padding(bottom = 7.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(menu) { WireIcon(R.drawable.ic_menu, stringResource(R.string.studio_list), tint = Ink) }
        // Messages scroll behind the translucent title. Keep taps from reaching them.
        Row(Modifier.weight(1f).heightIn(min = 48.dp).pointerInput(Unit) { detectTapGestures() }
            .padding(vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Text(room.name, Modifier.weight(1f, fill = false), fontSize = 17.sp, fontWeight = FontWeight.Bold,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text("  (${room.members.size + 1})", color = Muted, fontSize = 13.sp, maxLines = 1)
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
private fun Bubble(m: Message, api: Hub.Api, markdown: Markwon, canMention: Boolean,
                   inspect: () -> Unit, highlight: (List<Long>) -> Unit,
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
                                .padding(bottom = 5.dp).aspectRatio(1.25f), onDoubleTap = open) { api.image(photo.id) }
                        }
                    }
                }
                if (m.body.isNotBlank()) RichText(markdown, m.body, long && !expand, onDoubleTap = open,
                    notes = m.comments, onHighlight = highlight)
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
                if (m.comments.isNotEmpty()) Text(pluralStringResource(R.plurals.comment_count, m.comments.size, m.comments.size),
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
                          inspect: () -> Unit, update: (List<Note>) -> Unit, close: () -> Unit) {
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
                        Thumbnail(photo.id, photo.name, Modifier.fillMaxWidth(), fit = true) { api.image(photo.id) }
                    }
                    if (m.body.isNotBlank()) RichText(rememberMarkdown(readerFontSize), m.body, collapsed = false,
                        modifier = Modifier.fillMaxWidth().onGloballyPositioned { textOrigin = it.positionInRoot().round() },
                        fontSize = readerFontSize, raw = raw, notes = m.comments, onHighlight = { selected = it },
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
            if (m.body.isNotBlank() && (editable || m.comments.isNotEmpty())) Row(
                Modifier.fillMaxWidth().background(Paper).padding(horizontal = 10.dp, vertical = 6.dp).heightIn(min = 48.dp),
                verticalAlignment = Alignment.CenterVertically) {
                if (editable) Text(stringResource(if (selecting) R.string.selection_hint else R.string.reader_hint),
                    Modifier.weight(1f).padding(6.dp), color = Muted, fontSize = 12.sp)
                if (!selecting && m.comments.isNotEmpty()) NoteChip(m.comments.size) { selected = emptyList() }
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
            NoteList(stringResource(R.string.message_comments), m.comments.filter { ids.isEmpty() || it.id in ids },
                draft = draft, remove = if (!editable) null else { note ->
                    api.deleteComment(room.id, note.id)
                    update(m.comments.filterNot { it.id == note.id })
                    draft.detach(note)
                }) { selected = null }
        }
    }
}
