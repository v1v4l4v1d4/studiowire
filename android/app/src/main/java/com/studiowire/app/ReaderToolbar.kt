package com.studiowire.app

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.layout
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.*

// All coordinates are local to the scroll viewport, excluding the header and footer.
internal fun toolbarPosition(
    selection: IntRect, viewport: IntSize, toolbar: IntSize, gap: Int, handle: Int,
): IntOffset? {
    if (selection.bottom <= 0 || selection.top >= viewport.height) return null
    val right = viewport.width - gap - toolbar.width
    val bottom = viewport.height - gap - toolbar.height
    if (right < gap || bottom < gap) return null
    val x = (selection.center.x - toolbar.width / 2).coerceIn(gap, right)
    val above = selection.top - gap - toolbar.height
    val below = selection.bottom + handle + gap
    val y = when {
        above >= gap -> above
        below <= bottom -> below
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
) {
    // A sibling of the scroller keeps the selection focused and leaves
    // the rest of the viewport available for handle drags and scrolling.
    Row(Modifier.matchParentSize().layout { measurable, constraints ->
        val gap = 8.dp.roundToPx()
        val size = IntSize(constraints.maxWidth, constraints.maxHeight)
        val bar = measurable.measure(Constraints(
            maxWidth = (size.width - gap * 2).coerceAtLeast(0),
            maxHeight = (size.height - gap * 2).coerceAtLeast(0),
        ))
        val pos = toolbarPosition(bounds, size, IntSize(bar.width, bar.height), gap, 28.dp.roundToPx())
        layout(size.width, size.height) { if (pos != null) bar.place(pos) }
    }.width(IntrinsicSize.Max).panel(Color.White, 26).padding(4.dp),
        verticalAlignment = Alignment.CenterVertically) {
        if (selectAll != null) Action(stringResource(R.string.select_all), onClick = selectAll)
        if (copy != null) Action(stringResource(R.string.copy), onClick = copy)
        if (cancel != null) Action(stringResource(R.string.cancel), onClick = cancel)
        Action(stringResource(R.string.comment), primary = true, onClick = comment)
    }
}

@Composable
private fun RowScope.Action(label: String, primary: Boolean = false, onClick: () -> Unit) {
    Box(Modifier.weight(1f).clip(CircleShape).background(if (primary) Sun else Color.White)
        .clickable(role = Role.Button, onClick = onClick)
        .heightIn(min = 44.dp).padding(horizontal = 12.dp, vertical = 6.dp),
        contentAlignment = Alignment.Center) {
        Text(label, color = Ink, fontSize = 14.sp, fontWeight = if (primary) FontWeight.Bold else FontWeight.Medium)
    }
}
