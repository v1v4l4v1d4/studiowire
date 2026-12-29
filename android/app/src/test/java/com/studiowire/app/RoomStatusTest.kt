package com.studiowire.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RoomStatusTest {
    private val idle = Session("c", "demo", "/work", "Review", "p")
    private val running = idle.copy(state = "working")
    private val error = idle.copy(state = "error", stateDetail = "Offline")
    private val failed = error.copy(deliveryError = true, deliveryDetail = "Timeout")
    private val room = Room("r", "studio", mapOf("codex" to idle), false, 2, 18, lastSeen = 12)
    private val prompt = Prompt("ask", "async", false, emptyList())

    @Test fun onlyHighestPriorityIsDisplayed() {
        val busy = room.copy(members = mapOf("codex" to running, "dsh" to failed))
        val asking = busy.copy(prompts = listOf(prompt))
        assertNull(asking.copy(archived = true).status(0))
        assertEquals(RoomSignal.Question, asking.status(0)?.signal)
        assertEquals(RoomStatus(RoomSignal.Delivery, "dsh", "Timeout"), busy.status(0))
        assertEquals(RoomSignal.Working, busy.copy(members = mapOf("codex" to running, "dsh" to error)).status(0)?.signal)
        assertEquals(RoomStatus(RoomSignal.Error, "dsh", "Offline"), room.copy(members = mapOf("dsh" to error)).status(0))
        assertEquals(RoomSignal.Unread, room.status(12)?.signal)
        assertNull(room.status(18))
        assertNull(room.copy(lastSeen = 18).status(12))
        assertNull(room.copy(lastSeen = null).status(18))
    }

    @Test fun pollingUsesAllActiveStudiosRegardlessOfBadge() {
        val busy = room.copy(members = mapOf("codex" to running), prompts = listOf(prompt))
        assertEquals(1500L, listOf(room, busy).pollDelay(false))
        assertEquals(1500L, listOf(room).pollDelay(true))
        assertEquals(4500L, listOf(room, busy.copy(archived = true)).pollDelay(false))
        assertEquals(4500L, emptyList<Room>().pollDelay(false))
    }
}
