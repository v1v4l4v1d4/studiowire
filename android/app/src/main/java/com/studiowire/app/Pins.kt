package com.studiowire.app

import android.content.Context
import android.widget.Toast
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Fill
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.zIndex
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.edit
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

internal fun artifactPinKind(kind: String, path: String) = when (kind) {
    "html", "url" -> "web"
    "markdown", "document" -> "doc"
    "image", "audio", "video" -> kind
    else -> when (path.substringAfterLast('.', "").lowercase()) {
        "md", "markdown", "mdx", "txt", "rst", "adoc", "pdf", "doc", "docx", "csv", "tsv" -> "doc"
        else -> "code"
    }
}

internal fun Pin.toEntry(): InspectorEntry = when (targetType) {
    "message" -> InspectorEntry.MessageDetail(messageId)
    else -> InspectorEntry.Artifact(ArtifactRequest(
        path, sender, messageId, line.takeIf { it > 0 }, endLine.takeIf { it > 0 },
        mediaId.takeIf { it.isNotBlank() && kind == "image" }, title.takeIf { it.isNotBlank() },
    ))
}

internal fun Pin.matches(entry: InspectorEntry?) = when (entry) {
    is InspectorEntry.MessageDetail -> targetType == "message" && messageId == entry.id
    is InspectorEntry.Artifact -> targetType == "artifact" && path == entry.request.path
    null -> false
}

internal fun pinIcon(kind: String) = when (kind) {
    "message" -> R.drawable.ic_message_square_text
    "web" -> R.drawable.ic_globe
    "code" -> R.drawable.ic_code2
    "image" -> R.drawable.ic_image
    "video" -> R.drawable.ic_video
    "audio" -> R.drawable.ic_music
    else -> R.drawable.ic_file_text
}

internal fun pinTypeLabel(kind: String) = when (kind) {
    "message" -> R.string.pin_message
    "web" -> R.string.pin_web
    "code" -> R.string.pin_code
    "image" -> R.string.pin_image
    "video" -> R.string.pin_video
    "audio" -> R.string.pin_audio
    else -> R.string.pin_doc
}

@Composable
internal fun pinAction(
    room: Room,
    api: Hub.Api,
    target: Pin,
    changed: (Room) -> Unit,
    originalPath: String = target.path,
): InspectorMenuAction {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var busy by remember { mutableStateOf(false) }
    val existing = room.pins.firstOrNull {
        it.targetType == target.targetType && when (target.targetType) {
            "message" -> it.messageId == target.messageId
            else -> it.path == target.path || it.path == originalPath
        }
    }
    return InspectorMenuAction(
        if (existing == null) R.drawable.ic_pin else R.drawable.ic_pin_off,
        stringResource(if (existing == null) R.string.pin else R.string.unpin),
        enabled = !busy,
    ) {
        if (!busy) {
            busy = true
            scope.launch {
                try {
                    changed(if (existing == null) api.addPin(room.id, target) else api.deletePin(room.id, existing.id))
                } catch (e: Exception) {
                    Toast.makeText(context, e.notice(context), Toast.LENGTH_SHORT).show()
                } finally {
                    busy = false
                }
            }
        }
    }
}

internal fun messagePinTitle(sender: String, id: Long, body: String): String {
    val base = "$sender #$id"
    val line = body.lineSequence().map { it.trim().trimStart('#', '>', '-', '*', ' ', '`', '_') }
        .firstOrNull { it.isNotBlank() } ?: return base
    return "$base · " + line.take(line.offsetByCodePoints(0, minOf(60, line.codePointCount(0, line.length))))
}

internal fun Pin.drawerTitle(): String =
    if (kind == "message") title.substringAfter(" · ").ifBlank { title } else title

private data class TicketColors(val paper: Color, val edge: Color, val ink: Color)

private val ticketWidths = listOf(72.dp, 66.dp, 76.dp, 68.dp, 74.dp, 64.dp)
private val ticketColors = listOf(
    TicketColors(Color(0xFFB8C6CE), Color(0xFF6D808A), Color(0xFF212B30)),
    TicketColors(Color(0xFF4F4643), Color(0xFF302A28), Color(0xFFF0EAE4)),
    TicketColors(Color(0xFF41584A), Color(0xFF27372D), Color(0xFFE8F1EB)),
    TicketColors(Color(0xFF34312B), Color(0xFF1D1B17), Color(0xFFECE8DF)),
    TicketColors(Color(0xFF6E8387), Color(0xFF465659), Color(0xFFF3F7F8)),
    TicketColors(Color(0xFF443F30), Color(0xFF29261C), Color(0xFFEFEADA)),
)
private val selectedTicket = TicketColors(Color(0xFFFBDE92), Color(0xFF2B261F), Color(0xFF242018))
private val toggleTicket = TicketColors(Color(0xFF38342D), Color(0xFF1F1D18), Color(0xFFFBDE92))

