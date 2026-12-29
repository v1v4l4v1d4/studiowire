package com.studiowire.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ArtifactHtmlTest {
    @Test fun injectsHarnessIntoHeadPreservingDoctypeViewportAndScripts() {
        val raw = """<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style>.step { color: blue; }</style>
</head>
<body>
<div id="stepStrip"></div>
<script>(function(){ document.getElementById('stepStrip').textContent = 'STEP 1'; })();</script>
</body>
</html>"""
        val out = composeAndroidArtifactHtml(raw)
        assertTrue(out.startsWith("<!DOCTYPE html>"))
        assertTrue(out.indexOf("""id="sw-harness"""") in 1..<out.indexOf("<style>.step"))
        // Existing charset and viewport tags must not be duplicated.
        assertEquals(1, Regex("charset\\s*=", RegexOption.IGNORE_CASE).findAll(out).count())
        assertEquals(1, Regex("name\\s*=\\s*['\"]?viewport", RegexOption.IGNORE_CASE).findAll(out).count())
        assertTrue(out.contains("document.getElementById('stepStrip').textContent = 'STEP 1'"))
    }

    @Test fun wrapsFragmentsAndDoesNotMatchHeadInsideScripts() {
        val fragment = """<div class="card">Hello</div><script>const s = "<head></head>";</script>"""
        val out = composeAndroidArtifactHtml(fragment)
        assertTrue(out.startsWith("<!doctype html><html><head>"))
        assertTrue(out.contains("""<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">"""))
        assertTrue(out.contains("""<body><div class="card">Hello</div><script>const s = "<head></head>";</script></body></html>"""))
        assertFalse(out.contains("""const s = "<head><style id="sw-base">"""))
    }

    @Test fun injectsHeadIntoHtmlWithoutHeadTag() {
        val raw = """<!doctype html><html class="dark"><body><h1>Demo</h1></body></html>"""
        val out = composeAndroidArtifactHtml(raw)
        assertTrue(out.startsWith("""<!doctype html><html class="dark"><head>"""))
        assertTrue(out.endsWith("""</head><body><h1>Demo</h1></body></html>"""))
    }

    @Test fun harnessUsesTwoStateUnderlineLiveMutationObserverAndNoTextCoordFallback() {
        val out = composeAndroidArtifactHtml("<div>Hello</div>")
        assertTrue(out.contains(".sw-text-mark{position:absolute;box-sizing:border-box;border-bottom:2px solid #f0c040;background:transparent;pointer-events:none}"))
        assertTrue(out.contains(".sw-text-mark.sw-active{"))
        assertTrue(out.contains("attributeFilter:['class','style','hidden','open','aria-selected','aria-hidden','data-active','data-state','data-tab','data-step']"))
        assertTrue(out.contains("meta.mode==='whole'||meta.mode==='text'||meta.mode==='source'"))
        assertTrue(out.contains("meta.textHint=hint"))
        assertTrue(out.contains("hitTextMarkIds(e.clientX,e.clientY)"))
    }
}
