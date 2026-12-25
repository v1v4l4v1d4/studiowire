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
        Text("$count 条评论", Modifier.padding(start = 6.dp), fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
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
                    if (text.isEmpty()) Text("输入评论", color = Muted)
                    inner()
                })
            if (error.isNotBlank()) Text(error, color = Red)
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("保存后会附在输入框", fontSize = 12.sp, color = Muted)
                Spacer(Modifier.weight(1f))
                TextButton(close, enabled = !busy) { Text("取消") }
                val valid = text.isNotBlank() && !busy
                Text(if (busy) "保存中…" else "保存评论", fontWeight = FontWeight.Bold, color = if (valid) Ink else Muted,
                    modifier = Modifier.panel(if (valid) Sun else Paper, 12, valid).clickable(valid) {
                        busy = true
                        scope.launch {
                            try { save(text); close() }
                            catch (e: Exception) { error = e.notice() }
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
                placeholder = { Text("搜索原文或评论") }, modifier = Modifier.fillMaxWidth())
            if (error.isNotBlank()) Text(error, color = Red)
            if (shown.isEmpty()) Text("没有匹配的评论", color = Muted)
            LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false)) {
                items(shown, key = { it.id }) { note ->
                    val lines = if (note.line == note.lastLine) note.line.toString() else "${note.line}–${note.lastLine}"
                    Text("${label(note.from)} · 消息 #${note.message} · 第 $lines 行", fontSize = 12.sp,
                        color = Muted, modifier = Modifier.padding(vertical = 7.dp))
                    Quote(note.quote, Int.MAX_VALUE)
                    Text(note.text, Modifier.padding(vertical = 9.dp), fontSize = 16.sp, color = Ink)
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End,
                        verticalAlignment = Alignment.CenterVertically) {
                        if (detach != null) TextButton({
                            detach(note)
                            if (notes.size == 1) close()
                        }) { Text("从本次发送移除") }
                        if (remove != null && draft != null) {
                            if (confirm == note.id) {
                                TextButton({ confirm = null }, enabled = !busy) { Text("取消") }
                                TextButton({
                                    busy = true
                                    scope.launch {
                                        try {
                                            remove(note)
                                            confirm = null
                                            if (notes.size == 1) close()
                                        } catch (e: Exception) { error = e.notice() }
                                        finally { busy = false }
                                    }
                                }, enabled = !busy) { Text("确认删除", color = Red) }
                            } else {
                                if (draft.comments.any { it.id == note.id }) Text("已添加到输入框", color = Muted, fontSize = 12.sp)
                                else TextButton({ draft.attach(note) }) { Text("添加到输入框") }
                                TextButton({ confirm = note.id }) { Text("删除", color = Red) }
                            }
                        }
                    }
                    HorizontalDivider(color = Ink.copy(alpha = .1f))
                }
            }
        } }, confirmButton = { TextButton(close, enabled = !busy) { Text("关闭") } })
}
