package com.studiowire.app

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.content.consume
import androidx.compose.foundation.content.contentReceiver
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.input.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.UUID
import kotlinx.coroutines.launch

val MentionBlue = Color(0xFF3159B5)

// A single backspace after a sticky mention should remove the recipient as a unit.
private val editMessage = InputTransformation.maxLength(12000).then(InputTransformation {
    if (length + 1 == originalText.length && selection.collapsed && originalSelection.collapsed &&
        originalSelection.end == originalText.length && selection.end == length &&
        mention.matches(originalText.trimEnd())) {
        replace(0, length, "")
    }
})

private fun mentionText(id: String) = "@${label(id)} "

class Draft(initial: String) {
    val field = TextFieldState(initial)
    val focus = FocusRequester()
    var expanded by mutableStateOf(false)
    var sending by mutableStateOf(false)
    var photos by mutableStateOf<List<Photo>>(emptyList())
    private var pending: Triple<String, String, List<Photo>>? = null
    private var key = ""

    fun requestKey(to: String, text: String): String {
        val next = Triple(to, text, photos)
        if (pending != next) { pending = next; key = UUID.randomUUID().toString() }
        return key
    }

    fun clear(sticky: String?) {
        pending = null
        field.setTextAndPlaceCursorAtEnd(sticky?.let(::mentionText).orEmpty())
        photos = emptyList()
        expanded = false
    }

    fun insert(id: String, range: IntRange? = null) {
        if (sending) return
        field.edit {
            val only = mention.matches(toString().trim())
            val start = if (only) 0 else range?.first ?: selection.min
            val end = if (only) length else range?.let { it.last + 1 } ?: selection.max
            val token = (if (start > 0 && !asCharSequence()[start - 1].isWhitespace()) " " else "") + mentionText(id)
            replace(start, end, token)
            selection = TextRange(start + token.length)
        }
        focus.requestFocus()
    }
}

@Composable
fun rememberDraft(room: Room, id: String): Draft {
    val context = LocalContext.current
    val prefs = remember { context.getSharedPreferences("mentions", 0) }
    val draft = remember(id) {
        Draft(prefs.getString(id, null)?.takeIf { it in room.members }?.let(::mentionText).orEmpty())
    }
    LaunchedEffect(id, room.members.keys) {
        snapshotFlow { explicitRecipient(draft.field.text.toString(), room.members.keys) }.collect {
            prefs.edit().putString(id, it).apply()
        }
    }
    return draft
}

@Composable
private fun ToolButton(label: String, click: () -> Unit, enabled: Boolean = true, icon: @Composable () -> Unit) {
    Box(Modifier.size(44.dp).clip(RoundedCornerShape(12.dp)).clickable(enabled, onClickLabel = label, onClick = click),
        contentAlignment = Alignment.Center) { icon() }
}

@Composable
private fun ExpandIcon(expanded: Boolean) {
    Canvas(Modifier.size(18.dp)) {
        val w = size.width
        fun line(a: Float, b: Float, c: Float, d: Float) =
            drawLine(Muted, Offset(a*w,b*w), Offset(c*w,d*w), 1.7.dp.toPx(), StrokeCap.Round)
        line(.08f,.92f,.41f,.59f)
        line(.59f,.41f,.92f,.08f)
        for (i in listOf(0, 1)) {
            val x = if ((i == 0) != expanded) .08f else .92f
            val pos = if (expanded) 1f-x else x
            val a = if (expanded) pos + (if (pos < .5f) .33f else -.33f) else pos
            val b = a + (if (x < .5f) .28f else -.28f)
            line(a,1-a,b,1-a)
            line(a,1-a,a,1-b)
        }
    }
}

