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
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.edit
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

val MentionBlue = Color(0xFF3159B5)
private const val MAX_IMAGES = 9

// A single backspace after a sticky mention should remove the recipient as a unit.
private val editMessage = InputTransformation.maxLength(12000).then(InputTransformation {
    if (length + 1 == originalText.length && selection.collapsed && originalSelection.collapsed &&
        originalSelection.end == originalText.length && selection.end == length &&
        mention.matches(originalText.trimEnd())) {
        replace(0, length, "")
    }
})

private fun mentionText(id: String) = "@${agentName(id)} "

class Draft(initial: String) {
    val field = TextFieldState(initial)
    val focus = FocusRequester()
    var expanded by mutableStateOf(false)
    var sending by mutableStateOf(false)
    var photos by mutableStateOf<List<Photo>>(emptyList())
    var comments by mutableStateOf<List<Note>>(emptyList())
    private data class Request(val to: String, val body: String, val photoIds: List<String>, val notes: List<Note>)
    private var pending: Request? = null
    private var key = ""

    fun requestKey(to: String, text: String): String {
        val next = Request(to, text, photos.map { it.id }, comments)
        if (pending != next) { pending = next; key = UUID.randomUUID().toString() }
        return key
    }

    fun resetKey() { pending = null }

    fun clear(sticky: String?) {
        pending = null
        field.setTextAndPlaceCursorAtEnd(sticky?.let(::mentionText).orEmpty())
        photos.forEach { it.cleanup() }
        photos = emptyList()
        comments = emptyList()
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

    fun attach(note: Note) {
        if (!sending) {
            comments = if (comments.any { it.id == note.id }) {
                comments.map { if (it.id == note.id) note else it }
            } else {
                comments + note
            }
        }
    }

    fun detach(note: Note) {
        if (!sending) comments = comments.filterNot { it.id == note.id }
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
private fun ClearDraftButton(tint: Color, clear: () -> Unit) {
    var confirm by remember { mutableStateOf(false) }
    Box {
        val label = stringResource(R.string.clear_draft)
        ToolButton(label, { confirm = true }) {
            WireIcon(R.drawable.ic_eraser, label, 21, tint)
        }
        DropdownMenu(expanded = confirm, onDismissRequest = { confirm = false },
            offset = DpOffset((-64).dp, 4.dp), shape = RoundedCornerShape(14.dp),
            containerColor = Color.White, border = stroke, shadowElevation = 4.dp) {
            Column(Modifier.padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(stringResource(R.string.clear_draft_question), Modifier.padding(top = 4.dp),
                    fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = Ink)
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.End),
                    verticalAlignment = Alignment.CenterVertically) {
                    TextButton({ confirm = false }) { Text(stringResource(R.string.cancel), color = Muted) }
                    Button({
                        confirm = false
                        clear()
                    }, shape = RoundedCornerShape(10.dp), contentPadding = PaddingValues(horizontal = 16.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Red, contentColor = Color.White)) {
                        Text(stringResource(R.string.clear))
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun Composer(room: Room, draft: Draft, modifier: Modifier, id: String, send: suspend (String, String, String, List<Photo>) -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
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
    var inspect by remember { mutableStateOf(false) }
    val compressJobs = remember { mutableMapOf<String, Job>() }
    DisposableEffect(Unit) {
        onDispose {
            compressJobs.values.toList().forEach { it.cancel() }
            compressJobs.clear()
        }
    }
    val hasCompressing = draft.photos.any { it.compressing }
    val hasDraft = text.isNotEmpty() || draft.photos.isNotEmpty() || draft.comments.isNotEmpty()
    val editing = focused || expanded || hasDraft
    val enabled = !draft.sending && !picking
    val valid = enabled && !hasCompressing && (mention.replace(body, "").isNotBlank() || draft.photos.isNotEmpty() || draft.comments.isNotEmpty())
    if (inspect) NoteList(stringResource(R.string.draft_comments), draft.comments, detach = draft::detach) { inspect = false }
    val active = if (focused && field.selection.collapsed && text != dismissed)
        trigger.find(text.take(field.selection.start)) else null
    val query = active?.groupValues?.get(1).orEmpty()
    val options = (if (members.size > 1) listOf("all") else emptyList()) + members
    val all = stringResource(R.string.everyone)
    val choices = options.filter { menu || it.startsWith(query, true) || (it == "all" && all.startsWith(query, true)) }
    val showMenu = enabled && choices.isNotEmpty() && (menu || (active != null && !mention.matches(active.value)))
    val limitError = pluralStringResource(R.plurals.image_limit, MAX_IMAGES, MAX_IMAGES)
    val readError = stringResource(R.string.read_image)
    fun removeDraftPhoto(photo: Photo) {
        compressJobs.remove(photo.id)?.cancel()
        photo.cleanup()
        draft.photos = draft.photos.filterNot { it.id == photo.id }
    }
    fun add(uris: List<Uri>) {
        if (!enabled || uris.isEmpty()) return
        if (uris.size + draft.photos.size > MAX_IMAGES) {
            error = limitError
            return
        }
        picking = true
        scope.launch {
            try {
                error = ""
                val inspected = uris.map { inspectPickedAttachment(context, it) }
                val added = inspected.map {
                    when (it) {
                        is PickedDraftResult.Ready -> it.photo
                        is PickedDraftResult.NeedsVideoCompression -> it.placeholder
                    }
                }
                draft.photos = draft.photos + added
                for (item in inspected) {
                    if (item is PickedDraftResult.NeedsVideoCompression) {
                        val target = item.placeholder
                        val job = scope.launch {
                            try {
                                val (finalName, compressedFile) = compressPickedVideo(context, item) { pct ->
                                    target.progress = pct
                                }
                                if (draft.photos.any { it.id == target.id }) {
                                    target.name = finalName
                                    target.tempFile = compressedFile
                                    target.progress = 100
                                    target.compressing = false
                                } else {
                                    compressedFile.delete()
                                }
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                target.cleanup()
                                draft.photos = draft.photos.filterNot { it.id == target.id }
                                error = if (e is HubError) e.notice(context) else readError
                            } finally {
                                compressJobs.remove(target.id)
                            }
                        }
                        compressJobs[target.id] = job
                    }
                }
            } catch (e: Exception) { error = if (e is HubError) e.notice(context) else readError }
            finally { picking = false }
        }
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { add(it) }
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
            } catch (e: Exception) { error = e.notice(context) }
            finally { draft.sending = false }
        }
    }
    BackHandler(showMenu || expanded) {
        if (showMenu) { menu = false; dismissed = text }
        else draft.expanded = false
    }
    val tools: @Composable RowScope.() -> Unit = {
        val toolTint = Color(0xFF524D60)
        ToolButton(stringResource(R.string.mention), ::toggleMenu, enabled) { WireIcon(R.drawable.ic_at_sign, stringResource(R.string.mention), 22, toolTint) }
        val canAdd = enabled && draft.photos.size < MAX_IMAGES
        ToolButton(stringResource(R.string.add_photo), { picker.launch(arrayOf("*/*")) }, canAdd) {
            WireIcon(R.drawable.ic_paperclip, stringResource(R.string.add_photo), 21, if (canAdd) toolTint else toolTint.copy(alpha = .4f))
        }
        if (enabled && hasDraft) ClearDraftButton(toolTint) {
            compressJobs.values.toList().forEach { it.cancel() }
            compressJobs.clear()
            context.getSharedPreferences("mentions", 0).edit { remove(id) }
            draft.clear(null)
            menu = false
            inspect = false
            dismissed = null
            error = ""
        }
    }
    Column(modifier.fillMaxWidth().padding(10.dp, 6.dp, 12.dp, 12.dp)) {
        if (error.isNotEmpty()) Text(error, Modifier.clickable { error = "" }.padding(6.dp), maxLines = 3, color = Red)
        if (showMenu) Column(Modifier.fillMaxWidth().padding(bottom = 8.dp).panel(Color.White)
            .heightIn(max = 190.dp).verticalScroll(rememberScrollState())) {
            for (id in choices) Row(Modifier.fillMaxWidth().clickable {
                draft.insert(if (id == "all") all else id, active?.range)
                menu = false
                dismissed = null
                keyboard?.show()
            }.padding(horizontal = 14.dp, vertical = 9.dp), verticalAlignment = Alignment.CenterVertically) {
                if (id == "all") WireIcon(R.drawable.ic_at_sign, size = 26) else Avatar(id, 26)
                Text(label(id), Modifier.padding(horizontal = 8.dp), fontWeight = FontWeight.Bold)
                Text(room.members[id]?.title.orEmpty(), color = Muted, maxLines = 1, overflow = TextOverflow.Ellipsis, fontSize = 12.sp)
            }
        }
        Column(Modifier.fillMaxWidth().then(if (expanded) Modifier.weight(1f) else Modifier).panel(Color.White, 18)
            .contentReceiver { content ->
                val uris = mutableListOf<Uri>()
                val remaining = content.consume { item ->
                    val uri = item.uri
                    if (uri?.scheme == "content") uris.add(uri) else false
                }
                add(uris)
                remaining
            }) {
            if (picking || draft.sending) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (draft.comments.isNotEmpty()) NoteChip(draft.comments.size, enabled) { inspect = true }
            if (draft.photos.isNotEmpty()) Row(
                Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(8.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                draft.photos.forEach { photo -> key(photo.id) {
                    Box {
                        DraftAttachmentTile(photo, Modifier.size(62.dp))
                        Box(Modifier.align(Alignment.TopEnd).size(25.dp).clip(round).background(Ink)
                            .clickable(!draft.sending) { removeDraftPhoto(photo) }, contentAlignment = Alignment.Center) {
                            WireIcon(R.drawable.ic_x, stringResource(R.string.remove_photo), 15, Color.White)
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
                            if (text.isEmpty()) Text(stringResource(R.string.input_hint), color = Muted, lineHeight = 24.sp)
                            inner()
                        }
                    })
                Box(Modifier.align(Alignment.Top)) {
                    ToolButton(if (expanded) stringResource(R.string.shrink_input) else stringResource(R.string.expand_input), {
                        draft.expanded = !expanded
                        draft.focus.requestFocus()
                        keyboard?.show()
                    }) {
                        WireIcon(if (expanded) R.drawable.ic_minimize2 else R.drawable.ic_maximize2,
                            if (expanded) stringResource(R.string.shrink_input) else stringResource(R.string.expand_input), 18, Muted)
                    }
                }
            }
            if (editing) Row(Modifier.fillMaxWidth().background(Color(0xFFF8F7FC)).padding(horizontal = 5.dp, vertical = 2.dp),
                verticalAlignment = Alignment.CenterVertically) {
                tools()
                Spacer(Modifier.weight(1f))
                Box(Modifier.padding(end = 4.dp).size(38.dp).panel(if (valid) Sun else Color(0xFFFFF2BA), 12, valid)
                    .clickable(enabled = valid, onClickLabel = stringResource(R.string.send)) { submit() }, contentAlignment = Alignment.Center) {
                    WireIcon(R.drawable.ic_arrow_up, stringResource(R.string.send), 21, if (valid) Ink else Muted)
                }
            }
        }
    }
}
