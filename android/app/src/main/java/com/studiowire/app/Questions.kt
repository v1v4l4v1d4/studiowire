package com.studiowire.app

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

private val Gold = Color(0xFFFFF3C7)
private val Violet = Color(0xFF6C4CBB)
private data class Pick(val choice: Int, val text: String = "")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Questions(room: Room, api: Hub.Api, hidden: Boolean, refresh: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val drafts = remember { mutableStateMapOf<String, List<Pick>>() }
    val submitted = remember { mutableStateListOf<String>() }
    var opened by remember { mutableStateOf<Prompt?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    LaunchedEffect(room.prompts, opened) {
        val ids = room.prompts.map { it.id }
        submitted.retainAll(ids.toSet())
        drafts.keys.toList().filter { it !in ids && it != opened?.id }.forEach { drafts.remove(it) }
    }
    val forms = room.prompts.filter { it.id !in submitted }
    val active = forms.find { it.id == opened?.id }
    val form = active ?: opened ?: forms.firstOrNull() ?: return
    if (hidden) return
    val page = forms.indexOf(form)
    val stale = opened != null && active == null
    val readOnly = form.questions.isEmpty()
    val title = stringResource(when (form.kind) {
        "approval" -> R.string.question_approval
        "desktop" -> R.string.question_desktop
        else -> if (form.blocking) R.string.question_title else R.string.question_soft
    })
    val bg = if (form.blocking) Gold else Rail
    fun show(next: Prompt?) {
        error = ""
        opened = next
    }
    if (opened == null) {
        Row(Modifier.fillMaxWidth().padding(10.dp, 4.dp, 12.dp, 6.dp).panel(bg, 14)
            .clickable { show(form) }.heightIn(min = 46.dp).padding(horizontal = 11.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
            Box(Modifier.rotate(-6f).panel(if (form.blocking) Sun else Color.White, 8, false)
                .size(25.dp), contentAlignment = Alignment.Center) {
                WireIcon(R.drawable.ic_circle_help, size = 17)
            }
            Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis, fontSize = 14.sp, fontWeight = FontWeight.Bold)
                val count = when {
                    forms.size > 1 -> stringResource(R.string.question_many, forms.size)
                    form.questions.size > 1 -> stringResource(R.string.question_count, form.questions.size)
                    else -> ""
                }
                if (count.isNotEmpty()) Text(" · $count", maxLines = 1, color = Muted, fontSize = 12.sp)
            }
            Text(stringResource(if (readOnly) R.string.question_details else R.string.question_action),
                fontSize = 13.sp, fontWeight = FontWeight.Bold)
            WireIcon(R.drawable.ic_chevron_up, size = 15)
        }
        return
    }
    val picks = drafts[form.id] ?: form.questions.map { Pick(if (it.options.isEmpty()) -1 else 0) }
    val answers = form.questions.mapIndexed { i, q -> q.options.getOrNull(picks[i].choice)?.label ?: picks[i].text.trim() }
    val count = answers.count { it.isNotEmpty() }
    val ready = !busy && !stale && !readOnly && count == answers.size
    fun submit(dismiss: Boolean) {
        if (busy || stale || readOnly || (!dismiss && !ready)) return
        busy = true
        error = ""
        scope.launch {
            try {
                api.answer(room.id, form.id, answers, dismiss)
                submitted.add(form.id)
                show(forms.firstOrNull { it.id !in submitted })
            } catch (e: Exception) {
                error = e.notice(context)
            } finally {
                busy = false
                refresh()
            }
        }
    }
    val close = { if (!busy) show(null) }
    ModalBottomSheet(onDismissRequest = close, containerColor = Color.White, dragHandle = null,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().imePadding()) {
            Column(Modifier.fillMaxWidth().background(bg).padding(15.dp, 8.dp, 10.dp, 12.dp)) {
                Box(Modifier.align(Alignment.CenterHorizontally).size(36.dp, 4.dp)
                    .background(Ink.copy(alpha = .25f), CircleShape))
                Row(Modifier.padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(34.dp).background(Color.White, CircleShape)
                        .border(2.dp, if (form.blocking) Color(0xFFE59400) else Violet, CircleShape),
                        contentAlignment = Alignment.Center) {
                        Avatar("codex", 24, shape = CircleShape, borderWidth = 1.2.dp)
                    }
                    Column(Modifier.weight(1f).padding(start = 10.dp)) {
                        Text(title, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                        Text(stringResource(when {
                            stale -> R.string.question_closed
                            readOnly -> R.string.question_private
                            form.blocking -> R.string.question_resume
                            else -> R.string.question_optional
                        }), color = Muted, fontSize = 12.sp, lineHeight = 17.sp)
                    }
                    if (forms.size > 1 && !stale) {
                        IconButton({ show(forms[(page + forms.size - 1) % forms.size]) }, Modifier.size(34.dp), enabled = !busy) {
                            Box(Modifier.rotate(180f)) { WireIcon(R.drawable.ic_chevron_right, stringResource(R.string.question_prev), 17) }
                        }
                        Text("${page + 1}/${forms.size}", fontSize = 12.sp)
                        IconButton({ show(forms[(page + 1) % forms.size]) }, Modifier.size(34.dp), enabled = !busy) {
                            WireIcon(R.drawable.ic_chevron_right, stringResource(R.string.question_next), 17)
                        }
                    }
                    IconButton(close, Modifier.size(36.dp), enabled = !busy) {
                        WireIcon(R.drawable.ic_chevron_down, stringResource(R.string.collapse))
                    }
                }
            }
            key(form.id) {
                Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
                    if (readOnly) Text(stringResource(R.string.question_protected,
                        room.members["codex"]?.title.orEmpty().ifBlank { room.name }), Modifier.padding(vertical = 18.dp))
                    form.questions.forEachIndexed { i, question ->
                        if (i > 0) HorizontalDivider()
                        QuestionField(i, question, picks[i], !busy && !stale) { pick ->
                            drafts[form.id] = picks.toMutableList().also { it[i] = pick }
                        }
                    }
                }
            }
            if (error.isNotEmpty()) Text(error, Modifier.padding(horizontal = 16.dp), color = Red)
            HorizontalDivider()
            Row(Modifier.fillMaxWidth().padding(14.dp, 10.dp, 16.dp, 16.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.End) {
                if (readOnly || stale) {
                    TextButton(close) { Text(stringResource(R.string.dismiss)) }
                } else {
                    Text(stringResource(R.string.question_progress, count, answers.size),
                        Modifier.weight(1f), color = Muted, fontSize = 12.sp)
                    val optional = form.kind == "async"
                    TextButton({ if (optional) submit(true) else close() }, enabled = !busy) {
                        Text(stringResource(if (optional) R.string.question_ignore else R.string.question_later), color = Muted)
                    }
                    Row(Modifier.panel(if (ready) Sun else Paper, 12, ready)
                        .clickable(ready) { submit(false) }.padding(14.dp, 11.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Text(stringResource(if (busy) R.string.saving else R.string.question_submit),
                            fontWeight = FontWeight.Bold, color = if (ready) Ink else Muted, fontSize = 14.sp)
                        Spacer(Modifier.width(7.dp))
                        WireIcon(R.drawable.ic_arrow_right, size = 17)
                    }
                }
            }
        }
    }
}