private fun Modifier.ticket(colors: TicketColors, first: Boolean = false, last: Boolean = false) = drawWithCache {
    val border = Stroke(width = 1.dp.toPx())
    val inset = border.width / 2
    val radius = 2.1.dp.toPx()
    // An open path fills up to the screen edge without stroking the right side.
    val outline = Path().apply {
        val top = if (first) inset else 0f
        val bottom = if (last) size.height - inset else size.height
        moveTo(size.width, top)
        lineTo(inset, top)
        for (i in 1..3) {
            val y = i * size.height / 4
            lineTo(inset, y - radius)
            arcTo(Rect(inset - radius, y - radius, inset + radius, y + radius), -90f, 180f, false)
        }
        lineTo(inset, bottom)
        lineTo(size.width, bottom)
    }
    onDrawWithContent {
        // Each neighbor contributes half a stroke. Clip the ripple to the same perforated sheet.
        clipRect {
            drawPath(outline, colors.paper, style = Fill)
            clipPath(outline) { this@onDrawWithContent.drawContent() }
            drawPath(outline, colors.edge, style = border)
        }
    }
}

@Composable
private fun PinLabel(title: String, selected: Boolean, ink: Color, modifier: Modifier) {
    // Keep filenames on one line and clip before a partially visible glyph, including at larger font scales.
    var right by remember(title) { mutableFloatStateOf(Float.MAX_VALUE) }
    Text(title, modifier.drawWithContent {
        clipRect(right = minOf(right, size.width)) { this@drawWithContent.drawContent() }
    }, maxLines = 1, softWrap = false, overflow = TextOverflow.Clip,
        fontSize = 13.sp, lineHeight = 16.sp, color = ink,
        fontWeight = if (selected) FontWeight.ExtraBold else FontWeight.SemiBold,
        onTextLayout = { layout ->
            val width = layout.size.width.toFloat()
            right = (0 until layout.getLineEnd(0)).firstNotNullOfOrNull { index ->
                val glyph = layout.getBoundingBox(index)
                glyph.left.takeIf { it < width && glyph.right > width }
            } ?: width
        })
}

