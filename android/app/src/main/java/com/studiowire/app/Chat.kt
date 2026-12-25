package com.studiowire.app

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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.noties.markwon.Markwon
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.launch

private val timeFormat = DateTimeFormatter.ofPattern("HH:mm")
private val dateFormat = DateTimeFormatter.ofPattern("yyyy 年 M 月 d 日")
private val readerTime = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")
private const val readerFontSize = 17
private fun localTime(time: Long) = Instant.ofEpochMilli(time).atZone(ZoneId.systemDefault())
private fun status(code: String) = when (code) {
    "posted" -> "已发到工作室"
    "sending" -> "发送中"
    "queued" -> "已入队"
    "accepted" -> "已提交"
    "failed" -> "发送失败"
    "unknown" -> "待核对"
    "not_sent" -> "未发送"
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
    val feed = remember(mine) { Timeline() }
    val scroll = key(mine) { rememberLazyListState() }
    val scope = rememberCoroutineScope()
    val draft = rememberDraft(room, id)
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val markdown = rememberMarkdown()
    var reading by remember { mutableStateOf<Message?>(null) }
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
            if (notice.isNotEmpty() || feed.error.isNotEmpty()) Text((notice.ifBlank { feed.error }) + " · 重试",
                Modifier.fillMaxWidth().background(Paper).clickable { feed.retry++; refresh() }.padding(8.dp),
                maxLines = 2, color = Red, fontSize = 13.sp)
            Box(Modifier.weight(1f).fillMaxWidth()) {
                val rows = feed.messages
                if (rows.isEmpty()) Box(Modifier.align(Alignment.Center)) {
                    when {
                        !feed.loaded && feed.error.isEmpty() -> CircularProgressIndicator(Modifier.size(28.dp))
                        feed.loaded -> Text(if (mine) "暂时没有你参与的消息" else "还没有消息", color = Muted)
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
                            Bubble(m, api, markdown, !room.archived && m.from in room.members, open = {
                                focus.clearFocus()
                                keyboard?.hide()
                                reading = m
                            }) {
                                draft.insert(m.from)
                                keyboard?.show()
                            }
                        }
                    }
                    if (feed.more) item("older") {
                        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                            TextButton(::older, enabled = !feed.paging) { Text(if (feed.paging) "加载中…" else "加载更早的消息") }
                        }
                    }
                }
                Header(room, mine, { mine = it }, { focus.clearFocus(); menu() }, edit, archive)
                if (!atBottom) Row(Modifier.align(Alignment.BottomEnd).padding(12.dp)
                    .panel(Sun, 14).clickable { scope.launch { scroll.scrollToItem(0) } }.padding(14.dp, 11.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    WireIcon(R.drawable.ic_arrow_down, size = 16)
                    Text("回到最新", Modifier.padding(start = 6.dp), fontWeight = FontWeight.Bold, fontSize = 13.sp)
                }
            }
        }
        if (room.archived) Text("已归档 · 仅供查阅", Modifier.fillMaxWidth().background(Paper).padding(16.dp), color = Muted)
        else Composer(room, draft, if (draft.expanded) Modifier.weight(1f) else Modifier) { key, to, body, images ->
            val msg = api.send(room.id, key, to, body, images)
            feed.merge(listOf(msg))
            refresh()
            scroll.requestScrollToItem(0)
        }
    }
    reading?.let { MessageReader(it, api) { reading = null } }
}

