package com.studiowire.app

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import kotlinx.coroutines.launch

@Composable
fun MemberEditor(api: Hub.Api, old: Room?, rooms: List<Room>, close: () -> Unit, saved: (Room) -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val readOnly = old?.archived == true
    var name by remember { mutableStateOf(old?.name.orEmpty()) }
    var selection by remember { mutableStateOf(old?.members.orEmpty()) }
    var prompt by remember { mutableStateOf("") }
    var catalog by remember { mutableStateOf<List<Catalog>?>(null) }
    var error by remember { mutableStateOf("") }
    var retry by remember { mutableIntStateOf(0) }
    var saving by remember { mutableStateOf(false) }
    var tab by remember { mutableStateOf(old?.members?.keys?.firstOrNull() ?: "codex") }
    val creating = selection.values.any { it.id.isEmpty() }
    val occupied = remember(rooms, tab) {
        rooms.filterNot { it.archived || it.id == old?.id }.mapNotNull { r -> r.members[tab]?.id?.let { it to r.name } }.toMap()
    }
    LaunchedEffect(retry) {
        if (!readOnly) try { error = ""; catalog = api.catalog() } catch (e: Exception) { error = e.notice() }
    }
    Dialog(onDismissRequest = { if (!saving) close() }, properties = DialogProperties(usePlatformDefaultWidth = false,
        decorFitsSystemWindows = false, dismissOnClickOutside = false)) {
        val dialog = LocalView.current.parent as? DialogWindowProvider
        SideEffect {
            dialog?.window?.let { window ->
                WindowCompat.getInsetsController(window, window.decorView).apply {
                    isAppearanceLightStatusBars = true
                    isAppearanceLightNavigationBars = true
                }
            }
        }
        Column(Modifier.screen(Paper).padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(when { old == null -> "创建工作室"; readOnly -> "工作室信息"; else -> "管理工作室" },
                    Modifier.weight(1f), fontSize = 20.sp, fontWeight = FontWeight.Bold)
                IconButton(close, enabled = !saving) { Icon(Icons.Default.Close, "关闭") }
            }
            OutlinedTextField(name, { name = it }, Modifier.fillMaxWidth(), enabled = !saving && !readOnly,
                label = { Text(if (old == null) "工作室名称（可选）" else "工作室名称") }, singleLine = true, shape = round)
            Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                for (id in agents) if (!readOnly || selection.containsKey(id)) {
                    Row(Modifier.panel(if (id == tab) Lilac else Color.White, 12, id == tab)
                        .clickable { tab = id }.padding(horizontal = 9.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Avatar(id, 20)
                        Text(label(id), Modifier.padding(start = 4.dp), fontWeight = FontWeight.Bold, fontSize = 13.sp)
                        if (id in selection) Icon(Icons.Default.Check, "已选择", Modifier.size(16.dp), tint = Green)
                    }
                }
            }
            selection[tab]?.let { s ->
                Row(Modifier.fillMaxWidth().panel(Color.White, 14, false).padding(start = 10.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f).clickable(enabled = s.id.isNotBlank()) { context.copy(s.id) }.padding(vertical = 9.dp)) {
                        Text(s.project + " · " + s.title, fontWeight = FontWeight.Bold, maxLines = 2,
                            overflow = TextOverflow.Ellipsis, fontSize = 14.sp)
                        Text(s.path, fontSize = 12.sp, color = Muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (s.id.isNotBlank()) Text(s.id, fontSize = 11.sp, color = Green)
                    }
                    if (!readOnly) IconButton({ selection = selection - tab }, enabled = !saving) {
                        Icon(Icons.Default.Close, "移除 " + label(tab))
                    }
                }
            }
            if (error.isNotEmpty()) Row(verticalAlignment = Alignment.CenterVertically) {
                Text(error, Modifier.weight(1f), color = Red, maxLines = 4)
                if (catalog == null) TextButton({ retry++ }) { Text("重试") }
            }
            val agent = catalog?.find { it.id == tab }
            Box(Modifier.weight(1f)) {
                when {
                    readOnly -> Text("已归档 · 点会话 ID 可复制", color = Muted)
                    catalog == null && error.isEmpty() -> LinearProgressIndicator(Modifier.fillMaxWidth())
                    catalog == null -> Unit
                    agent == null || !agent.available -> Text(agent?.error?.takeIf { it.isNotEmpty() }
                        ?: "当前节点未连接 " + label(tab), color = Muted)
                    else -> key(tab) {
                        Picker(agent, selection[tab], occupied) { if (!saving) selection = selection + (tab to it) }
                    }
                }
            }
            if (creating) OutlinedTextField(prompt, { prompt = it }, Modifier.fillMaxWidth(), enabled = !saving,
                maxLines = 3, shape = round, label = { Text("新对话的初始提示（可选）") })
            if (!readOnly) Button({
                saving = true
                scope.launch {
                    try {
                        saved(api.save(old, name, selection, if (creating) prompt else ""))
                    } catch (e: Exception) { error = e.notice() } finally { saving = false }
                }
            }, enabled = !saving && selection.isNotEmpty() && (old == null || name.isNotBlank()),
                modifier = Modifier.fillMaxWidth().padding(bottom = 10.dp).height(48.dp), shape = round, border = stroke,
                colors = ButtonDefaults.buttonColors(containerColor = Sun, contentColor = Ink)) {
                Text(when { saving -> "正在保存…"; old == null -> "创建工作室"; else -> "保存修改" }, fontWeight = FontWeight.Bold)
            }
        }
    }
}

