package com.studiowire.app

import androidx.annotation.DrawableRes
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.layout
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.*
import kotlinx.coroutines.delay

// All coordinates are local to the scroll viewport, excluding the header and footer.
internal fun toolbarPosition(
    selection: IntRect, viewport: IntSize, toolbar: IntSize, gap: Int, handle: Int,
): IntOffset? {
    if (selection.bottom <= 0 || selection.top >= viewport.height) return null
    val right = viewport.width - gap - toolbar.width
    val bottom = viewport.height - gap - toolbar.height
    if (right < gap || bottom < gap) return null
    val x = (selection.right - toolbar.width).coerceIn(gap, right)
    val above = selection.top - gap - toolbar.height
    val below = selection.bottom + handle + gap
    val y = when {
        below <= bottom -> below
        above >= gap -> above
        // A selection can span the whole screen. Favor the edge away from
        // the visible handle, keeping actions reachable even after Select all.
        selection.top < 0 -> gap
        selection.bottom > viewport.height -> bottom
        else -> (selection.top + gap + handle).coerceIn(gap, bottom)
    }
    return IntOffset(x, y)
}

@Composable
internal fun BoxScope.ReaderToolbar(selection: ReaderSelection, bounds: IntRect, comment: () -> Unit) {
    FloatingActions(
        bounds = bounds,
        selectAll = selection::selectAll,
        copy = selection::copy,
        comment = comment,
    )
}

@Composable
internal fun BoxScope.FloatingActions(
    bounds: IntRect,
    selectAll: (() -> Unit)? = null,
    copy: (() -> Unit)? = null,
    cancel: (() -> Unit)? = null,
    comment: () -> Unit,
    handle: Dp = 28.dp,
) {
    var settledBounds by remember { mutableStateOf<IntRect?>(null) }
    LaunchedEffect(bounds) {
        settledBounds = null
        delay(180)
        settledBounds = bounds
    }
    val activeBounds = settledBounds ?: return
    // A sibling of the scroller keeps the selection focused and leaves
    // the rest of the viewport available for handle drags and scrolling.
    Row(Modifier.matchParentSize().layout { measurable, constraints ->
        val gap = 8.dp.roundToPx()
        val size = IntSize(constraints.maxWidth, constraints.maxHeight)
        val bar = measurable.measure(Constraints(
            maxWidth = (size.width - gap * 2).coerceAtLeast(0),
            maxHeight = (size.height - gap * 2).coerceAtLeast(0),
        ))
        val pos = toolbarPosition(activeBounds, size, IntSize(bar.width, bar.height), gap, handle.roundToPx())
        layout(size.width, size.height) { if (pos != null) bar.place(pos) }
    }.panel(Color.White, 13).padding(horizontal = 3.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically) {
        var first = true
        if (selectAll != null) {
            Action(R.drawable.ic_maximize2, stringResource(R.string.select_all), onClick = selectAll)
            first = false
        }
        if (copy != null) {
            if (!first) ActionDivider()
            Action(R.drawable.ic_copy, stringResource(R.string.copy), onClick = copy)
            first = false
        }
        if (cancel != null) {
            if (!first) ActionDivider()
            Action(R.drawable.ic_x, stringResource(R.string.cancel), onClick = cancel)
            first = false
        }
        if (!first) ActionDivider()
        Action(R.drawable.ic_message_square_text, stringResource(R.string.comment), onClick = comment)
    }
}

@Composable
private fun Action(@DrawableRes icon: Int, label: String, onClick: () -> Unit) {
    Row(
        Modifier.clip(RoundedCornerShape(9.dp))
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        WireIcon(icon, size = 15, tint = Ink)
        Text(label, color = Ink, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
    }
}

@Composable
private fun ActionDivider() {
    Box(Modifier.width(1.dp).height(20.dp).background(Color(0xFFEBE8F2)))
}
