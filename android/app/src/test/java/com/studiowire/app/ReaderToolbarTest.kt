package com.studiowire.app

import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ReaderToolbarTest {
    private fun at(rect: IntRect) = toolbarPosition(rect, IntSize(360, 600), IntSize(210, 48), 8, 28)

    @Test fun rightAlignsBelowSingleOrMultipleLines() {
        assertEquals(IntOffset(8, 260), at(IntRect(145, 200, 215, 224)))
        assertEquals(IntOffset(134, 476), at(IntRect(16, 200, 344, 440)))
    }

    @Test fun rightAlignsBelowFirstLineAndTopEdgeSelections() {
        assertEquals(IntOffset(8, 76), at(IntRect(16, 16, 64, 40)))
        assertEquals(IntOffset(134, 96), at(IntRect(319, -5, 344, 60)))
    }

    @Test fun staysInsideBothHorizontalEdgesAndAboveTheLastLine() {
        assertEquals(IntOffset(8, 510), at(IntRect(12, 566, 34, 590)))
        assertEquals(IntOffset(134, 510), at(IntRect(305, 566, 344, 590)))
    }

    @Test fun hidesOutsideTheViewportAndKeepsSelectAllReachable() {
        assertNull(at(IntRect(16, -40, 344, 0)))
        assertNull(at(IntRect(16, 600, 344, 624)))
        assertEquals(IntOffset(134, 8), at(IntRect(16, -70, 344, 1300)))
        assertEquals(IntOffset(134, 544), at(IntRect(16, 16, 344, 1300)))
    }
}
