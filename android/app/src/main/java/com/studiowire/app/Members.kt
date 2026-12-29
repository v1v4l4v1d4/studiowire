package com.studiowire.app

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import kotlin.math.ceil
import kotlinx.coroutines.launch

@Composable
fun MemberEditor(api: Hub.Api, old: Room?, rooms: List<Room>, close: () -> Unit,
                 onPinsChanged: (Room) -> Unit, openPin: (Pin) -> Unit,
                 onArchive: (() -> Unit)? = null, saved: (Room) -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val current = rooms.firstOrNull { it.id == old?.id } ?: old
    val readOnly = current?.archived == true
    var pinsTab by remember { mutableStateOf(false) }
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
        if (!readOnly) try { error = ""; catalog = api.catalog() } catch (e: Exception) { error = e.notice(context) }
    }
    fun saveRoom() {
        saving = true
        scope.launch {
            try {
                saved(api.save(old, name, selection, if (creating) prompt else ""))
            } catch (e: Exception) { error = e.notice(context) } finally { saving = false }
        }
    }
    FullscreenDialog(close, enabled = !saving) {
        Column(Modifier.screen(Paper).padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(name, { name = it }, Modifier.weight(1f), enabled = !saving && !readOnly,
                    label = { Text(if (old == null) stringResource(R.string.optional_name) else stringResource(R.string.studio_name)) },
                    singleLine = true, shape = round)
                IconButton(close, enabled = !saving, modifier = Modifier.padding(top = 6.dp)) {
                    WireIcon(R.drawable.ic_x, stringResource(R.string.dismiss))
                }
            }
            MemberPanel(current, pinsTab, !saving, { pinsTab = it }) {
                if (current != null && pinsTab) {
                    ManagePins(current, saving, openPin, Modifier.weight(1f)) { mutation ->
                        if (!saving && !readOnly) {
                            saving = true
                            scope.launch {
                                try {
                                    val result = when (mutation) {
                                        is PinEdit.Remove -> api.deletePin(current.id, mutation.id)
                                        is PinEdit.Reorder -> api.reorderPins(current.id, mutation.ids)
                                    }
                                    onPinsChanged(result)
                                } catch (e: Exception) {
                                    android.widget.Toast.makeText(context, e.notice(context), android.widget.Toast.LENGTH_SHORT).show()
                                } finally {
                                    saving = false
                                }
                            }
                        }
                    }
                    return@MemberPanel
                }
                Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (id in agents) if (!readOnly || selection.containsKey(id)) {
                        Row(Modifier.panel(if (id == tab) Lilac else Color.White, 12, id == tab)
                            .clickable { tab = id }.padding(horizontal = 9.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically) {
                            Avatar(id, 20)
                            Text(label(id), Modifier.padding(start = 4.dp), fontWeight = FontWeight.Bold, fontSize = 13.sp)
                            if (id in selection) WireIcon(R.drawable.ic_check, stringResource(R.string.session_selected), 16, Green)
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
                            WireIcon(R.drawable.ic_x, stringResource(R.string.remove_named, label(tab)))
                        }
                    }
                }
                if (error.isNotEmpty()) Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(error, Modifier.weight(1f), color = Red, maxLines = 4)
                    if (catalog == null) TextButton({ retry++ }) { Text(stringResource(R.string.retry)) }
                }
                val agent = catalog?.find { it.id == tab }
                Box(Modifier.weight(1f)) {
                    when {
                        readOnly -> Text(stringResource(R.string.archived_id), color = Muted)
                        catalog == null && error.isEmpty() -> LinearProgressIndicator(Modifier.fillMaxWidth())
                        catalog == null -> Unit
                        agent == null || !agent.available -> Text(agent?.error?.takeIf { it.isNotEmpty() }
                            ?: stringResource(R.string.not_connected, label(tab)), color = Muted)
                        else -> key(tab) {
                            Picker(agent, selection[tab], occupied) { if (!saving) selection = selection + (tab to it) }
                        }
                    }
                }
                if (creating) OutlinedTextField(prompt, { prompt = it }, Modifier.fillMaxWidth(), enabled = !saving,
                    maxLines = 3, shape = round, label = { Text(stringResource(R.string.initial_mobile)) })
            }
            if (old == null) {
                Button({ saveRoom() }, enabled = !saving && selection.isNotEmpty(),
                    modifier = Modifier.fillMaxWidth().padding(bottom = 10.dp).height(48.dp), shape = round, border = stroke,
                    colors = ButtonDefaults.buttonColors(containerColor = Sun, contentColor = Ink)) {
                    Text(if (saving) stringResource(R.string.saving_changes) else stringResource(R.string.create_studio), fontWeight = FontWeight.Bold)
                }
            } else Row(Modifier.fillMaxWidth().padding(bottom = 10.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (onArchive != null) {
                    val danger = readOnly
                    val tint = if (danger) Red else Muted
                    TextButton({ onArchive() }, enabled = !saving,
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 10.dp),
                        colors = ButtonDefaults.textButtonColors(contentColor = tint)) {
                        WireIcon(if (danger) R.drawable.ic_trash2 else R.drawable.ic_archive, null, 18, tint)
                        Text(stringResource(if (danger) R.string.delete_forever else R.string.archive_studio),
                            Modifier.padding(start = 6.dp), fontWeight = FontWeight.SemiBold, maxLines = 1)
                    }
                }
                if (!readOnly) Button({ saveRoom() }, enabled = !saving && selection.isNotEmpty() && name.isNotBlank(),
                    modifier = Modifier.weight(1f).height(48.dp), shape = round, border = stroke,
                    colors = ButtonDefaults.buttonColors(containerColor = Sun, contentColor = Ink),
                    contentPadding = PaddingValues(horizontal = 14.dp)) {
                    Text(if (saving) stringResource(R.string.saving_changes) else stringResource(R.string.save_changes),
                        fontWeight = FontWeight.Bold, maxLines = 1)
                }
            }
        }
    }
}

