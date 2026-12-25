package com.studiowire.app

import org.junit.Assert.*
import org.junit.Test

class HubProfilesTest {
    private val official = HubProfile(OFFICIAL_HUB)
    private val personal = HubProfile("https://team.example.com:8443", "Team")
    private val initial = HubProfiles(listOf(official), official.origin)

    @Test fun normalizesOriginsWithoutConflatingPorts() {
        assertEquals(OFFICIAL_HUB, hubOrigin("  HTTPS://CONSOLE.SOPHIST.DEV:443/ "))
        assertEquals(personal.origin, hubOrigin("https://Team.Example.com:8443/"))
        assertEquals("https://192.168.1.2:12345", hubOrigin("https://192.168.1.2:12345"))
        assertEquals("https://[2001:db8::1]:4430", hubOrigin("https://[2001:DB8::1]:4430"))
        assertNotEquals(hubOrigin("https://example.com:12345"), hubOrigin("https://example.com/"))
    }

    @Test fun rejectsNonOriginsAndAmbiguousInput() {
        for (url in listOf("", "example.com", "http://hub", "file:///etc", "https://", "https:///a",
            "https://bad host", "https://example.com:", "https://example.com:-1", "https://example.com:0",
            "https://example.com:65536", "https://user:pass@host", "https://host@other", "https://h/path",
            "https://h//", "https://h/../", "https://h?token=x", "https://h/#test", "https://a\\@b",
            "https://a%2Fb", "https://h/%2f")) assertNull(url, hubOrigin(url))
    }

    @Test fun newProfileBecomesActiveAndCanSwitchBack() {
        val both = initial.save(null, personal)
        assertEquals(personal, both.current)
        assertEquals(listOf(official, personal), both.items)
        assertEquals(official, both.select(OFFICIAL_HUB).current)
        assertEquals(initial, both.remove(personal.origin))
        assertEquals(personal, both.remove(official.origin).current)
    }

    @Test fun editingInactiveProfileKeepsCurrentAndEditingActiveReplacesOrigin() {
        val both = initial.save(null, personal)
        val renamed = both.save(OFFICIAL_HUB, official.copy(name = "Work"))
        assertEquals(personal, renamed.current)
        assertEquals("Work", renamed.select(OFFICIAL_HUB).current.name)
        val moved = personal.copy(origin = "https://new.example.com")
        val updated = renamed.save(personal.origin, moved)
        assertEquals(moved, updated.current)
        assertFalse(personal in updated.items)
    }

    @Test fun canReplaceOnlyProfileAndRestoreOfficial() {
        val custom = initial.save(OFFICIAL_HUB, personal)
        assertEquals(listOf(personal), custom.items)
        assertEquals(initial, custom.remove(personal.origin))
    }

    @Test fun cannotDuplicateOrSelectUnknownOrigins() {
        assertThrows(IllegalArgumentException::class.java) { initial.save(null, official) }
        val both = initial.save(null, personal)
        assertThrows(IllegalArgumentException::class.java) { both.save(personal.origin, official) }
        assertThrows(NoSuchElementException::class.java) { initial.select(personal.origin) }
    }
}