@Composable
internal fun PinDrawer(
    pins: List<Pin>, preferenceKey: String, active: InspectorEntry?, open: (Pin) -> Unit, modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val prefs = remember { context.getSharedPreferences("pin_drawer", Context.MODE_PRIVATE) }
    var collapsed by remember(preferenceKey) { mutableStateOf(prefs.getBoolean(preferenceKey, false)) }
    fun toggle() {
        collapsed = !collapsed
        prefs.edit { putBoolean(preferenceKey, collapsed) }
    }
    val rowHeight = 29.dp
    if (collapsed) {
        Row(modifier.size(58.dp, rowHeight).ticket(toggleTicket, first = true, last = true)
            .clickable(onClickLabel = stringResource(R.string.pin_expand), onClick = ::toggle)
            .padding(start = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(2.dp, Alignment.CenterHorizontally)) {
            WireIcon(R.drawable.ic_pin, stringResource(R.string.pin_expand), 13, toggleTicket.ink)
            Text(pins.size.toString(), fontSize = 13.sp, fontWeight = FontWeight.Bold, color = toggleTicket.ink, maxLines = 1)
            WireIcon(R.drawable.ic_chevron_down, size = 14, tint = toggleTicket.ink)
        }
        return
    }

    // Round each row before multiplying, so a sixth row never peeks through at fractional densities.
    val visibleHeight = with(LocalDensity.current) { (rowHeight.roundToPx() * 5).toDp() }
    val extension = 5.dp
    Column(modifier.width(ticketWidths.max() + extension), horizontalAlignment = Alignment.End) {
        LazyColumn(Modifier.weight(1f, fill = false).fillMaxWidth().heightIn(max = visibleHeight),
            horizontalAlignment = Alignment.End) {
            itemsIndexed(pins, key = { _, pin -> pin.id }) { index, pin ->
                val selected = pin.matches(active)
                val colors = if (selected) selectedTicket else ticketColors[index % ticketColors.size]
                val width = ticketWidths[index % ticketWidths.size] + if (selected) extension else 0.dp
                Row(Modifier.size(width, rowHeight).ticket(colors, first = index == 0)
                    .clickable { open(pin) }.padding(start = 10.dp, end = 7.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    WireIcon(pinIcon(pin.kind), stringResource(pinTypeLabel(pin.kind)), 13, colors.ink)
                    PinLabel(pin.drawerTitle(), selected, colors.ink, Modifier.weight(1f))
                }
            }
        }
        Box(Modifier.size(46.dp, 23.dp).ticket(toggleTicket, last = true)
            .clickable(onClickLabel = stringResource(R.string.pin_collapse), onClick = ::toggle),
            contentAlignment = Alignment.Center) {
            WireIcon(R.drawable.ic_chevron_up, stringResource(R.string.pin_collapse), 16, toggleTicket.ink)
        }
    }
}

internal sealed interface PinEdit {
    data class Remove(val id: Long) : PinEdit
    data class Reorder(val ids: List<Long>) : PinEdit
}

internal fun reorderedPinIds(pins: List<Pin>, from: Int, to: Int): List<Long> =
    pins.map { it.id }.toMutableList().apply { add(to, removeAt(from)) }

private val pinDate = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")

@Composable
internal fun ManagePins(
    room: Room, saving: Boolean, open: (Pin) -> Unit, modifier: Modifier = Modifier, edit: (PinEdit) -> Unit,
) {
    val pins = room.pins
    if (pins.isEmpty()) {
        Box(modifier.fillMaxWidth().padding(horizontal = 20.dp), contentAlignment = Alignment.Center) {
            Text(stringResource(R.string.pin_list_empty), color = Muted)
        }
        return
    }
    val scroll = rememberScrollState()
    val height = 76.dp
    val step = with(LocalDensity.current) { height.roundToPx().toFloat() }
    val up = stringResource(R.string.pin_up)
    val down = stringResource(R.string.pin_down)
    val editable = !room.archived && !saving
    var dragging by remember(pins) { mutableIntStateOf(-1) }
    var startScroll by remember { mutableIntStateOf(0) }
    var movement by remember { mutableFloatStateOf(0f) }
    // Recompose siblings only when crossing a row. The moving tab tracks pixels in its layer.
    val shift by remember(scroll) { derivedStateOf { movement + scroll.value - startScroll } }
    val dest by remember(pins, step) {
        derivedStateOf {
            if (dragging < 0) -1 else (dragging + (shift / step).roundToInt()).coerceIn(pins.indices)
        }
    }
    fun move(from: Int, to: Int) {
        if (editable && from != to && from in pins.indices && to in pins.indices) {
            edit(PinEdit.Reorder(reorderedPinIds(pins, from, to)))
        }
    }

    // Follow the finger beyond the initially visible rows. Update the server only on drop.
    LaunchedEffect(dragging, step) {
        if (dragging < 0) return@LaunchedEffect
        while (true) {
            withFrameNanos { }
            val y = (dragging + 0.5f) * step + movement - startScroll
            val edge = step * 0.65f
            val distance = when {
                y < edge -> y - edge
                y > scroll.viewportSize - edge -> y - (scroll.viewportSize - edge)
                else -> 0f
            }
            if (distance != 0f) scroll.scrollBy(distance.coerceIn(-step, step) * 0.12f)
        }
    }
    Column(modifier.fillMaxWidth().verticalScroll(scroll)) {
        pins.forEachIndexed { index, pin ->
            key(pin.id) {
                val picked = index == dragging
                Row(
                    Modifier.fillMaxWidth().height(height).zIndex(if (picked) 1f else 0f)
                        .graphicsLayer {
                            translationY = when {
                                picked -> shift.coerceIn(-index * step, (pins.lastIndex - index) * step)
                                dragging < 0 -> 0f
                                index in (dragging + 1)..dest -> -step
                                index in dest until dragging -> step
                                else -> 0f
                            }
                        }.padding(vertical = 3.dp)
                        .panel(if (picked) Sun else Color.White, 13, picked),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (room.archived) Spacer(Modifier.width(12.dp))
                    else Box(Modifier.width(40.dp).fillMaxHeight().semantics {
                        if (editable) customActions = buildList {
                            if (index > 0) add(CustomAccessibilityAction(up) { move(index, index - 1); true })
                            if (index < pins.lastIndex) add(CustomAccessibilityAction(down) { move(index, index + 1); true })
                        }
                    }.pointerInput(pins, editable, step) {
                        if (editable) detectDragGestures(
                            onDragStart = {
                                movement = 0f
                                startScroll = scroll.value
                                dragging = index
                            },
                            onDragCancel = { dragging = -1 },
                            onDragEnd = {
                                val drop = dest
                                dragging = -1
                                move(index, drop)
                            },
                        ) { change, delta ->
                            change.consume()
                            movement += delta.y
                        }
                    }, contentAlignment = Alignment.Center) {
                        WireIcon(R.drawable.ic_grip_vertical, stringResource(R.string.pin_drag, pin.title), 19, Muted)
                    }
                    Column(Modifier.weight(1f).fillMaxHeight().clickable(enabled = !saving) { open(pin) },
                        verticalArrangement = Arrangement.Center) {
                        Text(pin.title, fontWeight = FontWeight.Bold, fontSize = 14.sp, lineHeight = 18.sp,
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Row(Modifier.padding(top = 3.dp), verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                            Text(stringResource(pinTypeLabel(pin.kind)),
                                Modifier.clip(RoundedCornerShape(5.dp)).background(Lilac).padding(5.dp, 2.dp),
                                color = Ink, fontSize = 11.sp, lineHeight = 14.sp, maxLines = 1)
                            Text(Instant.ofEpochMilli(pin.time).atZone(ZoneId.systemDefault()).format(pinDate),
                                color = Muted, fontSize = 11.sp, lineHeight = 14.sp, maxLines = 1)
                        }
                    }
                    if (!room.archived) IconButton({ edit(PinEdit.Remove(pin.id)) }, enabled = editable) {
                        WireIcon(R.drawable.ic_x, stringResource(R.string.remove_named, pin.title), 19, Muted)
                    }
                }
            }
        }
    }
}
