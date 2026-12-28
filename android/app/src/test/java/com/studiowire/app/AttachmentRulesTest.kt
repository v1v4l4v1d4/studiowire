package com.studiowire.app

import java.io.ByteArrayOutputStream
import java.io.File
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AttachmentRulesTest {
    @Test
    fun resolvesAttachmentKindsAcrossExplicitIdAndName() {
        assertEquals("image", resolveAttachmentKind("image", "2026-12-28/abc.bin", "unknown"))
        assertEquals("video", resolveAttachmentKind("video", "2026-12-28/abc.mp4", "clip.mp4"))
        assertEquals("audio", resolveAttachmentKind("audio", "2026-12-28/abc.mp3", "voice.mp3"))
        assertEquals("document", resolveAttachmentKind("document", "2026-12-28/abc.md", "spec.md"))
        assertEquals("image", resolveAttachmentKind("", "2026-12-28/abc.webp", "shot"))
        assertEquals("video", resolveAttachmentKind("", "2026-12-28/abc.mov", "screen.mov"))
        assertEquals("audio", resolveAttachmentKind("", "2026-12-28/abc.m4a", "memo"))
        assertEquals("audio", resolveAttachmentKind("", "", "recording.wav"))
        assertEquals("document", resolveAttachmentKind("", "2026-12-28/abc.pdf", "report.pdf"))
        assertEquals("document", resolveAttachmentKind("", "", "Makefile"))
    }

    @Test
    fun formatsCompactBadgesForDocumentsAudioAndVideos() {
        assertEquals("MD", attachmentBadgeSpec("架构说明.markdown", kind = "document").tag)
        assertEquals("PDF", attachmentBadgeSpec("验收单.pdf", kind = "document").tag)
        assertEquals("DOC", attachmentBadgeSpec("需求.docx", kind = "document").tag)
        assertEquals("XLS", attachmentBadgeSpec("预算.xlsx", kind = "document").tag)
        assertEquals("JSON", attachmentBadgeSpec("config.json", kind = "document").tag)
        assertEquals("MP4", attachmentBadgeSpec("录屏.mp4", kind = "video").tag)
        assertEquals("MOV", attachmentBadgeSpec("capture.mov", kind = "video").tag)
        assertEquals("MP3", attachmentBadgeSpec("会议录音.mp3", kind = "audio").tag)
        assertEquals("M4A", attachmentBadgeSpec("备忘.m4a", kind = "audio").tag)
        assertEquals("WAV", attachmentBadgeSpec("sample.wav", kind = "audio").tag)
    }

    @Test
    fun detectsValidAudioMagicBytesAndRejectsSpoofedPayloads() {
        val wav = "RIFF\u0024\u0000\u0000\u0000WAVEfmt ".toByteArray(Charsets.ISO_8859_1)
        val mp3Id3 = byteArrayOf('I'.code.toByte(), 'D'.code.toByte(), '3'.code.toByte(), 3, 0, 0, 0, 0, 0, 0, 0xFF.toByte(), 0xFB.toByte(), 0x90.toByte(), 0x64)
        val aacAdts = byteArrayOf(0xFF.toByte(), 0xF1.toByte(), 0x50, 0x80.toByte(), 0x01, 0x1F, 0xFC.toByte(), 0x21)
        val m4a = byteArrayOf(0, 0, 0, 24, 'f'.code.toByte(), 't'.code.toByte(), 'y'.code.toByte(), 'p'.code.toByte(), 'M'.code.toByte(), '4'.code.toByte(), 'A'.code.toByte(), ' '.code.toByte())
        val isomM4a = byteArrayOf(0, 0, 0, 24, 'f'.code.toByte(), 't'.code.toByte(), 'y'.code.toByte(), 'p'.code.toByte(), 'i'.code.toByte(), 's'.code.toByte(), 'o'.code.toByte(), 'm'.code.toByte())
        val flac = "fLaC\u0000\u0000\u0000\u0022".toByteArray(Charsets.ISO_8859_1)
        val opus = "OggS\u0000\u0002\u0000\u0000OpusHead".toByteArray(Charsets.ISO_8859_1)

        assertEquals(".wav", detectAudioExtension(wav, "clip.wav"))
        assertEquals(".mp3", detectAudioExtension(mp3Id3, "voice.mp3"))
        assertEquals(".aac", detectAudioExtension(aacAdts, "voice.aac"))
        assertEquals(".m4a", detectAudioExtension(m4a, "memo.bin"))
        assertEquals(".m4a", detectAudioExtension(isomM4a, "recorder.m4a"))
        assertEquals("", detectAudioExtension(isomM4a, "video.mp4"))
        assertEquals(".flac", detectAudioExtension(flac, "track.flac"))
        assertEquals(".opus", detectAudioExtension(opus, "note.ogg"))
        assertEquals("", detectAudioExtension("not real audio".toByteArray(), "spoof.mp3"))
    }

    @Test
    fun computesAdaptiveImageCompressionDimensionsAndDetectsAnimatedWebp() {
        // Standard 12MP 4:3 camera photo downscales to 2048x1536
        assertEquals(2048 to 1536, computeImageTargetDimensions(4032, 3024))
        // 1080p UI screenshot stays 1:1 untouched
        assertEquals(1080 to 1920, computeImageTargetDimensions(1080, 1920))
        // 2532px iPhone/Android portrait photo scales proportionally to 946x2048
        assertEquals(946 to 2048, computeImageTargetDimensions(1170, 2532))
        // Tall scrolling long-screenshot (1200 x 7200, aspect 6.0 > 2.5) preserves readable width (>=1000px) instead of collapsing to 341px!
        val (longW, longH) = computeImageTargetDimensions(1200, 7200)
        assertTrue("Expected readable width >= 1000 for long screenshot, got $longW x $longH", longW >= 1000)
        assertTrue("Expected total pixels <= 8.1MP, got ${longW * longH}", longW * longH <= 8_100_000)

        val animWebp = "RIFF\u0024\u0000\u0000\u0000WEBPVP8X\u000a\u0000\u0000\u0000\u0002\u0000\u0000\u0000".toByteArray(Charsets.ISO_8859_1)
        val staticWebp = "RIFF\u0024\u0000\u0000\u0000WEBPVP8X\u000a\u0000\u0000\u0000\u0000\u0000\u0000\u0000".toByteArray(Charsets.ISO_8859_1)
        assertTrue(isAnimatedWebpBytes(animWebp))
        assertFalse(isAnimatedWebpBytes(staticWebp))
    }

    @Test
    fun streamsFileBackedAndByteBackedPhotosCleanly() {
        val raw = "compressed-video-bytes".toByteArray()
        val tmp = File.createTempFile("sw-test-vid-", ".mp4")
        tmp.writeBytes(raw)
        val filePhoto = Photo(name = "clip.mp4", kind = "video", file = tmp)
        val out1 = ByteArrayOutputStream()
        filePhoto.writeTo(out1)
        assertArrayEquals(raw, out1.toByteArray())
        assertEquals(raw.size.toLong(), filePhoto.byteSize)
        filePhoto.cleanup()
        assertFalse(tmp.exists())

        val docBytes = "# Hello".toByteArray()
        val memPhoto = Photo(name = "notes.md", data = docBytes, kind = "document")
        val out2 = ByteArrayOutputStream()
        memPhoto.writeTo(out2)
        assertArrayEquals(docBytes, out2.toByteArray())
    }
}