@Composable
private fun Header(room: Room, mine: Boolean, filter: (Boolean) -> Unit, menu: () -> Unit, edit: () -> Unit, archive: () -> Unit) {
    var dropdown by remember { mutableStateOf("") }
    Row(Modifier.fillMaxWidth().background(Brush.verticalGradient(0f to Color.White, .68f to Color.White.copy(alpha = .94f),
        1f to Color.Transparent)).padding(bottom = 7.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(menu) { WireIcon(R.drawable.ic_menu, "工作室列表", tint = Ink) }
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
                        WireIcon(R.drawable.ic_list_filter, "筛选消息，当前为我参与", tint = Ink)
                        if (LocalDensity.current.fontScale <= 1.5f) {
                            Text("我参与", Modifier.padding(start = 5.dp), maxLines = 1, fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            } else IconButton({ dropdown = "filter" }) {
                WireIcon(R.drawable.ic_list_filter, "筛选消息", tint = Ink)
            }
            DropdownMenu(dropdown == "filter", { dropdown = "" }, containerColor = Color.White) {
                for (value in listOf(false, true)) DropdownMenuItem(
                    text = { Text(if (value) "我参与的" else "全部消息") },
                    trailingIcon = { if (mine == value) WireIcon(R.drawable.ic_check, "已选中", 15) },
                    onClick = { filter(value); dropdown = "" })
            }
        }
        Box {
            IconButton({ dropdown = "more" }) {
                WireIcon(R.drawable.ic_ellipsis, "工作室更多操作", tint = Ink)
            }
            DropdownMenu(dropdown == "more", { dropdown = "" }, containerColor = Color.White) {
                DropdownMenuItem(text = { Text(if (room.archived) "工作室信息" else "管理") },
                    onClick = { dropdown = ""; edit() })
                DropdownMenuItem(text = { Text(if (room.archived) "永久删除" else "归档工作室", color = Red) },
                    onClick = { dropdown = ""; archive() })
            }
        }
    }
}

@Composable
private fun Bubble(m: Message, api: Hub.Api, markdown: Markwon, canMention: Boolean,
                   open: () -> Unit, choose: () -> Unit) {
    val context = LocalContext.current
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
                .semantics { onClick("全屏查看消息") { open(); true } }
                .pointerInput(open) { detectTapGestures(onDoubleTap = { open() }) }
                .padding(12.dp, 10.dp)) {
                if (m.photos.isNotEmpty()) {
                    for (row in m.photos.chunked(2)) Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                        for (photo in row) key(photo.id) {
                            Thumbnail(photo.id, photo.name, Modifier.width(if (row.size == 1) 185.dp else 116.dp)
                                .padding(bottom = 5.dp).aspectRatio(1.25f), onDoubleTap = open) { api.image(photo.id) }
                        }
                    }
                }
                if (m.body.isNotBlank()) RichText(markdown, m.body, long && !expand, onDoubleTap = open)
                if (long) Row(Modifier.clickable { expand = !expand }.padding(top = 9.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Text(if (expand) "收起" else "展开全文", color = MentionBlue, fontSize = 13.sp)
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
                if (m.body.isNotBlank()) Text("复制", Modifier.clip(round).clickable { context.copy(m.body) }
                    .padding(horizontal = 9.dp, vertical = 7.dp), fontSize = 12.sp, color = Muted)
            }
        }
    }
    if (details) AlertDialog({ details = false }, title = { Text("投递详情") },
        text = { Column(Modifier.verticalScroll(rememberScrollState())) {
            for (d in m.deliveries.ifEmpty { listOf(m.receipt) }) {
                Text(label(d.to) + "    " + status(d.status), Modifier.padding(vertical = 6.dp), fontWeight = FontWeight.Bold)
                if (d.detail.isNotBlank()) Text(d.detail)
            }
        } }, confirmButton = { TextButton({ details = false }) { Text("关闭") } })
}

@Composable
private fun MessageReader(m: Message, api: Hub.Api, close: () -> Unit) {
    val context = LocalContext.current
    FullscreenDialog(close) {
        Column(Modifier.screen(Color.White)) {
            Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Avatar(m.from, 32)
                Column(Modifier.weight(1f).padding(horizontal = 9.dp)) {
                    Text("${label(m.from)} → ${label(m.to)}", fontWeight = FontWeight.Bold, fontSize = 14.sp,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(localTime(m.time).format(readerTime), color = Muted, fontSize = 12.sp)
                }
                if (m.body.isNotBlank()) TextButton({ context.copy(m.body) }) { Text("复制") }
                IconButton(close) { WireIcon(R.drawable.ic_x, "关闭全屏阅读") }
            }
            HorizontalDivider(color = Ink.copy(alpha = .12f))
            Column(Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState())
                .padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                for (photo in m.photos) key(photo.id) {
                    Thumbnail(photo.id, photo.name, Modifier.fillMaxWidth(), fit = true) { api.image(photo.id) }
                }
                if (m.body.isNotBlank()) RichText(rememberMarkdown(readerFontSize), m.body, collapsed = false,
                    modifier = Modifier.fillMaxWidth(), fontSize = readerFontSize)
            }
        }
    }
}
