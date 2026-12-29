package com.studiowire.app

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.os.PersistableBundle
import android.os.SystemClock
import android.widget.Toast
import androidx.annotation.DrawableRes
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.net.toUri
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

val Muted = Color(0xFF696574)
val Green = Color(0xFF00664E)
val Rail = Color(0xFFF1EDFF)
val Red = Color(0xFFB42335)
val agents = listOf("codex", "antigravity", "dsh")
@Composable
fun label(id: String) = when (id) {
    "user" -> stringResource(R.string.me)
    "all" -> stringResource(R.string.everyone)
    else -> agentName(id)
}

fun agentName(id: String) = when (id) {
    "codex" -> "Codex"
    "antigravity" -> "Antigravity"
    "dsh" -> "DSH"
    else -> id
}

fun Modifier.panel(bg: Color, radius: Int = 16, shadow: Boolean = true): Modifier {
    val shape = RoundedCornerShape(radius.dp)
    return drawBehind {
        if (shadow) drawRoundRect(Ink, Offset(2.dp.toPx(), 2.5.dp.toPx()), size, CornerRadius(radius.dp.toPx()))
    }.clip(shape).background(bg).border(stroke, shape)
}

fun Context.copy(text: String, secret: Boolean = false) {
    val clip = ClipData.newPlainText("StudioWire", text)
    if (secret && android.os.Build.VERSION.SDK_INT >= 33) clip.description.extras = PersistableBundle().apply {
        putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
    }
    getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
    if (android.os.Build.VERSION.SDK_INT < 33) Toast.makeText(this, getString(R.string.copied), Toast.LENGTH_SHORT).show()
}

@Composable
fun WireIcon(@DrawableRes icon: Int, description: String? = null, size: Int = 20,
             tint: Color = LocalContentColor.current) {
    Icon(painterResource(icon), description, Modifier.size(size.dp), tint)
}

@Composable
fun Avatar(
    id: String,
    size: Int,
    modifier: Modifier = Modifier,
    shape: Shape? = null,
    borderWidth: Dp = 1.4.dp,
) {
    val res = when (id) {
        "codex" -> R.drawable.avatar_codex
        "antigravity" -> R.drawable.avatar_antigravity
        "dsh" -> R.drawable.avatar_dsh
        else -> R.drawable.avatar_user
    }
    val actualShape = shape ?: if (id == "user") CircleShape else RoundedCornerShape((size * 0.28f).dp)
    Image(
        painterResource(res),
        label(id),
        modifier.size(size.dp).clip(actualShape).border(borderWidth, Ink, actualShape).then(modifier),
        contentScale = ContentScale.Crop,
    )
}

@Composable
fun Confirm(title: String, note: String, action: String, dismiss: () -> Unit, confirm: () -> Unit) {
    AlertDialog(onDismissRequest = dismiss, containerColor = Color.White,
        title = { Text(title, fontSize = 20.sp, fontWeight = FontWeight.Bold) }, text = { Text(note) },
        confirmButton = { TextButton(onClick = confirm) { Text(action, color = Red) } },
        dismissButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.cancel)) } })
}

@Composable
private fun BrandLine(title: String, end: @Composable () -> Unit) {
    FlowRow(Modifier.fillMaxWidth().heightIn(min = 52.dp), horizontalArrangement = Arrangement.SpaceBetween,
        verticalArrangement = Arrangement.Center, itemVerticalAlignment = Alignment.CenterVertically) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Image(painterResource(R.drawable.logo), null, Modifier.size(36.dp))
            Text(title, Modifier.padding(start = 4.dp), fontWeight = FontWeight.Black, fontSize = 21.sp,
                letterSpacing = (-0.7).sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Row(verticalAlignment = Alignment.CenterVertically) { end() }
    }
}

