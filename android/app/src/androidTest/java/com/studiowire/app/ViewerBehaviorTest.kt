package com.studiowire.app

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color as AndroidColor
import android.graphics.Paint
import android.text.Selection
import android.text.Spannable
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.abs
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test

class ViewerBehaviorTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private lateinit var server: FakeHubServer

    @Before
    fun setUp() {
        server = FakeHubServer()
        server.start()
    }

    @After
    fun tearDown() {
        server.close()
    }

    @Test
    fun longMessageReaderPreservesBottomScrollOnCommentSave() {
        val context = rule.activity
        val hub = Hub(context, server.origin)
        val api = hub.Api("node-1", ImageCache())
        val room = server.room
        var currentRoom by mutableStateOf(room)

        rule.setContent {
            MaterialTheme(colorScheme = lightColorScheme(primary = Ink, background = Paper, onBackground = Ink)) {
                Chat(
                    room = currentRoom,
                    api = api,
                    id = "test-key",
                    notice = "",
                    menu = {},
                    edit = {},
                    waitingElsewhere = false,
                    archive = {},
                    refresh = { currentRoom = currentRoom.copy(revision = currentRoom.revision + 1) },
                    read = {},
                )
            }
        }

        val openReaderDesc = context.getString(R.string.open_reader)
        val openReaderMatcher = SemanticsMatcher("openReader=$openReaderDesc") { node ->
            node.config.getOrElseNullable(androidx.compose.ui.semantics.SemanticsActions.OnClick) { null }?.label == openReaderDesc
        }
        rule.waitUntil(10_000) {
            rule.onAllNodes(openReaderMatcher).fetchSemanticsNodes().isNotEmpty()
        }

        // Open MessageReader on the long message via its semantics action.
        rule.onAllNodes(openReaderMatcher)[0].performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.OnClick)
        val closeReaderDesc = context.getString(R.string.close_reader)
        rule.waitUntil(5_000) {
            rule.onAllNodesWithContentDescription(closeReaderDesc).fetchSemanticsNodes().isNotEmpty()
        }

        // Scroll MessageReader down to the very bottom where P-65 lives.
        repeat(7) {
            rule.onNode(isDialog()).performTouchInput {
                swipeUp(startY = bottom * 0.85f, endY = top + height * 0.15f, durationMillis = 180)
            }
            rule.waitForIdle()
        }

        var textView: MessageTextView? = null
        rule.runOnIdle {
            textView = findDialogViews(MessageTextView::class.java).maxByOrNull { it.height }
        }
        val tv = textView
        assertNotNull("Expected MessageTextView inside MessageReader dialog", tv)

        val locBefore = IntArray(2)
        rule.runOnIdle { tv!!.getLocationOnScreen(locBefore) }
        // Because the 65-paragraph text is scrolled down to P-65, its top on screen is far negative (< -600px).
        assertTrue("Expected MessageTextView to be scrolled far down, got top=${locBefore[1]}", locBefore[1] < -600)

        // Select "P-64" near the bottom of the MessageTextView, triggering ReaderToolbar.
        rule.runOnIdle {
            val sp = tv!!.text as Spannable
            val idx = sp.toString().indexOf("P-64")
            assertTrue("P-64 must exist in rendered text", idx >= 0)
            Selection.setSelection(sp, idx, idx + 4)
        }

        val commentLabel = context.getString(R.string.comment)
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(commentLabel).fetchSemanticsNodes().isNotEmpty()
        }
        rule.onNodeWithText(commentLabel).performClick()

        // NoteWriter ModalBottomSheet opens with keyboard focus; type and save comment!
        val saveLabel = context.getString(R.string.save_comment)
        val placeholder = context.getString(R.string.write_comment)
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(saveLabel).fetchSemanticsNodes().isNotEmpty()
        }
        rule.onAllNodes(hasSetTextAction()).onLast().performTextInput("Android 长消息底部评论验证")
        rule.onNodeWithText(saveLabel).performClick()

        // Wait for NoteWriter to dismiss and NoteChip (1 comment) to appear.
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(saveLabel).fetchSemanticsNodes().isEmpty() &&
                server.comments.size == 1
        }
        rule.waitForIdle()
        Thread.sleep(350)
        rule.waitForIdle()

        val locAfter = IntArray(2)
        rule.runOnIdle { tv!!.getLocationOnScreen(locAfter) }
        val delta = abs(locAfter[1] - locBefore[1])
        assertTrue(
            "MessageReader jumped after saving comment! beforeTop=${locBefore[1]}, afterTop=${locAfter[1]}, delta=$delta (openDesc=$openReaderDesc)",
            delta <= 24 && locAfter[1] < -600,
        )
    }

    @Test
    fun longHtmlAndSourceArtifactsPreserveBottomScrollOnCommentSave() {
        val context = rule.activity
        val hub = Hub(context, server.origin)
        val api = hub.Api("node-1", ImageCache())
        val room = server.room
        val draft = Draft("")

        rule.setContent {
            MaterialTheme(colorScheme = lightColorScheme(primary = Ink, background = Paper, onBackground = Ink)) {
                ArtifactViewer(
                    request = ArtifactRequest(path = "/tmp/long-page.html", sender = "codex", messageId = 101L),
                    api = api,
                    room = room,
                    draft = draft,
                    onNavigate = {},
                    onChanged = {},
                    close = {},
                )
            }
        }

        rule.waitUntil(10_000) {
            var wv: WebView? = null
            rule.runOnIdle { wv = findDialogViews(WebView::class.java).firstOrNull() }
            wv != null && evalJs(wv!!, "document.getElementById('sec-75') ? 'yes' : 'no'") == "yes"
        }
        var webView: WebView? = null
        rule.runOnIdle { webView = findDialogViews(WebView::class.java).first() }
        val wv = webView!!

        // Scroll HTML preview to the bottom and select text in #sec-75.
        val beforeScrollY = evalJs(
            wv,
            """(function(){
                window.scrollTo(0, document.documentElement.scrollHeight);
                var el = document.querySelector('#sec-75 p');
                var r = document.createRange();
                r.selectNodeContents(el);
                var s = window.getSelection();
                s.removeAllRanges();
                s.addRange(r);
                document.dispatchEvent(new Event('selectionchange'));
                return String(Math.round(window.scrollY));
            })()""",
        ).toInt()
        assertTrue("Expected HTML WebView to scroll > 500px, got $beforeScrollY", beforeScrollY > 500)

        val commentLabel = context.getString(R.string.comment)
        val saveLabel = context.getString(R.string.save_comment)
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(commentLabel).fetchSemanticsNodes().isNotEmpty()
        }
        rule.onNodeWithText(commentLabel).performClick()

        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(saveLabel).fetchSemanticsNodes().isNotEmpty()
        }
        rule.onAllNodes(hasSetTextAction())[0].performTextInput("Android HTML 底部评论不跳顶")
        rule.onNodeWithText(saveLabel).performClick()

        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(saveLabel).fetchSemanticsNodes().isEmpty() &&
                evalJs(wv, "String(document.querySelectorAll('.sw-pin').length)") == "1"
        }
        rule.waitForIdle()
        Thread.sleep(350)
        val afterScrollY = evalJs(wv, "String(Math.round(window.scrollY))").toInt()
        assertTrue(
            "HTML WebView scroll jumped! before=$beforeScrollY, after=$afterScrollY",
            abs(afterScrollY - beforeScrollY) <= 8 && afterScrollY > 500,
        )

        // Switch to Source view via "..." menu -> "查看源码", scroll to bottom, select text and save comment -> scroll preserved!
        val moreLabel = context.getString(R.string.viewer_more_actions)
        val viewSourceLabel = context.getString(R.string.artifact_view_source)
        rule.onNodeWithContentDescription(moreLabel).performClick()
        rule.waitUntil(3_000) {
            rule.onAllNodesWithText(viewSourceLabel).fetchSemanticsNodes().isNotEmpty()
        }
        rule.onNodeWithText(viewSourceLabel).performClick()
        rule.waitForIdle()

        repeat(10) {
            rule.onNode(isDialog()).performTouchInput {
                swipeUp(startY = bottom * 0.82f, endY = top + height * 0.18f, durationMillis = 160)
            }
            rule.waitForIdle()
        }

        var srcTv: MessageTextView? = null
        rule.runOnIdle { srcTv = findDialogViews(MessageTextView::class.java).maxByOrNull { it.height } }
        assertNotNull("Expected source MessageTextView", srcTv)
        val srcBefore = IntArray(2)
        rule.runOnIdle { srcTv!!.getLocationOnScreen(srcBefore) }
        assertTrue("Expected source view scrolled down, got top=${srcBefore[1]}", srcBefore[1] < -600)

        rule.runOnIdle {
            val sp = srcTv!!.text as Spannable
            val idx = sp.toString().indexOf("sec-74")
            assertTrue("sec-74 must exist in HTML source", idx >= 0)
            Selection.setSelection(sp, idx, idx + 6)
        }
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(commentLabel).fetchSemanticsNodes().isNotEmpty()
        }
        rule.onNodeWithText(commentLabel).performClick()
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(saveLabel).fetchSemanticsNodes().isNotEmpty()
        }
        rule.onAllNodes(hasSetTextAction())[0].performTextInput("Android 源码底部评论不跳顶")
        rule.onNodeWithText(saveLabel).performClick()

        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(saveLabel).fetchSemanticsNodes().isEmpty() &&
                server.comments.size >= 2
        }
        rule.waitForIdle()
        Thread.sleep(350)
        val srcAfter = IntArray(2)
        rule.runOnIdle { srcTv!!.getLocationOnScreen(srcAfter) }
        assertTrue(
            "Source view scroll jumped! before=${srcBefore[1]}, after=${srcAfter[1]}",
            abs(srcAfter[1] - srcBefore[1]) <= 24 && srcAfter[1] < -400,
        )
    }

    @Test
    fun imageArtifactDefaultsToBrowseZoomPanAndAnnotatesInCurrentState() {
        val context = rule.activity
        val hub = Hub(context, server.origin)
        val api = hub.Api("node-1", ImageCache())
        val room = server.room
        val draft = Draft("")

        rule.setContent {
            MaterialTheme(colorScheme = lightColorScheme(primary = Ink, background = Paper, onBackground = Ink)) {
                ArtifactViewer(
                    request = ArtifactRequest(path = "/tmp/diagram.png", sender = "codex", messageId = 101L),
                    api = api,
                    room = room,
                    draft = draft,
                    onNavigate = {},
                    onChanged = {},
                    close = {},
                )
            }
        }

        val selectRegionLabel = context.getString(R.string.artifact_select_region)
        val commentLabel = context.getString(R.string.comment)
        val cancelLabel = context.getString(R.string.cancel)
        val saveLabel = context.getString(R.string.save_comment)
        val addDirectLabel = context.getString(R.string.add_comment)

        rule.waitUntil(10_000) {
            rule.onAllNodesWithContentDescription("diagram.png").fetchSemanticsNodes().isNotEmpty() &&
                rule.onAllNodesWithContentDescription(selectRegionLabel).fetchSemanticsNodes().isNotEmpty()
        }
        rule.onNodeWithContentDescription(selectRegionLabel).assertIsDisplayed()
        rule.onNodeWithContentDescription(commentLabel).assertIsDisplayed()

        // 1) Default Browse Mode: double-tap zooms to 220% (top-center pill appears), double-tapping pill resets to 100%,
        //    and dragging in Browse Mode pans without creating a region selection!
        val imageNode = rule.onNodeWithContentDescription("diagram.png")
        imageNode.assertIsDisplayed()
        imageNode.performTouchInput {
            doubleClick(center)
        }
        rule.waitUntil(3_000) {
            rule.onAllNodesWithText("220%").fetchSemanticsNodes().isNotEmpty()
        }
        rule.onNodeWithText("220%").performTouchInput {
            doubleClick(center)
        }
        rule.waitUntil(3_000) {
            rule.onAllNodesWithText("220%").fetchSemanticsNodes().isEmpty()
        }
        imageNode.performTouchInput {
            doubleClick(center)
        }
        rule.waitUntil(3_000) {
            rule.onAllNodesWithText("220%").fetchSemanticsNodes().isNotEmpty()
        }
        imageNode.performTouchInput {
            down(center)
            moveBy(Offset(-90f, -60f))
            up()
        }
        Thread.sleep(260)
        rule.waitForIdle()
        assertTrue(
            "Browse mode drag must pan, NOT spawn region FloatingActions",
            rule.onAllNodesWithText(cancelLabel).fetchSemanticsNodes().isEmpty(),
        )

        // 2) Tap bottom-right floating "框选区域" icon to switch to Annotate Mode while keeping 220% zoomed & panned state!
        rule.onNodeWithContentDescription(selectRegionLabel).performClick()
        rule.onNodeWithText("220%").assertIsDisplayed()

        // 3) Drag a region in the zoomed state -> FloatingActions ("取消 | 评论") appears!
        imageNode.performTouchInput {
            val start = Offset(width * 0.30f, height * 0.30f)
            val end = Offset(width * 0.72f, height * 0.70f)
            down(start)
            moveTo(Offset((start.x + end.x) / 2f, (start.y + end.y) / 2f))
            moveTo(end)
            up()
        }
        rule.waitUntil(3_000) {
            rule.onAllNodesWithText(commentLabel).fetchSemanticsNodes().isNotEmpty()
        }
        rule.onNodeWithText(commentLabel).performClick()

        // 4) Save comment in NoteWriter -> pin "1" renders AND 220% zoom state stays preserved!
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(saveLabel).fetchSemanticsNodes().isNotEmpty()
        }
        rule.onAllNodes(hasSetTextAction())[0].performTextInput("Android 放大态框选批注")
        rule.onNodeWithText(saveLabel).performClick()

        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(saveLabel).fetchSemanticsNodes().isEmpty() &&
                server.comments.size == 1
        }
        rule.onNodeWithText("220%").assertIsDisplayed()

        // 5) Tap floating comment icon -> NoteList opens with bottom direct whole-image comment composer!
        val oneCommentDesc = context.resources.getQuantityString(R.plurals.comment_count, 1, 1)
        rule.onNodeWithContentDescription(oneCommentDesc).performClick()
        rule.waitUntil(3_000) {
            rule.onAllNodesWithText(addDirectLabel).fetchSemanticsNodes().isNotEmpty()
        }
        rule.onAllNodes(hasSetTextAction()).onLast().performTextInput("整图补充评论")
        rule.onNodeWithText(addDirectLabel).performClick()
        rule.waitUntil(5_000) {
            server.comments.size == 2
        }
    }

    @Test
    fun htmlAndLiveUrlArtifactsCommitSmoothlyWithoutBlankGapOrDoubleLoad() {
        val context = rule.activity
        val hub = Hub(context, server.origin)
        val api = hub.Api("node-1", ImageCache())
        var currentRoom by mutableStateOf(server.room)
        var activeReq by mutableStateOf<ArtifactRequest?>(null)
        val draft = Draft("")

        rule.setContent {
            MaterialTheme(colorScheme = lightColorScheme(primary = Ink, background = Paper, onBackground = Ink)) {
                activeReq?.let { req ->
                    ArtifactViewer(
                        request = req,
                        api = api,
                        room = currentRoom,
                        draft = draft,
                        onNavigate = { activeReq = it },
                        onChanged = {},
                        close = { activeReq = null },
                    )
                }
            }
        }
        rule.waitForIdle()

        val uiAuto = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().uiAutomation
        rule.mainClock.autoAdvance = false

        data class FrameSample(val dtMs: Long, val dark: Int, val white: Int, val total: Int, val centerInk: Int)

        fun assertSmoothOpen(tag: String, req: ArtifactRequest) {
            rule.runOnUiThread { activeReq = null }
            repeat(4) { rule.mainClock.advanceTimeBy(16L) }
            Thread.sleep(120)

            val samples = mutableListOf<FrameSample>()
            val t0 = android.os.SystemClock.uptimeMillis()
            rule.runOnUiThread { activeReq = req }

            repeat(55) { step ->
                if (step == 25 || step == 38) {
                    rule.runOnUiThread {
                        currentRoom = currentRoom.copy(revision = currentRoom.revision + 1)
                    }
                }
                rule.mainClock.advanceTimeBy(20L)
                val bmp = uiAuto.takeScreenshot()
                val dt = android.os.SystemClock.uptimeMillis() - t0
                if (bmp != null) {
                    var darkCount = 0
                    var whiteCount = 0
                    var total = 0
                    val yStart = (bmp.height * 0.20f).toInt()
                    val yEnd = (bmp.height * 0.80f).toInt()
                    val xStart = (bmp.width * 0.12f).toInt()
                    val xEnd = (bmp.width * 0.88f).toInt()
                    for (y in yStart until yEnd step 28) {
                        for (x in xStart until xEnd step 28) {
                            val px = bmp.getPixel(x, y)
                            val r = AndroidColor.red(px)
                            val g = AndroidColor.green(px)
                            val b = AndroidColor.blue(px)
                            total++
                            if (r < 80 && g < 80 && b < 110) darkCount++
                            if (r > 244 && g > 244 && b > 244) whiteCount++
                        }
                    }
                    // Dense sample around stage center so thin spinner/label strokes are never missed by 28px grid aliasing,
                    // while any unmounted-placeholder pure-white gap still yields centerInk == 0.
                    var centerInk = 0
                    val cx0 = (bmp.width * 0.32f).toInt()
                    val cx1 = (bmp.width * 0.68f).toInt()
                    val cy0 = (bmp.height * 0.40f).toInt()
                    val cy1 = (bmp.height * 0.62f).toInt()
                    for (y in cy0 until cy1 step 4) {
                        for (x in cx0 until cx1 step 4) {
                            val px = bmp.getPixel(x, y)
                            if (AndroidColor.red(px) < 242 || AndroidColor.green(px) < 242 || AndroidColor.blue(px) < 242) {
                                centerInk++
                            }
                        }
                    }
                    bmp.recycle()
                    samples.add(FrameSample(dt, darkCount, whiteCount, total, centerInk))
                }
                Thread.sleep(20)
            }

            val summary = samples.joinToString(" | ") { "${it.dtMs}ms:d=${it.dark}/${it.total},c=${it.centerInk}" }
            val firstSpinnerIdx = samples.indexOfFirst { it.dark == 0 && it.centerInk in 20..2500 }
            val firstPaintedIdx = samples.indexOfFirst { it.dark >= (it.total * 0.9f).toInt() }
            assertTrue("$tag never showed loading placeholder! timeline=$summary", firstSpinnerIdx >= 0)
            assertTrue("$tag never rendered dark page! timeline=$summary", firstPaintedIdx >= 0)

            // 1) Between loading spinner appearance and first dark page commit, stage must NEVER
            //    expose an all-white blank gap (centerInk == 0 && dark == 0).
            if (firstSpinnerIdx in 0 until firstPaintedIdx) {
                for (i in firstSpinnerIdx until firstPaintedIdx) {
                    val s = samples[i]
                    assertTrue(
                        "$tag exposed pure white blank gap before WebView commit at ${s.dtMs}ms! timeline=$summary",
                        s.centerInk > 0 || s.dark > 0,
                    )
                }
            }

            // 2) Once the page has painted, it must NEVER blank out on any subsequent frame!
            for (i in firstPaintedIdx until samples.size) {
                val s = samples[i]
                assertTrue(
                    "$tag flashed blank after rendering at ${s.dtMs}ms! timeline=$summary",
                    s.dark >= (s.total * 0.9f).toInt(),
                )
            }
        }

        try {
            assertSmoothOpen("LOCAL_HTML", ArtifactRequest(path = "/tmp/dark-page.html", sender = "codex", messageId = 101L))
            var htmlWebView: ArtifactWebView? = null
            rule.runOnUiThread {
                htmlWebView = findDialogViews(ArtifactWebView::class.java).firstOrNull()
            }
            assertNotNull("Expected ArtifactWebView for LOCAL_HTML", htmlWebView)
            assertEquals("Initial HTML open must load exactly once", 1, htmlWebView!!.loadCount)

            // Verify manual HTML refresh when server content ALSO changed loads only once (+1 -> 2), never twice!
            rule.mainClock.autoAdvance = true
            server.darkHtmlVersion.incrementAndGet()
            val moreLabel = context.getString(R.string.viewer_more_actions)
            val refreshLabel = context.getString(R.string.artifact_refresh)
            rule.onNodeWithContentDescription(moreLabel).performClick()
            rule.waitUntil(3_000) {
                rule.onAllNodesWithText(refreshLabel).fetchSemanticsNodes().isNotEmpty()
            }
            rule.onNodeWithText(refreshLabel).performClick()
            rule.waitUntil(5_000) {
                evalJs(htmlWebView!!, "document.body ? document.body.innerText : ''").contains("v2")
            }
            rule.waitForIdle()
            assertEquals("Manual HTML refresh with changed content must load once (total=2)", 2, htmlWebView!!.loadCount)

            // Verify LIVE_URL smooth open + sub-navigation with rotated server preview token never reloads WebView!
            rule.mainClock.autoAdvance = false
            assertSmoothOpen("LIVE_URL", ArtifactRequest(path = "http://127.0.0.1:18765/", sender = "codex", messageId = 101L))
            var urlWebView: ArtifactWebView? = null
            rule.runOnUiThread {
                urlWebView = findDialogViews(ArtifactWebView::class.java).firstOrNull()
            }
            assertNotNull("Expected ArtifactWebView for LIVE_URL", urlWebView)
            assertEquals("Live URL open + onNavigate sub-route must load WebView only once", 1, urlWebView!!.loadCount)
        } finally {
            rule.mainClock.autoAdvance = true
        }
    }

    private fun <T : View> findDialogViews(clazz: Class<T>): List<T> {
        val out = mutableListOf<T>()
        val roots = runCatching {
            val wmGlobalClass = Class.forName("android.view.WindowManagerGlobal")
            val wmGlobal = wmGlobalClass.getMethod("getInstance").invoke(null)
            val field = wmGlobalClass.getDeclaredField("mViews").apply { isAccessible = true }
            @Suppress("UNCHECKED_CAST")
            (field.get(wmGlobal) as? List<View>).orEmpty()
        }.getOrElse { listOf(rule.activity.window.decorView) }
        fun walk(v: View) {
            if (clazz.isInstance(v)) out.add(clazz.cast(v)!!)
            if (v is ViewGroup) {
                for (i in 0 until v.childCount) walk(v.getChildAt(i))
            }
        }
        roots.forEach(::walk)
        return out
    }

    private fun evalJs(webView: WebView, script: String): String {
        val latch = CountDownLatch(1)
        var raw = ""
        rule.runOnUiThread {
            webView.evaluateJavascript(script) { value ->
                raw = value.orEmpty().removeSurrounding("\"")
                latch.countDown()
            }
        }
        assertTrue("Timed out evaluating JS: $script", latch.await(5, TimeUnit.SECONDS))
        return raw
    }
}