@Composable
private fun ColumnScope.MemberPanel(
    room: Room?, pinsTab: Boolean, enabled: Boolean, select: (Boolean) -> Unit,
    content: @Composable ColumnScope.() -> Unit,
) {
    if (room == null) {
        content()
        return
    }

    // Share one stroke between adjacent tabs and the panel, including at fractional densities.
    val seam = with(LocalDensity.current) { ceil(stroke.width.toPx()).toDp() }
    val tab = RoundedCornerShape(topStart = 10.dp, topEnd = 10.dp)
    val innerTab = RoundedCornerShape(topStart = 10.dp - seam, topEnd = 10.dp - seam)
    val panel = RoundedCornerShape(topStart = 0.dp, topEnd = 14.dp, bottomEnd = 14.dp, bottomStart = 14.dp)
    val count = room.pins.size
    val pinLabel = stringResource(R.string.pin) + if (count > 0) " ($count)" else ""
    Column(Modifier.fillMaxWidth().weight(1f).padding(bottom = 10.dp),
        verticalArrangement = Arrangement.spacedBy(-seam)) {
        Row(Modifier.zIndex(1f).fillMaxWidth().padding(end = 16.dp).selectableGroup(),
            horizontalArrangement = Arrangement.spacedBy(-seam)) {
            listOf(stringResource(R.string.agent_members), pinLabel).forEachIndexed { index, title ->
                val selected = pinsTab == (index == 1)
                Box(Modifier.weight(1f, fill = false).widthIn(min = 96.dp).height(44.dp)
                    .clip(tab).background(Ink)
                    .padding(start = seam, top = seam, end = seam, bottom = if (selected) 0.dp else seam)
                    .clip(innerTab).background(if (selected) Color.White else Color(0xFFF1EFF7))
                    .selectable(selected, enabled = enabled, role = Role.Tab) { select(index == 1) }
                    .padding(horizontal = 16.dp).padding(bottom = if (selected) seam else 0.dp),
                    contentAlignment = Alignment.Center) {
                    Text(title, fontSize = 14.sp, color = if (selected) Ink else Muted,
                        maxLines = 1, overflow = TextOverflow.Ellipsis,
                        fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium)
                }
            }
        }
        Column(Modifier.weight(1f).fillMaxWidth().clip(panel).background(Color.White)
            .border(stroke, panel).padding(10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp), content = content)
    }
}