@Composable
private fun Picker(agent: Catalog, selected: Session?, occupied: Map<String, String>, pick: (Session) -> Unit) {
    var search by remember { mutableStateOf("") }
    var expanded by remember { mutableStateOf(setOf<String>()) }
    val query = search.trim()
    val projects = remember(agent, query) {
        agent.projects.mapNotNull { p ->
            if (!agent.canCreate && p.sessions.isEmpty()) return@mapNotNull null
            if (query.isEmpty() || p.name.contains(query, true) || p.path.contains(query, true)) p
            else p.copy(sessions = p.sessions.filter { it.title.contains(query, true) || it.id.contains(query, true) })
                .takeIf { it.sessions.isNotEmpty() }
        }
    }
    Column {
        OutlinedTextField(search, { search = it; expanded = emptySet() }, Modifier.fillMaxWidth(), shape = round,
            singleLine = true, leadingIcon = { Icon(Icons.Default.Search, null) },
            placeholder = { Text("搜索项目、会话或 ID") })
        if (projects.isEmpty()) Text("没有匹配的项目或会话", Modifier.padding(12.dp), color = Muted)
        LazyColumn(Modifier.fillMaxSize()) {
            for (p in projects) {
                val open = (p.id in expanded) != query.isNotEmpty()
                item {
                    Row(Modifier.fillMaxWidth().clickable {
                        expanded = if (p.id in expanded) expanded - p.id else expanded + p.id
                    }.padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(if (open) Icons.Default.KeyboardArrowDown else Icons.AutoMirrored.Filled.KeyboardArrowRight, if (open) "收起" else "展开",
                            Modifier.size(19.dp))
                        Column(Modifier.weight(1f).padding(horizontal = 6.dp)) {
                            Text(p.name, fontWeight = FontWeight.Bold)
                            Text(p.path, fontSize = 12.sp, color = Muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        Text(p.sessions.count { it.id !in occupied }.toString(), color = Muted)
                    }
                }
                if (open) {
                    if (agent.canCreate) item {
                        Text("＋  在此项目新建对话", Modifier.fillMaxWidth().clip(round).background(Mint)
                            .clickable { pick(Session("", p.name, p.path, "新对话", p.id)) }.padding(14.dp),
                            fontSize = 14.sp, fontWeight = FontWeight.Bold)
                    }
                    items(p.sessions) { s ->
                        val locked = occupied[s.id]
                        Column(Modifier.fillMaxWidth().clip(round).background(if (s.id == selected?.id) Lilac else Color.White)
                            .clickable(enabled = locked == null) { pick(s) }.padding(12.dp)) {
                            Text(s.title.ifBlank { "未命名对话" }, maxLines = 2, overflow = TextOverflow.Ellipsis,
                                fontSize = 14.sp, color = if (locked != null) Muted else Ink)
                            Text(locked?.let { "已绑定 · $it" } ?: s.id, fontSize = 11.sp, color = Muted)
                        }
                        Spacer(Modifier.height(4.dp))
                    }
                }
            }
        }
    }
}