@Composable
private fun PhotoIcon() {
    Canvas(Modifier.size(21.dp)) {
        val w = size.width
        val pen = 1.7.dp.toPx()
        drawRoundRect(Muted, Offset(.08f*w,.09f*w), androidx.compose.ui.geometry.Size(.84f*w,.82f*w),
            androidx.compose.ui.geometry.CornerRadius(.13f*w), Stroke(pen))
        drawCircle(Muted, .07f*w, Offset(.34f*w,.34f*w), style = Stroke(pen))
        drawLine(Muted, Offset(.16f*w,.88f*w), Offset(.64f*w,.45f*w), pen)
        drawLine(Muted, Offset(.64f*w,.45f*w), Offset(.92f*w,.68f*w), pen)
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun Composer(room: Room, draft: Draft, modifier: Modifier, send: suspend (String, String, String, List<Photo>) -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val field = draft.field
    val text = field.text.toString()
    val body = text.trim()
    val members = room.members.keys
    val expanded = draft.expanded
    var focused by remember { mutableStateOf(false) }
    var picking by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    var menu by remember { mutableStateOf(false) }
    var dismissed by remember { mutableStateOf<String?>(null) }
    val editing = focused || expanded || text.isNotEmpty() || draft.photos.isNotEmpty()
    val enabled = !draft.sending && !picking
    val valid = enabled && (mention.replace(body, "").isNotBlank() || draft.photos.isNotEmpty())
    val active = if (focused && field.selection.collapsed && text != dismissed)
        trigger.find(text.take(field.selection.start)) else null
    val query = active?.groupValues?.get(1).orEmpty()
    val options = (if (members.size > 1) listOf("all") else emptyList()) + members
    val choices = options.filter { menu || label(it).startsWith(query, true) || it.startsWith(query, true) }
    val showMenu = enabled && choices.isNotEmpty() && (menu || (active != null && !mention.matches(active.value)))
    fun add(uris: List<Uri>) {
        if (!enabled || uris.isEmpty()) return
        if (uris.size + draft.photos.size > 4) { error = "每条消息最多附加 4 张图片"; return }
        picking = true
        scope.launch {
            try {
                error = ""
                draft.photos = draft.photos + uris.map { readPhoto(context, it) }
            } catch (e: Exception) { error = if (e is HubError) e.notice() else "图片读取失败" }
            finally { picking = false }
        }
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetMultipleContents()) { add(it) }
    fun toggleMenu() {
        menu = !showMenu
        dismissed = text
        draft.focus.requestFocus()
        keyboard?.show()
    }
    fun submit() {
        if (!valid) return
        error = ""
        draft.sending = true
        val to = recipient(body, members)
        val key = draft.requestKey(to, body)
        scope.launch {
            try {
                send(key, to, body, draft.photos)
                draft.clear(explicitRecipient(body, members))
                menu = false
            } catch (e: Exception) { error = e.notice() }
            finally { draft.sending = false }
        }
    }
    BackHandler(showMenu || expanded || focused) {
        when {
            showMenu -> { menu = false; dismissed = text }
            expanded -> draft.expanded = false
            else -> focus.clearFocus()
        }
    }
    val tools: @Composable RowScope.() -> Unit = {
        ToolButton("提及成员", ::toggleMenu, enabled) { Text("@", color = Muted, fontSize = 22.sp, fontWeight = FontWeight.Medium) }
        ToolButton("添加图片", { picker.launch("image/*") }, enabled && draft.photos.size < 4) { PhotoIcon() }
    }
    Column(modifier.fillMaxWidth().padding(10.dp, 6.dp, 12.dp, 12.dp)) {
        if (error.isNotEmpty()) Text(error, Modifier.clickable { error = "" }.padding(6.dp), maxLines = 3, color = Red)
        if (showMenu) Column(Modifier.fillMaxWidth().padding(bottom = 8.dp).panel(Color.White)
            .heightIn(max = 190.dp).verticalScroll(rememberScrollState())) {
            for (id in choices) Row(Modifier.fillMaxWidth().clickable {
                draft.insert(id, active?.range)
                menu = false
                dismissed = null
                keyboard?.show()
            }.padding(horizontal = 14.dp, vertical = 9.dp), verticalAlignment = Alignment.CenterVertically) {
                if (id == "all") Text("@", Modifier.width(26.dp), fontWeight = FontWeight.Bold) else Avatar(id, 26)
                Text(label(id), Modifier.padding(horizontal = 8.dp), fontWeight = FontWeight.Bold)
                Text(room.members[id]?.title.orEmpty(), color = Muted, maxLines = 1, overflow = TextOverflow.Ellipsis, fontSize = 12.sp)
            }
        }
        Column(Modifier.fillMaxWidth().then(if (expanded) Modifier.weight(1f) else Modifier).panel(Color.White, 18)
            .contentReceiver { content ->
                val uris = mutableListOf<Uri>()
                val remaining = content.consume { item ->
                    val uri = item.uri
                    if (uri?.scheme == "content" && content.clipEntry.clipData.description.hasMimeType("image/*"))
                        uris.add(uri) else false
                }
                add(uris)
                remaining
            }) {
            if (picking || draft.sending) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (draft.photos.isNotEmpty()) Row(Modifier.padding(8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                draft.photos.forEach { photo -> key(photo) {
                    Box {
                        Thumbnail(photo.hashCode().toString(), photo.name, Modifier.size(62.dp), true) { photo.data }
                        Box(Modifier.align(Alignment.TopEnd).size(25.dp).clip(round).background(Ink)
                            .clickable(enabled) { draft.photos = draft.photos - photo }, contentAlignment = Alignment.Center) {
                            Icon(Icons.Default.Close, "移除图片", Modifier.size(15.dp), tint = Color.White)
                        }
                    }
                } }
            }
            Row(Modifier.fillMaxWidth().then(if (expanded) Modifier.weight(1f) else Modifier)
                .padding(horizontal = 5.dp, vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                if (!editing) tools()
                BasicTextField(field, modifier = Modifier.weight(1f).padding(start = if (editing) 9.dp else 2.dp)
                    .then(if (expanded) Modifier.fillMaxHeight() else Modifier).focusRequester(draft.focus)
                    .onFocusChanged { focused = it.isFocused; if (!focused) menu = false }
                    .padding(vertical = 8.dp), readOnly = draft.sending,
                    textStyle = TextStyle(color = Ink, fontSize = 16.sp, lineHeight = 24.sp),
                    cursorBrush = SolidColor(Ink), inputTransformation = editMessage,
                    outputTransformation = {
                        for (m in mention.findAll(asCharSequence())) addStyle(
                            SpanStyle(color = MentionBlue, fontWeight = FontWeight.Bold), m.range.first, m.range.last + 1)
                    },
                    lineLimits = TextFieldLineLimits.MultiLine(maxHeightInLines = if (expanded) Int.MAX_VALUE else 5),
                    decorator = { inner ->
                        Box {
                            if (text.isEmpty()) Text("输入消息…", color = Muted, lineHeight = 24.sp)
                            inner()
                        }
                    })
                Box(Modifier.align(Alignment.Top)) {
                    ToolButton(if (expanded) "收起输入框" else "展开输入框", {
                        draft.expanded = !expanded
                        draft.focus.requestFocus()
                        keyboard?.show()
                    }) { ExpandIcon(expanded) }
                }
            }
            if (editing) Row(Modifier.fillMaxWidth().background(Color(0xFFF8F7FC)).padding(horizontal = 5.dp, vertical = 2.dp),
                verticalAlignment = Alignment.CenterVertically) {
                tools()
                Spacer(Modifier.weight(1f))
                Box(Modifier.padding(end = 4.dp).size(38.dp).panel(if (valid) Sun else Color(0xFFFFF2BA), 12, valid)
                    .clickable(enabled = valid, onClickLabel = "发送") { submit() }, contentAlignment = Alignment.Center) {
                    Text("↑", fontWeight = FontWeight.Bold, fontSize = 23.sp, color = if (valid) Ink else Muted)
                }
            }
        }
    }
}