@Composable
private fun Picker(agent: Catalog, selected: Session?, occupied: Map<String, String>, pick: (Session) -> Unit) {
    val newTitle = stringResource(R.string.new_conversation)
    var search by remember { mutableStateOf("") }
    var expanded by remember { mutableStateOf(setOf<String>()) }
    val query = search.trim()
    val projects = remember(agent, query) {
        agent.projects.mapNotNull { p ->
            if ((!agent.canCreate || p.existingOnly) && p.sessions.isEmpty()) return@mapNotNull null
            if (query.isEmpty() || p.name.contains(query, true) || p.path.contains(query, true)) p
            else p.copy(sessions = p.sessions.filter { it.title.contains(query, true) || it.id.contains(query, true) })
                .takeIf { it.sessions.isNotEmpty() }
        }
    }
    Column {
        OutlinedTextField(search, { search = it; expanded = emptySet() }, Modifier.fillMaxWidth(), shape = round,
            singleLine = true, leadingIcon = { WireIcon(R.drawable.ic_search, null) },
            placeholder = { Text(stringResource(R.string.find_mobile)) })
        if (projects.isEmpty()) Text(stringResource(R.string.nothing_found), Modifier.padding(12.dp), color = Muted)
        LazyColumn(Modifier.fillMaxSize()) {
            for (p in projects) {
                val open = (p.id in expanded) != query.isNotEmpty()
                item {
                    Row(Modifier.fillMaxWidth().clickable {
                        expanded = if (p.id in expanded) expanded - p.id else expanded + p.id
                    }.padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                        WireIcon(if (open) R.drawable.ic_chevron_down else R.drawable.ic_chevron_right,
                            if (open) stringResource(R.string.collapse) else stringResource(R.string.expand), 16)
                        Column(Modifier.weight(1f).padding(horizontal = 6.dp)) {
                            Text(p.name, fontWeight = FontWeight.Bold)
                            Text(p.path, fontSize = 12.sp, color = Muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        Text(p.sessions.count { it.id !in occupied }.toString(), color = Muted)
                    }
                }
                if (open) {
                    if (agent.canCreate && !p.existingOnly) item {
                        Row(Modifier.fillMaxWidth().clip(round).background(Mint)
                            .clickable { pick(Session("", p.name, p.path, newTitle, p.id)) }.padding(14.dp),
                            verticalAlignment = Alignment.CenterVertically) {
                            WireIcon(R.drawable.ic_plus, size = 16)
                            Text(stringResource(R.string.start_in_project), Modifier.padding(start = 6.dp), fontSize = 14.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                    items(p.sessions) { s ->
                        val locked = occupied[s.id]
                        Column(Modifier.fillMaxWidth().clip(round).background(if (s.id == selected?.id) Lilac else Color.White)
                            .clickable(enabled = locked == null) { pick(s) }.padding(12.dp)) {
                            Text(s.title.ifBlank { stringResource(R.string.untitled) }, maxLines = 2, overflow = TextOverflow.Ellipsis,
                                fontSize = 14.sp, color = if (locked != null) Muted else Ink)
                            Text(locked?.let { stringResource(R.string.linked_to, it) } ?: s.id, fontSize = 11.sp, color = Muted)
                        }
                        Spacer(Modifier.height(4.dp))
                    }
                }
            }
        }
    }
}
