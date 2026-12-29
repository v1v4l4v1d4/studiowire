package com.studiowire.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PinRulesTest {
    private val message = Pin(1, "message", messageId = 32, kind = "message", title = "Decision")
    private val source = Pin(2, "artifact", 32, "/project/Main.kt", "code", "codex",
        line = 11, endLine = 17, title = "Main.kt")
    private val photo = Pin(3, "artifact", 32, "/media/a.png", "image", "codex",
        mediaId = "2026-12-28/a.png", title = "Photo")

    @Test fun pinsRestoreTheirOwnInspectorTargets() {
        assertEquals(InspectorEntry.MessageDetail(32), message.toEntry())
        assertEquals(InspectorEntry.Artifact(ArtifactRequest("/project/Main.kt", "codex", 32,
            11, 17, nameHint = "Main.kt")), source.toEntry())
        assertEquals(InspectorEntry.Artifact(ArtifactRequest("/media/a.png", "codex", 32,
            mediaId = "2026-12-28/a.png", nameHint = "Photo")), photo.toEntry())
        assertTrue(source.matches(source.copy(line = 7).toEntry()))
        assertTrue(message.matches(InspectorEntry.MessageDetail(32, listOf(45L))))
        assertFalse(message.matches(source.toEntry()))
        assertFalse(source.matches(photo.toEntry()))
        assertFalse(source.matches(null))
    }

    @Test fun drawerOnlyShortensPrefixedMessageTitles() {
        assertEquals("正文 · 补充", message.copy(title = "Codex #32 · 正文 · 补充").drawerTitle())
        assertEquals("Codex · ", message.copy(title = "Codex · ").drawerTitle())
        assertEquals("Decision", message.drawerTitle())
        assertEquals("Main · Kotlin", source.copy(title = "Main · Kotlin").drawerTitle())
    }

    @Test fun labelsMatchThePinProtocol() {
        assertEquals("doc", artifactPinKind("text", "design.MDX"))
        assertEquals("doc", artifactPinKind("markdown", "README"))
        assertEquals("code", artifactPinKind("text", "main.go"))
        assertEquals("web", artifactPinKind("url", "http://localhost:8080/readme.md"))
        assertEquals("web", artifactPinKind("html", "index.html"))
        for (kind in listOf("audio", "video", "image")) assertEquals(kind, artifactPinKind(kind, "file"))
    }

    @Test fun movePreservesOtherPinsAndDoesNotMutateRoom() {
        val pins = listOf(message, source, photo)
        assertEquals(listOf(2L, 3L, 1L), reorderedPinIds(pins, 0, 2))
        assertEquals(listOf(3L, 1L, 2L), reorderedPinIds(pins, 2, 0))
        assertEquals(listOf(1L, 2L, 3L), pins.map { it.id })
    }
}