private class FakeHubServer : AutoCloseable {
    private val socket = ServerSocket(0, 32, InetAddress.getByName("127.0.0.1"))
    private val pool = Executors.newCachedThreadPool()
    private val nextCommentId = AtomicLong(1L)
    val darkHtmlVersion = AtomicLong(1L)
    val comments = CopyOnWriteArrayList<JSONObject>()
    val origin: String get() = "http://127.0.0.1:${socket.localPort}"

    private val longBody = (1..65).joinToString("\n\n") { i ->
        "第 $i 段：移动端长消息滚动保持定位测试段落内容标记 P-$i，验证底部选中文字保存评论后绝不跳回顶部。"
    }

    private val longHtml = buildString {
        append("<!doctype html>\n<html>\n<head>\n<style>body{font-family:sans-serif;padding:18px}section{margin:24px 0;padding:18px;border:1px solid #ccc;border-radius:10px}</style>\n</head>\n<body>\n")
        for (i in 1..75) {
            append("""<section id="sec-$i">""" + "\n")
            append("""  <h3>区块 $i</h3>""" + "\n")
            append("""  <p>网页底部段落锚点内容 $i</p>""" + "\n")
            append("</section>\n")
        }
        append("</body>\n</html>\n")
    }

    private val pngBytes: ByteArray = run {
        val bmp = Bitmap.createBitmap(400, 300, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        canvas.drawColor(AndroidColor.parseColor("#F1EDFF"))
        val p = Paint().apply { color = AndroidColor.parseColor("#FFDC62") }
        canvas.drawRect(40f, 50f, 240f, 130f, p)
        p.color = AndroidColor.parseColor("#98EACB")
        canvas.drawRect(80f, 160f, 330f, 250f, p)
        ByteArrayOutputStream().use { out ->
            bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
            out.toByteArray()
        }
    }

    val room = Room(
        id = "room-1",
        name = "测试工作室",
        members = mapOf("codex" to Session("c1", "studiowire", "/tmp", "Codex", "p1", "idle", "")),
        archived = false,
        revision = 1L,
        incoming = 101L,
    )

    fun start() {
        pool.execute {
            while (!socket.isClosed) {
                val client = runCatching { socket.accept() }.getOrNull() ?: break
                pool.execute { client.use(::handle) }
            }
        }
    }

    private fun readHttpRequest(input: InputStream): Pair<String, ByteArray>? {
        val headerBuf = ByteArrayOutputStream()
        var state = 0
        while (true) {
            val b = input.read()
            if (b < 0) return null
            headerBuf.write(b)
            state = when {
                state == 0 && b == '\r'.code -> 1
                state == 1 && b == '\n'.code -> 2
                state == 2 && b == '\r'.code -> 3
                state == 3 && b == '\n'.code -> 4
                b == '\r'.code -> 1
                else -> 0
            }
            if (state == 4) break
        }
        val headers = headerBuf.toString("UTF-8").split("\r\n")
        val reqLine = headers.firstOrNull().orEmpty()
        var contentLength = 0
        var chunked = false
        for (h in headers.drop(1)) {
            val lower = h.lowercase()
            if (lower.startsWith("content-length:")) {
                contentLength = h.substringAfter(':').trim().toIntOrNull() ?: 0
            } else if (lower.startsWith("transfer-encoding:") && lower.contains("chunked")) {
                chunked = true
            }
        }
        val body = ByteArrayOutputStream()
        if (chunked) {
            while (true) {
                val lineBuf = ByteArrayOutputStream()
                while (true) {
                    val c = input.read()
                    if (c < 0) break
                    if (c == '\n'.code) break
                    if (c != '\r'.code) lineBuf.write(c)
                }
                val chunkSize = lineBuf.toString("UTF-8").trim().substringBefore(';').toIntOrNull(16) ?: 0
                if (chunkSize == 0) {
                    // Consume trailing CRLF
                    input.read(); input.read()
                    break
                }
                var rem = chunkSize
                val tmp = ByteArray(4096)
                while (rem > 0) {
                    val n = input.read(tmp, 0, minOf(tmp.size, rem))
                    if (n <= 0) break
                    body.write(tmp, 0, n)
                    rem -= n
                }
                input.read(); input.read()
            }
        } else if (contentLength > 0) {
            var rem = contentLength
            val tmp = ByteArray(4096)
            while (rem > 0) {
                val n = input.read(tmp, 0, minOf(tmp.size, rem))
                if (n <= 0) break
                body.write(tmp, 0, n)
                rem -= n
            }
        }
        return reqLine to body.toByteArray()
    }

    private fun handle(client: Socket) {
        val (reqLine, bodyBytes) = readHttpRequest(client.getInputStream()) ?: return
        val parts = reqLine.split(' ')
        if (parts.size < 2) return
        val method = parts[0]
        val fullTarget = parts[1]
        val path = fullTarget.substringBefore('?')
        val query = fullTarget.substringAfter('?', "")

        fun queryParam(key: String): String {
            for (pair in query.split('&')) {
                val kv = pair.split('=', limit = 2)
                if (kv[0] == key) return URLDecoder.decode(kv.getOrElse(1) { "" }, "UTF-8")
            }
            return ""
        }

        var contentType = "application/json; charset=utf-8"
        val respBytes: ByteArray = when {
            path.endsWith("/messages") && method == "GET" -> {
                val msgComments = JSONArray()
                comments.forEach { msgComments.put(it) }
                JSONArray().put(
                    JSONObject()
                        .put("id", 101L)
                        .put("time", System.currentTimeMillis())
                        .put("from", "codex")
                        .put("to", "user")
                        .put("body", longBody)
                        .put("status", "posted")
                        .put("comments", msgComments),
                ).toString().toByteArray()
            }
            path.endsWith("/comments") && method == "POST" -> {
                val req = JSONObject(String(bodyBytes))
                val targetPath = req.optString("target_path")
                val id = nextCommentId.getAndIncrement()
                val note = JSONObject()
                    .put("id", id)
                    .put("message_id", req.optLong("message_id", 101L))
                    .put("from", "codex")
                    .put("start", req.optInt("start"))
                    .put("end", req.optInt("end"))
                    .put("line", 64)
                    .put("last_line", 64)
                    .put("quote", req.optString("quote"))
                    .put("text", req.optString("text"))
                    .put("target_path", targetPath)
                    .put("target_kind", req.optString("target_kind"))
                    .put("target_meta", req.optString("target_meta"))
                comments.add(note)
                note.toString().toByteArray()
            }
            path.startsWith("/hub/preview/node-1/") -> {
                Thread.sleep(220)
                contentType = "text/html; charset=utf-8"
                """<!doctype html><html><head><title>Live App</title><style>html,body{margin:0;height:100%;background:#182238;color:#fff;padding:24px}</style></head><body><h1>Live Loaded</h1><script>
                setTimeout(function(){
                    if (window.StudioWireBridge) {
                        var b = window.StudioWireBridge;
                        b.onReady && b.onReady();
                        b.onNavigate && b.onNavigate('http://localhost:18765/#home', '/#home');
                    }
                }, 80);
                </script></body></html>""".toByteArray()
            }
            path.endsWith("/artifact") && queryParam("raw") == "1" -> {
                contentType = "image/png"
                pngBytes
            }
            path.endsWith("/artifact") -> {
                val p = queryParam("path")
                val fileComments = JSONArray()
                comments.filter { it.optString("target_path") == p }.forEach { fileComments.put(it) }
                if (p.startsWith("http://")) {
                    Thread.sleep(160)
                    val tok = java.util.UUID.randomUUID().toString().replace("-", "") + "0123456789abcdef"
                    JSONObject()
                        .put("path", "http://localhost:18765/")
                        .put("name", "localhost:18765")
                        .put("kind", "url")
                        .put("mime", "text/html; charset=utf-8")
                        .put("preview_path", "preview/$tok/")
                        .put("comments", fileComments)
                        .toString().toByteArray()
                } else if (p.endsWith(".png")) {
                    JSONObject()
                        .put("path", p)
                        .put("name", "diagram.png")
                        .put("kind", "image")
                        .put("size", pngBytes.size)
                        .put("mime", "image/png")
                        .put("comments", fileComments)
                        .toString().toByteArray()
                } else if (p.endsWith("dark-page.html")) {
                    Thread.sleep(180)
                    val ver = darkHtmlVersion.get()
                    val darkHtml = "<!doctype html><html><head><title>Dark Demo v$ver</title><style>html,body{margin:0;height:100%;background:#182238;color:#fff;font-family:sans-serif;padding:24px}</style></head><body><h1>Dark Loaded Page v$ver</h1></body></html>"
                    JSONObject()
                        .put("path", p)
                        .put("name", "dark-page.html")
                        .put("kind", "html")
                        .put("size", darkHtml.toByteArray().size)
                        .put("mime", "text/html")
                        .put("content", darkHtml)
                        .put("comments", fileComments)
                        .toString().toByteArray()
                } else {
                    JSONObject()
                        .put("path", p)
                        .put("name", "long-page.html")
                        .put("kind", "html")
                        .put("size", longHtml.toByteArray().size)
                        .put("mime", "text/html")
                        .put("content", longHtml)
                        .put("comments", fileComments)
                        .toString().toByteArray()
                }
            }
            else -> JSONObject().toString().toByteArray()
        }

        val out = client.getOutputStream()
        val head = "HTTP/1.1 200 OK\r\nContent-Type: $contentType\r\nContent-Length: ${respBytes.size}\r\nConnection: close\r\n\r\n"
        out.write(head.toByteArray())
        out.write(respBytes)
        out.flush()
    }

    override fun close() {
        runCatching { socket.close() }
        pool.shutdownNow()
    }
}
