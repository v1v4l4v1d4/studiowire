package com.studiowire.app

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

private val NoteGold = Color(0xFFFFF3BD)

@Composable
fun NoteChip(count: Int, enabled: Boolean = true, open: () -> Unit) {
    Row(Modifier.padding(7.dp, 5.dp).panel(NoteGold, 10, false)
        .clickable(enabled = enabled, onClick = open).padding(10.dp, 7.dp),
        verticalAlignment = Alignment.CenterVertically) {
        WireIcon(R.drawable.ic_message_square_text, size = 16)
        Text(pluralStringResource(R.plurals.comment_count, count, count), Modifier.padding(start = 6.dp), fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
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
fun NoteWriter(selection: Passage, close: () -> Unit, save: suspend (String) -> Unit) {
    val context = LocalContext.current
    var text by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val focus = remember { FocusRequester() }
    ModalBottomSheet(onDismissRequest = { if (!busy) close() }, containerColor = Color.White,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).padding(16.dp, 0.dp, 16.dp, 14.dp)) {
            Quote(selection.quote, 3)
            BasicTextField(text, { if (it.length <= 4000) text = it }, readOnly = busy,
                textStyle = TextStyle(color = Ink, fontSize = 16.sp, lineHeight = 23.sp), maxLines = 6,
                modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp).panel(Color.White, 12, false)
                    .padding(12.dp).heightIn(min = 66.dp).focusRequester(focus),
                decorationBox = { inner ->
                    if (text.isEmpty()) Text(stringResource(R.string.write_comment), color = Muted)
                    inner()
                })
            if (error.isNotBlank()) Text(error, color = Red)
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.save_hint), fontSize = 12.sp, color = Muted)
                Spacer(Modifier.weight(1f))
                TextButton(close, enabled = !busy) { Text(stringResource(R.string.cancel)) }
                val valid = text.isNotBlank() && !busy
                Text(if (busy) stringResource(R.string.saving) else stringResource(R.string.save_comment), fontWeight = FontWeight.Bold, color = if (valid) Ink else Muted,
                    modifier = Modifier.panel(if (valid) Sun else Paper, 12, valid).clickable(valid) {
                        busy = true
                        scope.launch {
                            try { save(text); close() }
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
fun NoteList(title: String, notes: List<Note>, detach: ((Note) -> Unit)? = null,
             draft: Draft? = null, remove: (suspend (Note) -> Unit)? = null, close: () -> Unit) {
    val context = LocalContext.current
    var confirm by remember { mutableStateOf<Long?>(null) }
    var error by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val shown = notes.filter { it.quote.contains(query, true) || it.text.contains(query, true) }
    AlertDialog(onDismissRequest = { if (!busy) close() }, containerColor = Color.White,
        title = { Text("$title · ${notes.size}", fontWeight = FontWeight.Bold, fontSize = 18.sp) },
        text = { Column {
            if (notes.size > 3 || query.isNotBlank()) OutlinedTextField(query, { query = it }, singleLine = true,
                placeholder = { Text(stringResource(R.string.search_comments)) }, modifier = Modifier.fillMaxWidth())
            if (error.isNotBlank()) Text(error, color = Red)
            if (shown.isEmpty()) Text(stringResource(R.string.no_comments), color = Muted)
            LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false)) {
                items(shown, key = { it.id }) { note ->
                    val metaText = if (note.targetPath.isNotBlank()) {
                        val fileName = note.targetPath.substringAfterLast('/').substringAfterLast('\\').ifBlank { note.targetPath }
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
                            if (notes.size == 1) close()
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
                                            if (notes.size == 1) close()
                                        } catch (e: Exception) { error = e.notice(context) }
                                        finally { busy = false }
                                    }
                                }, enabled = !busy) { Text(stringResource(R.string.confirm_delete), color = Red) }
                            } else {
                                if (draft.comments.any { it.id == note.id }) Text(stringResource(R.string.attached), color = Muted, fontSize = 12.sp)
                                else TextButton({ draft.attach(note) }) { Text(stringResource(R.string.attach)) }
                                TextButton({ confirm = note.id }) { Text(stringResource(R.string.delete), color = Red) }
                            }
                        }
                    }
                    HorizontalDivider(color = Ink.copy(alpha = .1f))
                }
            }
        } }, confirmButton = { TextButton(close, enabled = !busy) { Text(stringResource(R.string.dismiss)) } })
}