@Composable
fun Studio(hub: Hub, account: Account, profile: HubProfile, manageProfiles: () -> Unit,
           refresh: () -> Unit, logout: () -> Unit, error: String) {
    val context = LocalContext.current
    val isZh = LocalConfiguration.current.locales[0].language.startsWith("zh", ignoreCase = true)
    val docsUrl = if (isZh) "https://sophist.dev/docs/?lang=zh" else "https://sophist.dev/docs/?lang=en"
    val prefs = remember { context.getSharedPreferences("studio", Context.MODE_PRIVATE) }
    val prefix = hub.origin + "/" + account.email + "/"
    var selected by rememberSaveable { mutableStateOf(prefs.getString(prefix + "node", "").orEmpty()) }
    val node = account.nodes.find { it.id == selected } ?: account.nodes.firstOrNull { it.online } ?: account.nodes.firstOrNull()
    val nodeId = node?.id.orEmpty()
    val key = prefix + nodeId + "/"
    val images = remember(prefix) { ImageCache() }
    val api = remember(key) { hub.Api(nodeId, images) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var console by rememberSaveable { mutableStateOf(false) }
    var current by rememberSaveable(nodeId) { mutableStateOf("") }
    var rooms by remember(key) { mutableStateOf<Rooms?>(null) }
    var warning by remember(nodeId) { mutableStateOf("") }
    var reload by remember { mutableIntStateOf(0) }
    var drawer by remember { mutableStateOf(false) }
    var editing by remember(nodeId) { mutableStateOf(false) }
    var editTarget by remember(nodeId) { mutableStateOf<Room?>(null) }
    var pendingPin by remember(nodeId, current) { mutableStateOf<Pin?>(null) }
    var confirm by remember { mutableStateOf<Room?>(null) }
    var leaving by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val room = rooms?.list?.find { it.id == current }
    val read = remember(key) { mutableStateMapOf<String, Long>() }
    val reported = remember(key) { mutableMapOf<String, Long>() }
    var fastUntil by remember(key) { mutableLongStateOf(0L) }
    fun afterAction() {
        fastUntil = SystemClock.elapsedRealtime() + 6000L
        reload++
    }
    fun applyPins(updated: Room) {
        val currentRooms = rooms ?: return
        // A pin mutation returns stored members, without the live states or questions from polling.
        rooms = currentRooms.copy(digest = "", list = currentRooms.list.map { item ->
            if (item.id != updated.id || item.revision > updated.revision) item
            else item.copy(pins = updated.pins, revision = updated.revision)
        })
        reload++
    }
    fun select(n: Node) {
        selected = n.id
        prefs.edit().putString(prefix + "node", n.id).apply()
        current = ""
    }
    fun open(id: String) { current = id; drawer = false }
    fun editor(r: Room?) { editTarget = r; editing = true; drawer = false }
    LaunchedEffect(lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) { delay(10000); refresh() }
        }
    }
    LaunchedEffect(api, node?.online, reload, lifecycle, console) {
        if (console || node?.online != true) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                try {
                    val data = api.rooms(rooms)
                    if (data !== rooms) {
                        for (r in data.list) if (r.id !in read) {
                            // Seed only old nodes with no server cursor from their existing history.
                            val baseline = r.lastSeen ?: r.incoming
                            read[r.id] = prefs.getLong(key + r.id, baseline)
                            if (r.lastSeen == null) prefs.edit().putLong(key + r.id, read.getValue(r.id)).apply()
                        }
                        rooms = data
                        if (current.isNotEmpty() && data.list.none { it.id == current }) current = ""
                    }
                    warning = ""
                } catch (e: CancellationException) { throw e }
                catch (e: Exception) { warning = e.notice(context) }
                delay(rooms?.list.orEmpty().pollDelay(SystemClock.elapsedRealtime() < fastUntil))
            }
        }
    }
    LaunchedEffect(api, room?.id, room?.incoming, room?.lastSeen, room?.archived, lifecycle,
        node?.online, console, drawer, editing) {
        if (room == null || room.archived || node?.online != true || console || drawer || editing) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            val incoming = room.incoming
            if (incoming > (read[room.id] ?: 0L)) {
                read[room.id] = incoming
                prefs.edit().putLong(key + room.id, incoming).apply()
            }
            if (room.lastSeen != null && incoming > room.lastSeen && incoming > (reported[room.id] ?: 0L)) {
                reported[room.id] = incoming
                // Finish the one receipt even if the user changes rooms immediately.
                scope.launch {
                    try { api.markSeen(room.id, incoming) }
                    catch (e: CancellationException) { throw e }
                    catch (_: Exception) { /* Old Hubs may reject this endpoint. Keep the local cursor. */ }
                }
            }
        }
    }
    val notice = when {
        error.isNotBlank() -> error
        node != null && !node.online -> stringResource(R.string.waiting_node)
        else -> warning
    }
    val list = rooms?.list.orEmpty()
    val back = rememberBackMotion(current.isNotEmpty() && !drawer && !console) { current = "" }
    val homeState = rememberSaveableStateHolder()
    if (room == null || back.previewing) homeState.SaveableStateProvider("home") {
        Column(Modifier.screen(Paper).padding(horizontal = 16.dp)) {
            BrandLine("StudioWire") {
                TextButton({ console = true }) { Text(stringResource(R.string.console)) }
            }
            Text(account.email, color = Muted, fontSize = 13.sp)
            Spacer(Modifier.height(12.dp))
            LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(bottom = 18.dp)) {
                item {
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        account.nodes.forEach { n ->
                            Row(Modifier.panel(if (n == node) Lilac else Color.White, 14, false)
                                .clickable { select(n) }.padding(horizontal = 14.dp, vertical = 11.dp),
                                verticalAlignment = Alignment.CenterVertically) {
                                Text(n.name, fontWeight = FontWeight.Bold)
                                Spacer(Modifier.width(12.dp))
                                Online(n)
                            }
                        }
                        AddNodeButton(hub)
                    }
                    FlowRow(Modifier.fillMaxWidth().padding(vertical = 10.dp), horizontalArrangement = Arrangement.SpaceBetween,
                        itemVerticalAlignment = Alignment.CenterVertically) {
                        Text(stringResource(R.string.studios), fontSize = 20.sp, fontWeight = FontWeight.Bold)
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            IconButton({ refresh(); reload++ }) { WireIcon(R.drawable.ic_refresh_cw, stringResource(R.string.refresh)) }
                            if (node?.online == true) CreateButton { editor(null) }
                        }
                    }
                    if (notice.isNotEmpty()) Text(notice, color = Red)
                    else if (node != null && rooms == null) LinearProgressIndicator(Modifier.fillMaxWidth())
                    else if (list.isEmpty()) Text(if (node == null) stringResource(R.string.no_nodes_yet) else stringResource(R.string.no_studios), color = Muted)
                }
                if (node?.online == true) roomRows(list, null, read, ::open)
            }
        }
    }
    if (room != null) key(key, current) {
        Chat(room, api, key + room.id, notice, modifier = Modifier.backPage(back),
            onPinsChanged = ::applyPins, pendingPin = pendingPin, onPinHandled = { pendingPin = null },
            otherStatus = list.filterNot { it.id == room.id }.mapNotNull { it.status(read[it.id] ?: 0L) }
                .minByOrNull { it.signal },
            menu = { drawer = true }, edit = { editor(room) },
            archive = { confirm = room }, refresh = { reload++ }, afterAction = ::afterAction)
    }
    if (drawer && node != null) {
        val slide = rememberBackMotion { drawer = false }
        Box(Modifier.fillMaxSize().graphicsLayer { alpha = 1f - slide.drawerOffset }
            .background(Ink.copy(alpha = .35f)).clickable(
            interactionSource = null, indication = null) { drawer = false })
        Column(Modifier.graphicsLayer { translationX = -size.width * slide.drawerOffset }
            .safeDrawingPadding().padding(8.dp).width(288.dp).fillMaxHeight()
            .panel(Rail, 24).clickable(interactionSource = null, indication = null) {}.padding(horizontal = 12.dp)) {
            BrandLine("StudioWire") { IconButton({ drawer = false }) { WireIcon(R.drawable.ic_x, stringResource(R.string.collapse_drawer)) } }
            if (node.online) CreateButton(Modifier.fillMaxWidth()) { editor(null) }
            Text(stringResource(R.string.studio_count, list.count { !it.archived }), Modifier.padding(6.dp, 8.dp), fontSize = 12.sp, color = Muted)
            key(nodeId) {
                LazyColumn(Modifier.weight(1f)) {
                    when {
                        notice.isNotEmpty() -> item { Text(notice, color = Red, fontSize = 13.sp) }
                        rooms == null -> item { LinearProgressIndicator(Modifier.fillMaxWidth()) }
                        list.isEmpty() -> item { Text(stringResource(R.string.no_studios), color = Muted) }
                    }
                    if (node.online) roomRows(list, current, read, ::open)
                }
            }
            HorizontalDivider()
            NodeSwitcher(account.nodes, node, ::select, openConsole = {
                drawer = false
                console = true
            }, modifier = Modifier.fillMaxWidth().padding(top = 10.dp))
            Text(
                text = stringResource(R.string.guide) + " ↗",
                color = Muted,
                fontSize = 12.sp,
                modifier = Modifier
                    .align(Alignment.CenterHorizontally)
                    .padding(top = 6.dp, bottom = 10.dp)
                    .clip(RoundedCornerShape(6.dp))
                    .clickable {
                        drawer = false
                        runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, docsUrl.toUri())) }
                    }
                    .padding(horizontal = 8.dp, vertical = 3.dp),
            )
        }
    }
    if (console) FullscreenDialog({ console = false }) {
        NodeConsole(hub, account, profile, manageProfiles, error, refresh,
            close = { console = false }, requestLogout = { leaving = true })
    }
    if (editing) MemberEditor(api, editTarget, list, { editing = false },
        onPinsChanged = ::applyPins,
        openPin = { pin -> editing = false; pendingPin = pin },
    ) { saved ->
        val latest = rooms?.list.orEmpty()
        val prior = latest.firstOrNull { it.id == saved.id }
        val result = if (prior != null && prior.revision > saved.revision) prior.copy(name = saved.name) else saved
        rooms = Rooms(listOf(result) + latest.filterNot { it.id == saved.id }, rooms?.sidecar == true)
        editing = false
        open(saved.id)
        reload++
    }
    if (leaving) Confirm(stringResource(R.string.confirm_logout), account.email, stringResource(R.string.leave), { leaving = false }) { leaving = false; logout() }
    confirm?.let { r ->
        val action = if (r.archived) stringResource(R.string.delete_forever) else stringResource(R.string.archive)
        Confirm(stringResource(R.string.confirm_action, action, r.name), if (r.archived) stringResource(R.string.irreversible) else stringResource(R.string.archive_help),
            action, { confirm = null }) {
            confirm = null
            scope.launch {
                try {
                    api.archiveOrDelete(r)
                    current = ""
                    reload++
                } catch (e: Exception) { Toast.makeText(context, e.notice(context), Toast.LENGTH_LONG).show() }
            }
        }
    }
}

