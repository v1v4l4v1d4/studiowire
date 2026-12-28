package com.studiowire.app

import androidx.annotation.DrawableRes
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private val NoteGold = Color(0xFFFFF3BD)

data class InspectorMenuAction(
    @param:DrawableRes val icon: Int,
    val label: String,
    val enabled: Boolean = true,
    val onClick: () -> Unit,
)

private fun middleTruncateToPx(
    raw: String,
    availPx: Int,
    measurer: TextMeasurer,
    style: TextStyle,
): String {
    if (raw.isEmpty() || availPx <= 24) return raw
    fun fits(candidate: String): Boolean =
        measurer.measure(AnnotatedString(candidate), style = style, maxLines = 1, softWrap = false).size.width <= availPx
    if (fits(raw)) return raw
    val cps = raw.codePoints().toArray()
    if (cps.size <= 5) return raw
    fun sliceCps(start: Int, count: Int) = String(cps, start, count)
    var lo = 2
    var hi = cps.size - 1
    var best = sliceCps(0, 1) + "…" + sliceCps(cps.size - 1, 1)
    while (lo <= hi) {
        val mid = (lo + hi) ushr 1
        val headLen = ((mid * 56 + 99) / 100).coerceAtLeast(1)
        val tailLen = (mid - headLen).coerceAtLeast(1)
        val candidate = sliceCps(0, headLen) + "…" + sliceCps(cps.size - tailLen, tailLen)
        if (fits(candidate)) {
            best = candidate
            lo = mid + 1
        } else {
            hi = mid - 1
        }
    }
    return best
}

