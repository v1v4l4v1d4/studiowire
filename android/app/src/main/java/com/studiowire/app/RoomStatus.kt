package com.studiowire.app

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

// Declaration order is also the priority across studios.
enum class RoomSignal { Question, Delivery, Working, Error, Unread }

data class RoomStatus(val signal: RoomSignal, val agent: String = "", val detail: String = "")

private val Room.working: Boolean
    get() = !archived && members.values.any { it.state == "working" }

internal fun List<Room>.pollDelay(recentAction: Boolean): Long =
    if (recentAction || any { it.working }) 1500L else 4500L

internal fun Room.status(localSeen: Long): RoomStatus? {
    if (archived) return null
    if (prompts.isNotEmpty()) return RoomStatus(RoomSignal.Question)
    members.entries.firstOrNull { it.value.deliveryError }?.let { (agent, session) ->
        return RoomStatus(RoomSignal.Delivery, agent, session.deliveryDetail.ifBlank { session.stateDetail })
    }
    if (working) return RoomStatus(RoomSignal.Working)
    members.entries.firstOrNull { it.value.state == "error" }?.let { (agent, session) ->
        return RoomStatus(RoomSignal.Error, agent, session.stateDetail)
    }
    if (incoming > maxOf(lastSeen ?: 0L, localSeen)) return RoomStatus(RoomSignal.Unread)
    return null
}

@Composable
internal fun RoomBadge(status: RoomStatus?, modifier: Modifier = Modifier, small: Boolean = false) {
    if (status == null) return
    val signal = status.signal
    val text = stringResource(when (signal) {
        RoomSignal.Question -> R.string.room_question
        RoomSignal.Delivery -> R.string.room_delivery
        RoomSignal.Working -> R.string.room_working
        RoomSignal.Error -> R.string.status_error
        RoomSignal.Unread -> R.string.room_unread
    })
    val description = listOf(agentName(status.agent), text, status.detail)
        .filter { it.isNotBlank() }.joinToString(" · ")
    val badge = modifier.clearAndSetSemantics { contentDescription = description }
    val size = if (small) 15.dp else 18.dp
    when (signal) {
        RoomSignal.Unread -> Box(badge.size(9.dp).background(Color(0xFF20B66B), CircleShape))
        RoomSignal.Working -> CircularProgressIndicator(
            badge.size(size), color = Color(0xFFE67E22), strokeWidth = 2.dp,
        )
        else -> {
            val question = signal == RoomSignal.Question
            val paint = if (question) badge.background(Sun, CircleShape)
                .border(1.dp, Color(0xFFD39522), CircleShape)
            else badge.background(Color(0xFFCC3243), CircleShape)
            Box(paint.size(size), contentAlignment = Alignment.Center) {
                Text(if (question) "?" else "!", color = if (question) Ink else Color.White,
                    fontWeight = FontWeight.ExtraBold, maxLines = 1,
                    fontSize = if (small) 11.sp else 13.sp, lineHeight = if (small) 13.sp else 16.sp)
            }
        }
    }
}
