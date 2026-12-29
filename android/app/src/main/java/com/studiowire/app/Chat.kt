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
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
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
import kotlinx.coroutines.Job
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

private fun isDeliveredStatus(s: String) = s == "queued" || s == "accepted" || s == "posted"

private fun effectiveDeliveries(m: Message): List<Delivery> {
    if (m.deliveries.isNotEmpty()) return m.deliveries
    if (m.to in agents) return listOf(Delivery(m.to, m.receipt.status, m.receipt.detail))
    return emptyList()
}

@Composable
private fun DeliveryStatusBadge(deliveries: List<Delivery>, onClick: () -> Unit) {
    val sentList = deliveries.filter { isDeliveredStatus(it.status) }
    val unsentList = deliveries.filterNot { isDeliveredStatus(it.status) }
    val sendingCount = deliveries.count { it.status == "sending" }
    val allDone = unsentList.isEmpty() && sentList.isNotEmpty()
    val allFailed = sentList.isEmpty() && sendingCount == 0
    val total = deliveries.size.coerceAtLeast(1)
    val ratio = if (sentList.isNotEmpty()) sentList.size.toFloat() / total else 0.22f
    val description = stringResource(R.string.delivery)
    Box(
        Modifier.size(24.dp).clip(CircleShape)
            .clickable(onClickLabel = description, onClick = onClick)
            .semantics { contentDescription = description },
        contentAlignment = Alignment.Center,
    ) {
        Canvas(Modifier.size(18.dp)) {
            val unit = size.minDimension / 20f
            val green = Color(0xFF00A67E)
            val red = Color(0xFFD9482B)
            val center = Offset(10f * unit, 10f * unit)
            when {
                allDone -> {
                    drawCircle(green, radius = 8f * unit, center = center, style = Stroke(width = 1.75.dp.toPx()))
                    val check = Path().apply {
                        moveTo(6.3f * unit, 10.2f * unit)
                        lineTo(8.7f * unit, 12.6f * unit)
                        lineTo(13.7f * unit, 7.5f * unit)
                    }
                    drawPath(check, green, style = Stroke(width = 1.85.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
                }
                allFailed -> {
                    drawCircle(red, radius = 8f * unit, center = center, style = Stroke(width = 1.75.dp.toPx()))
                    drawLine(red, Offset(10f * unit, 6.2f * unit), Offset(10f * unit, 10.8f * unit),
                        strokeWidth = 1.9.dp.toPx(), cap = StrokeCap.Round)
                    drawCircle(red, radius = 0.95f * unit, center = Offset(10f * unit, 13.8f * unit))
                }
                else -> {
                    drawCircle(green, radius = 8f * unit, center = center, style = Stroke(width = 1.75.dp.toPx()))
                    val radius = 5.4f * unit
                    drawArc(
                        color = green,
                        startAngle = -90f,
                        sweepAngle = ratio.coerceIn(0.08f, 0.95f) * 360f,
                        useCenter = true,
                        topLeft = Offset(center.x - radius, center.y - radius),
                        size = Size(radius * 2f, radius * 2f),
                    )
                }
            }
        }
    }
}

@Composable
private fun DeliveryDetailColumn(title: String, items: List<Delivery>, sent: Boolean, modifier: Modifier = Modifier) {
    Column(modifier.heightIn(max = 280.dp).verticalScroll(rememberScrollState())) {
        Row(verticalAlignment = Alignment.Bottom) {
            Text(items.size.toString(), fontWeight = FontWeight.Bold, fontSize = 18.sp)
            Text(title, Modifier.padding(start = 4.dp, bottom = 1.dp), fontSize = 12.sp, color = Muted)
        }
        for (d in items) Row(Modifier.fillMaxWidth().padding(top = 10.dp), verticalAlignment = Alignment.Top) {
            Avatar(d.to, 24)
            Column(Modifier.weight(1f).padding(start = 6.dp)) {
                Text(label(d.to), fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                val detail = if (sent) status(d.status) else d.detail.ifBlank { status(d.status) }
                Text(detail, fontSize = 11.sp, lineHeight = 15.sp,
                    color = if (!sent && (d.status == "failed" || d.status == "unknown")) Red else Muted,
                    maxLines = 3, overflow = TextOverflow.Ellipsis)
            }
        }
    }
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

internal sealed interface InspectorEntry {
    data class MessageDetail(val id: Long, val focusedNotes: List<Long>? = null) : InspectorEntry
    data class Artifact(val request: ArtifactRequest) : InspectorEntry
}

@Composable
fun Chat(room: Room, api: Hub.Api, id: String, notice: String, menu: () -> Unit, edit: () -> Unit,
         otherStatus: RoomStatus?, archive: () -> Unit, refresh: () -> Unit, afterAction: () -> Unit, modifier: Modifier = Modifier,
         onPinsChanged: (Room) -> Unit = {}, pendingPin: Pin? = null, onPinHandled: () -> Unit = {}) {
    val context = LocalContext.current
    var mine by rememberSaveable { mutableStateOf(false) }
    val locale = androidx.compose.ui.platform.LocalConfiguration.current.locales[0]
    val dateFormat = remember(locale) {
        DateTimeFormatter.ofLocalizedDate(java.time.format.FormatStyle.LONG).withLocale(locale)
    }
    val partialDelivery = stringResource(R.string.partial_delivery)
    val missingPinMessage = stringResource(R.string.pin_message_missing)
    val feed = remember(mine) { Timeline() }
    val scroll = key(mine) { rememberLazyListState() }
    val scope = rememberCoroutineScope()
    val draft = rememberDraft(room, id)
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val markdown = rememberMarkdown()
    var inspectorStack by remember { mutableStateOf(listOf<InspectorEntry>()) }
    val pinnedMessages = remember(id) { mutableStateMapOf<Long, Message>() }
    var pinLookup by remember { mutableStateOf<Job?>(null) }
    fun openInspector(entry: InspectorEntry) {
        pinLookup?.cancel()
        focus.clearFocus()
        keyboard?.hide()
        if (entry is InspectorEntry.MessageDetail &&
            feed.messages.none { it.id == entry.id } && entry.id !in pinnedMessages) {
            // Never merge this detached page into Timeline: older() must keep its contiguous cursor.
            pinLookup = scope.launch {
                try {
                    val message = api.history(room.id, false, entry.id + 1).firstOrNull { it.id == entry.id }
                        ?: throw HubError(missingPinMessage)
                    pinnedMessages[entry.id] = message
                    inspectorStack = listOf(entry)
                } catch (e: Exception) {
                    Toast.makeText(context, e.notice(context), Toast.LENGTH_SHORT).show()
                }
            }
        } else {
            inspectorStack = listOf(entry)
        }
    }
    LaunchedEffect(pendingPin) {
        if (pendingPin != null) {
            onPinHandled()
            openInspector(pendingPin.toEntry())
        }
    }
    var batch by remember { mutableStateOf<List<Note>?>(null) }
    var activeToolsId by remember { mutableStateOf<Long?>(null) }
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
                                showTools = activeToolsId == m.id,
                                onToggleTools = { activeToolsId = if (activeToolsId == m.id) null else m.id },
                                inspect = { batch = m.batch }, highlight = {
                                    openInspector(InspectorEntry.MessageDetail(m.id, it))
                                }, openArtifact = { req ->
                                    openInspector(InspectorEntry.Artifact(req))
                                }, open = {
                                    openInspector(InspectorEntry.MessageDetail(m.id))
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
                Column(Modifier.align(Alignment.TopEnd), horizontalAlignment = Alignment.End) {
                    Header(room, otherStatus, mine, { mine = it }, { focus.clearFocus(); menu() }, edit, archive) { agent ->
                        draft.insert(agent)
                        keyboard?.show()
                    }
                    if (room.pins.isNotEmpty()) PinDrawer(
                        room.pins, api.pinDrawerKey(room.id), inspectorStack.lastOrNull(),
                        open = { openInspector(it.toEntry()) },
                    )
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
            Questions(room, api, draft.expanded, afterAction)
        }
        if (room.archived) Text(stringResource(R.string.read_only), Modifier.fillMaxWidth().background(Paper).padding(16.dp), color = Muted)
        else Composer(room, draft, if (draft.expanded) Modifier.weight(1f) else Modifier, id) { key, to, body, images ->
            val msg = api.send(room.id, key, to, body, images, draft.comments)
            feed.merge(listOf(msg))
            afterAction()
            scroll.requestScrollToItem(0)
            if (msg.receipt.status == "failed" && draft.comments.isNotEmpty()) {
                draft.resetKey()
                throw HubError(partialDelivery)
            }
        }
    }
    val closeAll: () -> Unit = { inspectorStack = emptyList() }
    val resolvedStack = inspectorStack.filter { entry ->
        when (entry) {
            is InspectorEntry.MessageDetail -> feed.messages.any { it.id == entry.id } || entry.id in pinnedMessages
            is InspectorEntry.Artifact -> true
        }
    }
    if (resolvedStack.isNotEmpty()) {
        InspectorStackHost(
            stack = resolvedStack,
            messages = feed.messages,
            pinnedMessages = pinnedMessages,
            onPinsChanged = onPinsChanged,
            api = api,
            room = room,
            draft = draft,
            onInspectBatch = { batch = it },
            onPushArtifact = { next -> inspectorStack = inspectorStack + InspectorEntry.Artifact(next) },
            onPopTo = { targetSize -> inspectorStack = inspectorStack.take(targetSize) },
            onCloseAll = closeAll,
            onMessageNotesUpdated = { msg, notes ->
                val updated = msg.copy(comments = notes)
                if (msg.id in pinnedMessages) pinnedMessages[msg.id] = updated
                if (feed.messages.any { it.id == msg.id }) feed.merge(listOf(updated))
                refresh()
            },
            onArtifactChanged = {
                feed.retry++
                refresh()
            },
        )
    }
    batch?.let { NoteList(stringResource(R.string.sent_comments), it) { batch = null } }
}

@Composable
internal fun InspectorStackHost(
    stack: List<InspectorEntry>,
    messages: List<Message>,
    api: Hub.Api,
    room: Room,
    draft: Draft,
    onInspectBatch: (List<Note>) -> Unit,
    onPushArtifact: (ArtifactRequest) -> Unit,
    onPopTo: (Int) -> Unit,
    onCloseAll: () -> Unit,
    onMessageNotesUpdated: (Message, List<Note>) -> Unit,
    onArtifactChanged: () -> Unit,
    pinnedMessages: Map<Long, Message> = emptyMap(),
    onPinsChanged: (Room) -> Unit = {},
) {
    var topSelecting by remember { mutableStateOf(false) }
    LaunchedEffect(stack.size) {
        topSelecting = false
    }
    FullscreenDialog(
        close = onCloseAll,
        enabled = stack.size == 1 && !topSelecting,
        onDismiss = {
            if (!topSelecting) {
                if (stack.size > 1) onPopTo(stack.size - 1)
                else onCloseAll()
            }
        },
    ) {
        Box(Modifier.fillMaxSize()) {
            stack.forEachIndexed { index, entry ->
                key(index, entry) {
                    val isTop = index == stack.lastIndex
                    val popHere: (() -> Unit)? = if (index > 0) {
                        { onPopTo(index) }
                    } else null
                    val layerBack = rememberBackMotion(
                        enabled = isTop && index > 0 && !topSelecting,
                        close = { popHere?.invoke() },
                    )
                    if (index > 0 && layerBack.previewing) {
                        Box(
                            Modifier.fillMaxSize().background(
                                Color.Black.copy(alpha = 0.14f * (1f - layerBack.progress.coerceIn(0f, 1f)))
                            )
                        )
                    }
                    Box(
                        Modifier.fillMaxSize()
                            .then(if (index > 0) Modifier.backPage(layerBack) else Modifier)
                            .then(if (!isTop) Modifier.clearAndSetSemantics {} else Modifier),
                    ) {
                        when (entry) {
                            is InspectorEntry.MessageDetail -> (messages.firstOrNull { it.id == entry.id } ?: pinnedMessages[entry.id])?.let { message ->
                                MessageReader(
                                    m = message,
                                    api = api,
                                    room = room,
                                    draft = draft,
                                    initial = entry.focusedNotes,
                                    inspect = { onInspectBatch(message.batch) },
                                    openArtifact = onPushArtifact,
                                    update = { notes -> onMessageNotesUpdated(message, notes) },
                                    onPinsChanged = onPinsChanged,
                                    close = onCloseAll,
                                    onBack = popHere,
                                    inSharedDialog = true,
                                    isTopLayer = isTop,
                                    onSelectingChange = { if (isTop) topSelecting = it },
                                )
                            }
                            is InspectorEntry.Artifact -> ArtifactViewer(
                                request = entry.request,
                                api = api,
                                room = room,
                                draft = draft,
                                onNavigate = onPushArtifact,
                                onChanged = onArtifactChanged,
                                onPinsChanged = onPinsChanged,
                                close = onCloseAll,
                                onBack = popHere,
                                inSharedDialog = true,
                                isTopLayer = isTop,
                                onSelectingChange = { if (isTop) topSelecting = it },
                            )
                        }
                        if (!isTop) {
                            Box(
                                Modifier.fillMaxSize().pointerInput(Unit) {
                                    awaitPointerEventScope {
                                        while (true) {
                                            val ev = awaitPointerEvent(androidx.compose.ui.input.pointer.PointerEventPass.Initial)
                                            ev.changes.forEach { it.consume() }
                                        }
                                    }
                                }
                            )
                        }
                    }
                }
            }
        }
    }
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
        Avatar(agent, 20, shape = CircleShape, borderWidth = 1.15.dp)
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
private fun Header(room: Room, otherStatus: RoomStatus?, mine: Boolean, filter: (Boolean) -> Unit, menu: () -> Unit, edit: () -> Unit,
                   archive: () -> Unit, onMention: (String) -> Unit) {
    var dropdown by remember { mutableStateOf("") }
    Row(Modifier.fillMaxWidth().background(Brush.verticalGradient(0f to Color.White, .68f to Color.White.copy(alpha = .94f),
        1f to Color.Transparent)).padding(bottom = 7.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(48.dp).testTag("headerMenuBadgeHost"), contentAlignment = Alignment.Center) {
            IconButton(menu) {
                WireIcon(R.drawable.ic_menu, stringResource(R.string.studio_list), tint = Ink)
            }
            val unread = otherStatus?.signal == RoomSignal.Unread
            RoomBadge(
                otherStatus,
                Modifier.align(Alignment.TopEnd)
                    .padding(top = if (unread) 8.dp else 5.dp, end = if (unread) 7.dp else 4.dp),
                small = true
            )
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
                   showTools: Boolean, onToggleTools: () -> Unit,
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
    val deliveries = effectiveDeliveries(m)
    val hasDelivery = user || (m.receipt.status != "posted" && deliveries.isNotEmpty())
    Row(Modifier.fillMaxWidth().padding(top = 7.dp, start = if (user) 38.dp else 0.dp),
        horizontalArrangement = if (user) Arrangement.End else Arrangement.Start) {
        if (!user) {
            Avatar(m.from, 32, Modifier.clickable(enabled = canMention, onClick = choose))
            Spacer(Modifier.width(7.dp))
        }
        Column(Modifier.weight(1f), horizontalAlignment = if (user) Alignment.End else Alignment.Start) {
            Row(Modifier.padding(bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(label(m.from), fontSize = 13.sp, fontWeight = FontWeight.Bold)
                Spacer(Modifier.width(5.dp))
                WireIcon(R.drawable.ic_arrow_right, size = 13, tint = Muted)
                Text("  ${label(m.to)}   ${localTime(m.time).format(timeFormat)}", fontSize = 12.sp, color = Muted)
            }
            Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (user && hasDelivery) DeliveryStatusBadge(deliveries) { details = true }
                Column(Modifier.weight(1f, fill = false).clip(round).background(bg).border(1.dp, Ink, round)
                    .semantics { onClick(readerLabel) { open(); true } }
                    .pointerInput(open, onToggleTools) {
                        detectTapGestures(onTap = { onToggleTools() }, onDoubleTap = { open() })
                    }
                    .padding(12.dp, 10.dp)) {
                    if (m.batch.isNotEmpty()) {
                        val hasBelow = m.photos.isNotEmpty() || inlineImages.isNotEmpty() || m.body.isNotBlank()
                        NoteChip(
                            m.batch.size,
                            modifier = if (hasBelow) Modifier.padding(bottom = 7.dp) else Modifier,
                            open = inspect,
                        )
                    }
                    if (m.photos.isNotEmpty()) {
                        val hasBelow = inlineImages.isNotEmpty() || m.body.isNotBlank()
                        FlowRow(
                            modifier = if (hasBelow) Modifier.padding(bottom = 8.dp) else Modifier,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            for (photo in m.photos) key(photo.id) {
                                SentAttachmentTile(
                                    attachment = photo,
                                    modifier = Modifier.size(60.dp),
                                    onDoubleTap = open,
                                    onOpen = if (m.id > 0L) ({
                                        openArtifact(
                                            ArtifactRequest(
                                                path = photo.path.ifBlank { "media/${photo.id}" },
                                                sender = m.from,
                                                messageId = m.id,
                                                mediaId = photo.id.takeIf { photo.resolvedKind == "image" },
                                                nameHint = photo.name,
                                            )
                                        )
                                    }) else null,
                                ) { full -> api.image(photo.id, full) }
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
                        onSingleTap = onToggleTools, notes = messageNotes, onHighlight = highlight,
                        onOpenLink = { link -> openArtifact(ArtifactRequest(link.path, m.from, m.id, link.line, link.endLine)) })
                    if (long) Row(Modifier.clickable { expand = !expand }.padding(top = 9.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Text(if (expand) stringResource(R.string.collapse) else stringResource(R.string.expand_full), color = MentionBlue, fontSize = 13.sp)
                        WireIcon(if (expand) R.drawable.ic_chevron_up else R.drawable.ic_chevron_down,
                            size = 15, tint = MentionBlue)
                    }
                }
                if (!user && hasDelivery) DeliveryStatusBadge(deliveries) { details = true }
            }
            if (showTools) Row(Modifier.padding(top = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                if (m.body.isNotBlank()) Row(Modifier.clip(round).clickable { context.copy(m.body) }
                    .padding(horizontal = 8.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    WireIcon(R.drawable.ic_copy, size = 14, tint = Muted)
                    Text(stringResource(R.string.copy), Modifier.padding(start = 4.dp), fontSize = 12.sp, color = Muted)
                }
                Row(Modifier.clip(round).clickable { open() }.padding(horizontal = 8.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.details), fontSize = 12.sp, color = Muted)
                    if (messageNotes.isNotEmpty()) Text(" · " + pluralStringResource(R.plurals.comment_count, messageNotes.size, messageNotes.size),
                        fontSize = 12.sp, color = Muted)
                }
            }
        }
    }
    if (details) AlertDialog(
        { details = false },
        title = { Text(stringResource(R.string.delivery)) },
        text = {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                DeliveryDetailColumn(
                    title = stringResource(R.string.sent),
                    items = deliveries.filter { isDeliveredStatus(it.status) },
                    sent = true,
                    modifier = Modifier.weight(1f),
                )
                DeliveryDetailColumn(
                    title = stringResource(R.string.unsent),
                    items = deliveries.filterNot { isDeliveredStatus(it.status) },
                    sent = false,
                    modifier = Modifier.weight(1f),
                )
            }
        },
        confirmButton = { TextButton({ details = false }) { Text(stringResource(R.string.dismiss)) } }
    )
}

@Composable
internal fun MessageReader(
    m: Message,
    api: Hub.Api,
    room: Room,
    draft: Draft,
    initial: List<Long>?,
    inspect: () -> Unit,
    openArtifact: (ArtifactRequest) -> Unit,
    update: (List<Note>) -> Unit,
    close: () -> Unit,
    onBack: (() -> Unit)? = null,
    inSharedDialog: Boolean = false,
    isTopLayer: Boolean = true,
    onSelectingChange: ((Boolean) -> Unit)? = null,
    onPinsChanged: (Room) -> Unit = {},
) {
    val context = LocalContext.current
    val switchHint = stringResource(R.string.switch_source)
    var writing by remember { mutableStateOf<Passage?>(null) }
    var editing by remember { mutableStateOf<Note?>(null) }
    var selected by remember { mutableStateOf(initial) }
    var raw by remember { mutableStateOf(false) }
    var infoOpen by remember { mutableStateOf(false) }
    val editable = !room.archived && !draft.sending
    val selection = remember(m.id) { ReaderSelection() }
    val selecting = editable && selection.active
    val scroll = rememberScrollState()
    var viewportOrigin by remember { mutableStateOf(IntOffset.Zero) }
    var textOrigin by remember { mutableStateOf(IntOffset.Zero) }
    val messageNotes = remember(m.comments) { m.comments.filter { it.targetPath.isBlank() } }
    val inlineImages = remember(m.body) { extractLocalMarkdownImages(m.body) }
    val routeTitle = "${label(m.from)} → ${label(m.to)}"
    val viewRenderedLabel = stringResource(R.string.view_rendered_message)
    val viewRawLabel = stringResource(R.string.view_raw_message)
    val copyFullLabel = stringResource(R.string.copy_full_message)
    val pinMenu = if (!room.archived && m.id > 0L) pinAction(
        room, api, Pin(0, "message", messageId = m.id, kind = "message",
            title = messagePinTitle(label(m.from), m.id, m.body)), onPinsChanged,
    ) else null
    val readerMenu = if (m.body.isBlank()) emptyList() else listOf(
        InspectorMenuAction(
            icon = if (raw) R.drawable.ic_eye else R.drawable.ic_code2,
            label = if (raw) viewRenderedLabel else viewRawLabel,
            enabled = writing == null,
        ) {
            selection.clear()
            raw = !raw
        },
        InspectorMenuAction(R.drawable.ic_copy, copyFullLabel) {
            context.copy(m.body)
        },
    )
    LaunchedEffect(isTopLayer) {
        if (!isTopLayer) {
            infoOpen = false
            selection.clear()
        }
    }
    LaunchedEffect(isTopLayer, selecting) {
        if (isTopLayer) onSelectingChange?.invoke(selecting)
    }
    val readerBody: @Composable () -> Unit = {
        BackHandler(enabled = isTopLayer && selecting, onBack = selection::clear)
        Column(Modifier.readerScreen(Color.White)) {
            InspectorHeader(
                title = routeTitle,
                preferMiddle = false,
                infoAddress = "$routeTitle · #${m.id}",
                infoCopyValue = m.body.ifBlank { routeTitle },
                infoMeta = localTime(m.time).format(readerTime),
                infoOpen = infoOpen,
                onToggleInfo = { infoOpen = !infoOpen },
                onCloseInfo = { infoOpen = false },
                menuItems = listOfNotNull(pinMenu) + readerMenu,
                onBack = onBack,
                closeDescription = stringResource(R.string.close_reader),
                onClose = close,
            )
            HorizontalDivider(color = Ink.copy(alpha = .12f))
            Box(Modifier.fillMaxWidth().weight(1f).onGloballyPositioned {
                viewportOrigin = it.positionInRoot().round()
            }) {
                DisableFocusAutoScroll {
                    Column(Modifier.fillMaxSize().verticalScroll(scroll)
                        .padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        if (m.batch.isNotEmpty()) {
                            NoteChip(m.batch.size, modifier = Modifier, open = inspect)
                        }
                        if (m.photos.isNotEmpty()) {
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                for (photo in m.photos) key(photo.id) {
                                    SentAttachmentTile(
                                        attachment = photo,
                                        modifier = Modifier.size(60.dp),
                                        onOpen = if (m.id > 0L) ({
                                            openArtifact(
                                                ArtifactRequest(
                                                    path = photo.path.ifBlank { "media/${photo.id}" },
                                                    sender = m.from,
                                                    messageId = m.id,
                                                    mediaId = photo.id.takeIf { photo.resolvedKind == "image" },
                                                    nameHint = photo.name,
                                                )
                                            )
                                        }) else null,
                                    ) { full -> api.image(photo.id, full) }
                                }
                            }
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
                    }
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
                InspectorFloatDock(
                    modifier = Modifier.align(Alignment.BottomEnd).padding(end = 14.dp, bottom = 18.dp),
                    showComment = messageNotes.isNotEmpty(),
                    commentCount = messageNotes.size,
                    onOpenComments = {
                        infoOpen = false
                        selection.clear()
                        selected = emptyList()
                    },
                )
            }
        }
        writing?.let { passage ->
            NoteWriter(passage, { writing = null }) { text ->
                val note = api.comment(room.id, m.id, passage, text)
                update(m.comments.filterNot { it.id == note.id } + note)
                draft.attach(note)
            }
        }
        editing?.let { target ->
            NoteWriter(Passage(target.start, target.end, target.quote), { editing = null }, initialText = target.text) { text ->
                val updated = api.updateComment(room.id, target.id, text)
                update(m.comments.map { if (it.id == updated.id) updated else it })
                draft.attach(updated)
            }
        }
        selected?.let { ids ->
            NoteList(stringResource(R.string.message_comments), messageNotes.filter { ids.isEmpty() || it.id in ids },
                draft = draft,
                edit = if (!editable) null else { note -> editing = note },
                remove = if (!editable) null else { note ->
                    api.deleteComment(room.id, note.id)
                    update(m.comments.filterNot { it.id == note.id })
                    draft.detach(note)
                }) { selected = null }
        }
    }
    if (inSharedDialog) {
        readerBody()
    } else {
        FullscreenDialog(onBack ?: close, enabled = !selecting) {
            readerBody()
        }
    }
}