@Composable
fun InspectorHeader(
    title: String,
    preferMiddle: Boolean = false,
    infoAddress: String,
    infoCopyValue: String = infoAddress,
    infoMeta: String = "",
    infoEnabled: Boolean = true,
    infoOpen: Boolean,
    onToggleInfo: () -> Unit,
    onCloseInfo: () -> Unit,
    menuItems: List<InspectorMenuAction> = emptyList(),
    reserveMenuSlot: Boolean = false,
    menuEnabled: Boolean = true,
    onBack: (() -> Unit)? = null,
    closeDescription: String = stringResource(R.string.dismiss),
    onClose: () -> Unit,
) {
    val context = LocalContext.current
    val density = LocalDensity.current
    val measurer = rememberTextMeasurer()
    val titleStyle = TextStyle(
        color = Ink,
        fontSize = 16.sp,
        fontWeight = FontWeight.Bold,
        letterSpacing = (-0.2).sp,
    )
    var menuOpen by remember { mutableStateOf(false) }
    var copied by remember(infoAddress, infoOpen) { mutableStateOf(false) }

    LaunchedEffect(copied) {
        if (copied) {
            delay(1400)
            copied = false
        }
    }
    LaunchedEffect(infoEnabled) {
        if (!infoEnabled && infoOpen) onCloseInfo()
    }

    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = 48.dp)
            .padding(start = if (onBack != null) 4.dp else 14.dp, end = 4.dp, top = 2.dp, bottom = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (onBack != null) {
            IconButton(onBack) {
                WireIcon(R.drawable.ic_arrow_left, stringResource(R.string.back))
            }
        }
        // Lead slot enforces a hard >= 24.dp minimum safety gap before right-side actions.
        BoxWithConstraints(Modifier.weight(1f).padding(end = 24.dp)) {
            val infoReservePx = with(density) { 33.dp.roundToPx() }
            val availPx = (constraints.maxWidth - infoReservePx).coerceAtLeast(24)
            val fittedTitle = remember(title, preferMiddle, availPx) {
                if (preferMiddle) middleTruncateToPx(title, availPx, measurer, titleStyle) else title
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Text(
                    text = fittedTitle,
                    modifier = Modifier.weight(1f, fill = false).testTag("inspector-header-title"),
                    style = titleStyle,
                    maxLines = 1,
                    softWrap = false,
                    overflow = TextOverflow.Ellipsis,
                )
                Box {
                    val infoDesc = stringResource(R.string.item_info)
                    Box(
                        Modifier.size(28.dp)
                            .clip(CircleShape)
                            .background(if (infoEnabled && infoOpen) Color(0xFFF0ECF9) else Color.Transparent)
                            .clickable(enabled = infoEnabled) {
                                menuOpen = false
                                onToggleInfo()
                            }
                            .semantics {
                                role = Role.Button
                                contentDescription = infoDesc
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        WireIcon(
                            R.drawable.ic_info,
                            null,
                            size = 16,
                            tint = when {
                                !infoEnabled -> Muted.copy(alpha = 0.42f)
                                infoOpen -> Ink
                                else -> Muted
                            },
                        )
                    }
                    DropdownMenu(
                        expanded = infoEnabled && infoOpen,
                        onDismissRequest = onCloseInfo,
                        offset = DpOffset(0.dp, 4.dp),
                        shape = RoundedCornerShape(13.dp),
                        containerColor = Color.White,
                        border = stroke,
                    ) {
                        Column(
                            Modifier.widthIn(min = 228.dp, max = 304.dp)
                                .padding(horizontal = 12.dp, vertical = 6.dp),
                            verticalArrangement = Arrangement.spacedBy(7.dp),
                        ) {
                            Box(
                                Modifier.fillMaxWidth()
                                    .clip(RoundedCornerShape(8.dp))
                                    .background(Color(0xFFF6F4EE))
                                    .border(1.dp, Color(0xFFCCC6B9), RoundedCornerShape(8.dp))
                                    .clickable {
                                        context.copy(infoCopyValue)
                                        copied = true
                                    }
                                    .padding(horizontal = 9.dp, vertical = 7.dp),
                            ) {
                                Text(
                                    infoAddress,
                                    color = Ink,
                                    fontSize = 11.5.sp,
                                    lineHeight = 16.sp,
                                    fontFamily = FontFamily.Monospace,
                                )
                            }
                            Row(
                                Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    infoMeta,
                                    color = Muted,
                                    fontSize = 11.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f, fill = false).padding(end = 8.dp),
                                )
                                Text(
                                    if (copied) stringResource(R.string.copied_check) else stringResource(R.string.tap_to_copy),
                                    color = if (copied) Green else Muted,
                                    fontSize = 11.sp,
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

        val showMenuSlot = reserveMenuSlot || menuItems.isNotEmpty()
        val canOpenMenu = menuEnabled && menuItems.isNotEmpty()
        LaunchedEffect(canOpenMenu) {
            if (!canOpenMenu && menuOpen) menuOpen = false
        }
        if (showMenuSlot) {
            Box {
                IconButton(
                    onClick = {
                        if (infoOpen) onCloseInfo()
                        menuOpen = !menuOpen
                    },
                    enabled = canOpenMenu,
                ) {
                    WireIcon(
                        R.drawable.ic_ellipsis,
                        stringResource(R.string.viewer_more_actions),
                        size = 19,
                        tint = if (canOpenMenu) Ink else Muted.copy(alpha = 0.42f),
                    )
                }
                DropdownMenu(
                    expanded = canOpenMenu && menuOpen,
                    onDismissRequest = { menuOpen = false },
                    offset = DpOffset(0.dp, 4.dp),
                    shape = RoundedCornerShape(13.dp),
                    containerColor = Color.White,
                    border = stroke,
                ) {
                    Column(Modifier.width(IntrinsicSize.Max)) {
                        for (item in menuItems) {
                            Row(
                                Modifier.fillMaxWidth()
                                    .clickable(enabled = item.enabled) {
                                        menuOpen = false
                                        item.onClick()
                                    }
                                    .padding(horizontal = 12.dp, vertical = 9.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Box(Modifier.size(18.dp), contentAlignment = Alignment.Center) {
                                    WireIcon(item.icon, null, size = 16, tint = if (item.enabled) Ink else Muted)
                                }
                                Spacer(Modifier.width(9.dp))
                                Text(
                                    item.label,
                                    color = if (item.enabled) Ink else Muted,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    textAlign = TextAlign.Start,
                                    maxLines = 1,
                                    softWrap = false,
                                )
                            }
                        }
                    }
                }
            }
        }
        IconButton(onClose) {
            WireIcon(R.drawable.ic_x, closeDescription)
        }
    }
}

@Composable
fun InspectorFloatDock(
    modifier: Modifier = Modifier,
    canSelectRegion: Boolean = false,
    regionActive: Boolean = false,
    onToggleRegion: () -> Unit = {},
    showComment: Boolean = false,
    commentCount: Int = 0,
    onOpenComments: () -> Unit = {},
) {
    if (!canSelectRegion && !showComment) return
    val selectDesc = stringResource(R.string.artifact_select_region)
    val commentDesc = if (commentCount > 0) {
        pluralStringResource(R.plurals.comment_count, commentCount, commentCount)
    } else {
        stringResource(R.string.comment)
    }
    Box(modifier) {
        Column(
            Modifier
                .width(44.dp)
                .defaultMinSize(minHeight = 44.dp)
                .panel(Color.White.copy(alpha = 0.94f), radius = 999, shadow = true)
                .padding(vertical = 5.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(3.dp, Alignment.CenterVertically),
        ) {
            if (canSelectRegion) {
                Box(
                    Modifier.size(34.dp)
                        .clip(CircleShape)
                        .background(if (regionActive) Lilac else Color.Transparent)
                        .clickable(onClick = onToggleRegion)
                        .semantics {
                            role = Role.Button
                            contentDescription = selectDesc
                            selected = regionActive
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    WireIcon(R.drawable.ic_square_dashed_mouse_pointer, null, size = 18, tint = Ink)
                }
            }
            if (canSelectRegion && showComment) {
                Spacer(Modifier.width(20.dp).height(1.dp).background(Ink.copy(alpha = 0.14f)))
            }
            if (showComment) {
                Box(
                    Modifier.size(34.dp)
                        .clip(CircleShape)
                        .clickable(onClick = onOpenComments)
                        .semantics {
                            role = Role.Button
                            contentDescription = commentDesc
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    WireIcon(R.drawable.ic_message_square_text, null, size = 17, tint = Ink)
                }
            }
        }
        if (showComment && commentCount > 0) {
            val countLabel = if (commentCount > 99) "99+" else commentCount.toString()
            // Sibling outside `.panel(...)`'s clip shape so the circular badge floats cleanly on the outer top-right shoulder.
            Box(
                Modifier.align(Alignment.BottomCenter)
                    .padding(bottom = 5.dp)
                    .size(34.dp),
            ) {
                Box(
                    Modifier.align(Alignment.TopEnd)
                        .offset(x = 7.dp, y = (-6).dp)
                        .defaultMinSize(minWidth = 19.dp, minHeight = 19.dp)
                        .height(19.dp)
                        .clip(CircleShape)
                        .background(Sun)
                        .border(1.4.dp, Ink, CircleShape)
                        .clickable(onClick = onOpenComments)
                        .padding(horizontal = if (countLabel.length > 1) 4.5.dp else 0.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = countLabel,
                        style = TextStyle(
                            color = Ink,
                            fontSize = 10.5.sp,
                            lineHeight = 10.5.sp,
                            fontWeight = FontWeight.ExtraBold,
                            textAlign = TextAlign.Center,
                            platformStyle = PlatformTextStyle(includeFontPadding = false),
                            lineHeightStyle = LineHeightStyle(
                                alignment = LineHeightStyle.Alignment.Center,
                                trim = LineHeightStyle.Trim.Both,
                            ),
                        ),
                        maxLines = 1,
                        softWrap = false,
                    )
                }
            }
        }
    }
}

@Composable
fun NoteChip(
    count: Int,
    enabled: Boolean = true,
    modifier: Modifier = Modifier.padding(7.dp, 5.dp),
    open: () -> Unit,
) {
    Row(modifier.panel(NoteGold, 10, false)
        .clickable(enabled = enabled, onClick = open).padding(10.dp, 7.dp),
        verticalAlignment = Alignment.CenterVertically) {
        WireIcon(R.drawable.ic_message_square_text, size = 16)
        Text(pluralStringResource(R.plurals.comment_count, count, count), Modifier.padding(start = 6.dp),
            fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, softWrap = false)
    }
}

@Composable
private fun Quote(text: String, lines: Int) {
    Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min).background(NoteGold)) {
        Spacer(Modifier.width(3.dp).fillMaxHeight().background(Color(0xFFE6AC11)))
        Text(text, Modifier.padding(9.dp, 6.dp), color = Color(0xFF615129), fontSize = 14.sp,
            lineHeight = 20.sp, maxLines = lines, overflow = TextOverflow.Ellipsis)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NoteWriter(selection: Passage, close: () -> Unit, initialText: String = "", save: suspend (String) -> Unit) {
    val context = LocalContext.current
    var field by remember(initialText) {
        mutableStateOf(TextFieldValue(initialText, selection = TextRange(initialText.length)))
    }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val focus = remember { FocusRequester() }
    ModalBottomSheet(onDismissRequest = { if (!busy) close() }, containerColor = Color.White,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).padding(16.dp, 0.dp, 16.dp, 14.dp)) {
            Quote(selection.quote, 3)
            BasicTextField(field, { if (it.text.length <= 4000) field = it }, readOnly = busy,
                textStyle = TextStyle(color = Ink, fontSize = 16.sp, lineHeight = 23.sp), maxLines = 6,
                modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp).panel(Color.White, 12, false)
                    .padding(12.dp).heightIn(min = 66.dp).focusRequester(focus),
                decorationBox = { inner ->
                    if (field.text.isEmpty()) Text(stringResource(R.string.write_comment), color = Muted)
                    inner()
                })
            if (error.isNotBlank()) Text(error, color = Red)
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.save_hint), fontSize = 12.sp, color = Muted)
                Spacer(Modifier.weight(1f))
                TextButton(close, enabled = !busy) { Text(stringResource(R.string.cancel)) }
                val valid = field.text.isNotBlank() && !busy
                Text(if (busy) stringResource(R.string.saving) else stringResource(R.string.save_comment), fontWeight = FontWeight.Bold, color = if (valid) Ink else Muted,
                    modifier = Modifier.panel(if (valid) Sun else Paper, 12, valid).clickable(valid) {
                        busy = true
                        scope.launch {
                            try { save(field.text); close() }
                            catch (e: Exception) { error = e.notice(context) }
                            finally { busy = false }
                        }
                    }.padding(14.dp, 10.dp))
            }
        }
        LaunchedEffect(Unit) { focus.requestFocus() }
    }
}

@Composable
fun NoteList(
    title: String,
    notes: List<Note>,
    detach: ((Note) -> Unit)? = null,
    draft: Draft? = null,
    edit: ((Note) -> Unit)? = null,
    remove: (suspend (Note) -> Unit)? = null,
    directPlaceholder: String? = null,
    onAddDirect: (suspend (String) -> Unit)? = null,
    close: () -> Unit,
) {
    val context = LocalContext.current
    var confirm by remember { mutableStateOf<Long?>(null) }
    var error by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    var directField by remember { mutableStateOf(TextFieldValue("")) }
    var directBusy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val shown = notes.filter { it.quote.contains(query, true) || it.text.contains(query, true) }
    AlertDialog(onDismissRequest = { if (!busy && !directBusy) close() }, containerColor = Color.White,
        title = { Text("$title · ${notes.size}", fontWeight = FontWeight.Bold, fontSize = 18.sp) },
        text = { Column {
            if (notes.size > 3 || query.isNotBlank()) OutlinedTextField(query, { query = it }, singleLine = true,
                placeholder = { Text(stringResource(R.string.search_comments)) }, modifier = Modifier.fillMaxWidth())
            if (error.isNotBlank()) Text(error, color = Red)
            if (shown.isEmpty()) {
                Text(
                    stringResource(if (query.isNotBlank()) R.string.no_comments else R.string.no_comments_yet),
                    color = Muted,
                    modifier = Modifier.padding(vertical = 6.dp),
                )
            }
            LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false)) {
                items(shown, key = { it.id }) { note ->
                    val metaText = if (note.targetPath.isNotBlank()) {
                        val fileName = if (note.targetKind == "url" || note.targetPath.startsWith("http://", true) || note.targetPath.startsWith("https://", true)) {
                            note.targetPath.removePrefix("http://").removePrefix("https://").trimEnd('/')
                        } else {
                            note.targetPath.substringAfterLast('/').substringAfterLast('\\').ifBlank { note.targetPath }
                        }
                        if (note.line > 0) {
                            val lines = if (note.lastLine > note.line) "${note.line}–${note.lastLine}" else note.line.toString()
                            stringResource(R.string.file_line_info, fileName, label(note.from), lines, note.message)
                        } else {
                            stringResource(R.string.file_kind_info, fileName, label(note.from), note.targetKind.ifBlank { "file" }, note.message)
                        }
                    } else {
                        val lines = if (note.line == note.lastLine) note.line.toString() else "${note.line}–${note.lastLine}"
                        stringResource(if (note.line == note.lastLine) R.string.line_info else R.string.lines_info,
                            label(note.from), note.message, lines)
                    }
                    Text(metaText, fontSize = 12.sp,
                        color = Muted, modifier = Modifier.padding(vertical = 7.dp))
                    Quote(note.quote, Int.MAX_VALUE)
                    Text(note.text, Modifier.padding(vertical = 9.dp), fontSize = 16.sp, color = Ink)
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End,
                        verticalAlignment = Alignment.CenterVertically) {
                        if (detach != null) TextButton({
                            detach(note)
                            if (notes.size == 1 && onAddDirect == null) close()
                        }) { Text(stringResource(R.string.detach)) }
                        if (remove != null && draft != null) {
                            if (confirm == note.id) {
                                TextButton({ confirm = null }, enabled = !busy) { Text(stringResource(R.string.cancel)) }
                                TextButton({
                                    busy = true
                                    scope.launch {
                                        try {
                                            remove(note)
                                            confirm = null
                                            if (notes.size == 1 && onAddDirect == null) close()
                                        } catch (e: Exception) { error = e.notice(context) }
                                        finally { busy = false }
                                    }
                                }, enabled = !busy) { Text(stringResource(R.string.confirm_delete), color = Red) }
                            } else {
                                if (draft.comments.any { it.id == note.id }) Text(stringResource(R.string.attached), color = Muted, fontSize = 12.sp)
                                else TextButton({ draft.attach(note) }) { Text(stringResource(R.string.attach)) }
                                if (edit != null) {
                                    IconButton({ close(); edit(note) }) {
                                        WireIcon(R.drawable.ic_pencil, stringResource(R.string.edit_comment), 16, Ink)
                                    }
                                }
                                IconButton({ confirm = note.id }) {
                                    WireIcon(R.drawable.ic_trash2, stringResource(R.string.delete), 16, Red)
                                }
                            }
                        }
                    }
                    HorizontalDivider(color = Ink.copy(alpha = .1f))
                }
            }
            if (directPlaceholder != null && onAddDirect != null) {
                Column(
                    Modifier.fillMaxWidth().padding(top = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    BasicTextField(
                        value = directField,
                        onValueChange = { if (it.text.length <= 4000) directField = it },
                        readOnly = directBusy,
                        textStyle = TextStyle(color = Ink, fontSize = 15.sp, lineHeight = 21.sp),
                        maxLines = 4,
                        modifier = Modifier.fillMaxWidth()
                            .clip(RoundedCornerShape(11.dp))
                            .background(Color(0xFFFAF9FD))
                            .border(1.2.dp, Color(0xFFCFC9DA), RoundedCornerShape(11.dp))
                            .padding(10.dp)
                            .heightIn(min = 52.dp),
                        decorationBox = { inner ->
                            if (directField.text.isEmpty()) Text(directPlaceholder, color = Muted, fontSize = 14.sp)
                            inner()
                        },
                    )
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                        val valid = directField.text.isNotBlank() && !directBusy
                        Text(
                            if (directBusy) stringResource(R.string.saving) else stringResource(R.string.add_comment),
                            fontWeight = FontWeight.Bold,
                            fontSize = 13.sp,
                            color = if (valid) Ink else Muted,
                            modifier = Modifier.panel(if (valid) Sun else Paper, 10, valid)
                                .clickable(valid) {
                                    val submitted = directField.text.trim()
                                    if (submitted.isEmpty()) return@clickable
                                    directBusy = true
                                    error = ""
                                    scope.launch {
                                        try {
                                            onAddDirect(submitted)
                                            directField = TextFieldValue("")
                                        } catch (e: Exception) {
                                            error = e.notice(context)
                                        } finally {
                                            directBusy = false
                                        }
                                    }
                                }
                                .padding(horizontal = 13.dp, vertical = 8.dp),
                        )
                    }
                }
            }
        } }, confirmButton = { TextButton(close, enabled = !busy && !directBusy) { Text(stringResource(R.string.dismiss)) } })
}