@Composable
private fun Online(node: Node) {
    Text(if (node.online) stringResource(R.string.online_dot) else stringResource(R.string.offline_dot), color = if (node.online) Green else Muted, fontSize = 12.sp)
}

@Composable
private fun NodeSwitcher(nodes: List<Node>, active: Node, select: (Node) -> Unit,
                         openConsole: () -> Unit, modifier: Modifier = Modifier) {
    var expanded by remember { mutableStateOf(false) }
    Box(modifier) {
        Row(Modifier.fillMaxWidth().panel(Color.White, 12, false).clickable { expanded = true }
            .padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(active.name, Modifier.weight(1f), fontWeight = FontWeight.Bold, maxLines = 1,
                overflow = TextOverflow.Ellipsis)
            WireIcon(if (expanded) R.drawable.ic_chevron_down else R.drawable.ic_chevron_up, stringResource(R.string.switch_node))
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false },
            modifier = Modifier.width(258.dp).heightIn(max = 360.dp), offset = DpOffset(0.dp, 6.dp),
            shape = round, border = stroke, containerColor = Color.White) {
            nodes.forEach { node ->
                val current = node.id == active.id
                DropdownMenuItem(
                    text = {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(node.name, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis,
                                fontWeight = if (current) FontWeight.Bold else FontWeight.Normal)
                            Online(node)
                        }
                    },
                    leadingIcon = {
                        if (current) WireIcon(R.drawable.ic_check, stringResource(R.string.current_node))
                    },
                    modifier = Modifier.background(if (current) Rail else Color.Transparent),
                    onClick = {
                        expanded = false
                        if (!current) select(node)
                    })
            }
            HorizontalDivider()
            DropdownMenuItem(text = { Text(stringResource(R.string.console)) },
                leadingIcon = { WireIcon(R.drawable.ic_settings) },
                onClick = { expanded = false; openConsole() })
        }
    }
}