@Composable
private fun QuestionField(index: Int, q: Question, pick: Pick, enabled: Boolean, change: (Pick) -> Unit) {
    Column(Modifier.padding(vertical = 15.dp)) {
        Row(Modifier.fillMaxWidth().heightIn(min = 34.dp), verticalAlignment = Alignment.CenterVertically) {
            Text((index + 1).toString(), Modifier.background(Rail, RoundedCornerShape(8.dp)).padding(7.dp, 2.dp),
                color = Violet, fontSize = 13.sp, fontWeight = FontWeight.Bold)
            Text(q.title, Modifier.weight(1f).padding(horizontal = 7.dp), fontSize = 15.sp, fontWeight = FontWeight.Bold)
            if (q.custom && q.options.isNotEmpty()) Text(
                stringResource(if (pick.choice < 0) R.string.question_choices else R.string.question_custom),
                Modifier.clickable(enabled) { change(pick.copy(choice = if (pick.choice < 0) 0 else -1)) }
                    .padding(vertical = 8.dp), color = Violet, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        }
        Spacer(Modifier.height(8.dp))
        if (pick.choice < 0) {
            BasicTextField(pick.text, { if (it.length <= 3000) change(pick.copy(text = it)) },
                Modifier.fillMaxWidth().panel(Color.White, 12, false).padding(11.dp).heightIn(min = 52.dp),
                enabled = enabled, maxLines = 5, textStyle = TextStyle(color = Ink, fontSize = 16.sp),
                decorationBox = { inner ->
                    if (pick.text.isEmpty()) Text(stringResource(R.string.question_text), color = Muted)
                    inner()
                })
        } else q.options.indices.chunked(2).forEachIndexed { row, indices ->
            if (row > 0) Spacer(Modifier.height(10.dp))
            Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                for (i in indices) {
                    val option = q.options[i]
                    val checked = pick.choice == i
                    val shape = RoundedCornerShape(13.dp)
                    val card = if (checked) Modifier.panel(Rail, 13) else Modifier.border(1.dp, Color(0xFFD3CEDE), shape)
                    Column(Modifier.weight(1f).fillMaxHeight().then(card).semantics { selected = checked }
                        .clickable(enabled) { change(pick.copy(choice = i)) }.padding(11.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(option.label, Modifier.weight(1f), fontSize = 15.sp, fontWeight = FontWeight.Bold)
                            Box(Modifier.size(17.dp).background(if (checked) Violet else Color.White, CircleShape)
                                .border(1.dp, if (checked) Violet else Color(0xFFBBB4CC), CircleShape),
                                contentAlignment = Alignment.Center) {
                                if (checked) WireIcon(R.drawable.ic_check, size = 13, tint = Color.White)
                            }
                        }
                        if (option.description.isNotBlank()) Text(option.description, Modifier.padding(top = 5.dp),
                            color = Muted, fontSize = 12.sp, lineHeight = 17.sp)
                    }
                }
            }
        }
    }
}