@Composable
private fun AccountProfile(hub: Hub, account: Account) {
    val photo by produceState<androidx.compose.ui.graphics.ImageBitmap?>(null, account.email, account.avatar) {
        value = null
        if (account.avatar.isNotEmpty()) {
            value = runCatching {
                val bytes = hub.avatar(account.avatar)
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
            }.getOrNull()
        }
    }
    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(Modifier.size(48.dp).clip(CircleShape).background(Lilac).border(stroke, CircleShape),
            contentAlignment = Alignment.Center) {
            val bitmap = photo
            if (bitmap != null) {
                Image(bitmap, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
            } else {
                val label = account.name.ifBlank { account.email }
                Text(String(Character.toChars(label.codePointAt(0))).uppercase(), color = Ink,
                    fontSize = 20.sp, fontWeight = FontWeight.Bold)
            }
        }
        Column(Modifier.weight(1f)) {
            if (account.name.isNotBlank()) Text(account.name, fontSize = 17.sp, fontWeight = FontWeight.Bold,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(account.email, fontSize = 13.sp, color = Muted, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun NodeConsole(hub: Hub, account: Account, profile: HubProfile, manageProfiles: () -> Unit,
                        connectionError: String, refresh: () -> Unit,
                        close: () -> Unit, requestLogout: () -> Unit) {
    val context = LocalContext.current
    val nodes = account.nodes
    val scope = rememberCoroutineScope()
    var remove by remember { mutableStateOf<Node?>(null) }
    var error by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { refresh() }

    Column(Modifier.screen(DashboardPaper).padding(horizontal = 16.dp)) {
        BrandLine(stringResource(R.string.console)) {
            IconButton(close) { WireIcon(R.drawable.ic_x, stringResource(R.string.close_console)) }
        }
        LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(10.dp),
            contentPadding = PaddingValues(bottom = 12.dp)) {
            item {
                AccountProfile(hub, account)
                Spacer(Modifier.height(8.dp))
                ProfileButton(profile, manageProfiles)
                Text(stringResource(R.string.console_count, nodes.size), Modifier.padding(top = 16.dp),
                    fontWeight = FontWeight.Bold, fontSize = 15.sp, color = Muted)
                val notice = error.ifBlank { connectionError }
                if (notice.isNotEmpty()) Text(notice, Modifier.padding(top = 8.dp), color = Red)
            }
            if (nodes.isEmpty()) item { Text(stringResource(R.string.no_nodes), color = Muted) }
            items(nodes, key = { it.id }) { n ->
                Row(Modifier.fillMaxWidth().panel(Color.White, 14, false)
                    .padding(start = 16.dp, top = 4.dp, bottom = 4.dp, end = 4.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Text(n.name, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis,
                        fontWeight = FontWeight.Bold)
                    Online(n)
                    Spacer(Modifier.width(8.dp))
                    IconButton({ remove = n }, enabled = !busy) {
                        WireIcon(R.drawable.ic_trash2, stringResource(R.string.remove_node, n.name), tint = Red)
                    }
                }
            }
        }
        OutlinedButton(onClick = requestLogout, enabled = !busy,
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp), shape = round, border = stroke,
            colors = ButtonDefaults.outlinedButtonColors(containerColor = Color.White, contentColor = Red)) {
            Text(stringResource(R.string.logout), fontSize = 15.sp, fontWeight = FontWeight.Bold)
        }
        SelectionContainer(Modifier.align(Alignment.CenterHorizontally).padding(vertical = 16.dp)) {
            Text("StudioWire v${BuildConfig.VERSION_NAME}  ·  Commit ${BuildConfig.GIT_COMMIT}",
                color = Muted, fontSize = 12.sp)
        }
    }
    remove?.let { n ->
        Confirm(stringResource(R.string.confirm_node, n.name), stringResource(R.string.remove_explain), stringResource(R.string.remove), { remove = null }) {
            remove = null
            busy = true
            error = ""
            scope.launch {
                try {
                    hub.remove(n.id)
                    refresh()
                } catch (e: Exception) { error = e.notice(context) }
                finally { busy = false }
            }
        }
    }
}

@Composable
private fun AddNodeButton(hub: Hub) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var command by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    Row(Modifier.panel(Color.White, 14, false).clickable(enabled = !busy) {
            busy = true
            scope.launch {
                try { command = hub.enroll() }
                catch (e: Exception) { Toast.makeText(context, e.notice(context), Toast.LENGTH_LONG).show() }
                finally { busy = false }
            }
        }.padding(horizontal = 14.dp, vertical = 11.dp), verticalAlignment = Alignment.CenterVertically) {
        if (!busy) WireIcon(R.drawable.ic_plus, size = 17, tint = Muted)
        Text(if (busy) stringResource(R.string.generating) else stringResource(R.string.add_node), Modifier.padding(start = 4.dp), color = Muted)
    }
    if (command.isNotEmpty()) AlertDialog({ command = "" }, title = { Text(stringResource(R.string.add_node)) },
        text = { Column {
            Text(stringResource(R.string.command_info))
            SelectionContainer { Text(command, Modifier.padding(top = 10.dp), fontSize = 13.sp) }
        } }, confirmButton = { TextButton({ context.copy(command, true); command = "" }) { Text(stringResource(R.string.copy_command)) } },
        dismissButton = { TextButton({ command = "" }) { Text(stringResource(R.string.dismiss)) } })
}

@Composable
private fun CreateButton(modifier: Modifier = Modifier, action: () -> Unit) {
    Row(modifier.panel(Sun, 12).clickable(onClick = action).padding(12.dp, 11.dp),
        horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
        WireIcon(R.drawable.ic_plus, size = 18)
        Text(stringResource(R.string.create_studio), Modifier.padding(start = 6.dp), fontSize = 14.sp, fontWeight = FontWeight.Bold)
    }
}

private fun LazyListScope.roomRows(rooms: List<Room>, selected: String?, read: Map<String, Long>, open: (String) -> Unit) {
    items(rooms.filterNot { it.archived }, key = { it.id }) {
        RoomRow(it, selected, it.status(read[it.id] ?: 0L), open)
    }
    val archived = rooms.filter { it.archived }
    if (archived.isNotEmpty()) item("archive") {
        var visible by rememberSaveable { mutableStateOf(archived.any { it.id == selected }) }
        Column {
            TextButton({ visible = !visible }) { Text((if (visible) stringResource(R.string.hide_archived) else stringResource(R.string.show_archived)) + "  ${archived.size}") }
            if (visible) archived.forEach { RoomRow(it, selected, null, open) }
        }
    }
}

@Composable
private fun GroupAvatar(ids: List<String>, homeCard: Boolean, haloColor: Color) {
    val box = if (homeCard) 42 else 38
    Box(Modifier.size(box.dp)) {
        when {
            ids.size <= 1 -> Avatar(
                ids.firstOrNull() ?: "codex",
                if (homeCard) 38 else 34,
                Modifier.align(Alignment.Center),
            )
            ids.size == 2 -> {
                val item = if (homeCard) 27 else 25
                val corner = RoundedCornerShape((item * 0.32f).dp)
                Avatar(ids[0], item, Modifier.align(Alignment.TopStart), shape = corner, borderWidth = 1.35.dp)
                Box(
                    Modifier.align(Alignment.BottomEnd)
                        .background(haloColor, RoundedCornerShape((item * 0.32f + 1.5f).dp))
                        .padding(1.4.dp)
                ) {
                    Avatar(ids[1], item, shape = corner, borderWidth = 1.35.dp)
                }
            }
            else -> {
                val item = if (homeCard) 24 else 22
                val corner = RoundedCornerShape((item * 0.33f).dp)
                val halo = RoundedCornerShape((item * 0.33f + 1.5f).dp)
                Avatar(ids[0], item, Modifier.align(Alignment.TopCenter), shape = corner, borderWidth = 1.3.dp)
                Box(
                    Modifier.align(Alignment.BottomStart)
                        .background(haloColor, halo)
                        .padding(1.3.dp)
                ) {
                    Avatar(ids[1], item, shape = corner, borderWidth = 1.3.dp)
                }
                Box(
                    Modifier.align(Alignment.BottomEnd)
                        .background(haloColor, halo)
                        .padding(1.3.dp)
                ) {
                    Avatar(ids[2], item, shape = corner, borderWidth = 1.3.dp)
                }
            }
        }
    }
}

@Composable
private fun RoomRow(r: Room, selected: String?, status: RoomStatus?, open: (String) -> Unit) {
    val sub = r.members.values.map { it.project }.filter { it.isNotBlank() }.distinct().joinToString(" × ")
    val style = when {
        r.id == selected -> Modifier.panel(Color.White, 11)
        selected == null -> Modifier.panel(Color.White, 13, false)
        else -> Modifier.clip(RoundedCornerShape(10.dp))
    }
    Row(Modifier.fillMaxWidth().padding(bottom = if (selected == null) 8.dp else 4.dp).then(style)
        .clickable { open(r.id) }.heightIn(min = if (selected == null) 59.dp else 48.dp)
        .padding(horizontal = 9.dp, vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
        GroupAvatar(
            r.members.keys.toList(),
            homeCard = selected == null,
            haloColor = if (r.id == selected || selected == null) Color.White else Rail,
        )
        Spacer(Modifier.width(9.dp))
        Column(Modifier.weight(1f)) {
            Text(r.name, fontSize = if (selected == null) 16.sp else 14.sp, lineHeight = 19.sp,
                fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (sub.isNotBlank() && !sub.equals(r.name, true)) Text(sub, fontSize = 11.sp, lineHeight = 15.sp,
                maxLines = 1, overflow = TextOverflow.Ellipsis, color = Muted)
        }
        RoomBadge(status, Modifier.padding(start = 4.dp))
    }
}
