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
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.PixelMap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import java.io.ByteArrayOutputStream
import java.io.File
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
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin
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

    private fun saveDeviceScreenshot(name: String) {
        rule.waitForIdle()
        val dir = File(rule.activity.getExternalFilesDir(null), "studio-ui-qa").apply { mkdirs() }
        val bitmap = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation()
            .uiAutomation.takeScreenshot()
        assertNotNull("Expected emulator screenshot for $name", bitmap)
        File(dir, name).outputStream().use { out ->
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
        }
    }

    @Test
    fun headerMenuNeverShowsBackgroundRoomStatusBadges() {
        val context = rule.activity
        val api = Hub(context, server.origin).Api("node-1", ImageCache())
        var status by mutableStateOf<RoomStatus?>(RoomStatus(RoomSignal.Working))
        var menuTaps by mutableIntStateOf(0)
        rule.setContent {
            MaterialTheme(colorScheme = lightColorScheme(primary = Ink, background = Paper, onBackground = Ink)) {
                Chat(
                    room = server.room,
                    api = api,
                    id = "menu-no-badge-regression",
                    notice = "",
                    menu = { menuTaps++ },
                    edit = {},
                    otherStatus = status,
                    refresh = {},
                    afterAction = {},
                )
            }
        }
        val menuLabel = context.getString(R.string.studio_list)
        val menu = rule.onNodeWithContentDescription(menuLabel).assertIsDisplayed()
        val host = rule.onNodeWithTag("headerMenuBadgeHost", useUnmergedTree = true)
        val density = rule.density.density
        val hostBounds = host.fetchSemanticsNode().boundsInRoot
        assertEquals("menu host width", 48f, hostBounds.width / density, 0.8f)
        assertEquals("menu host height", 48f, hostBounds.height / density, 0.8f)
        for ((signal, descriptionRes) in listOf(
            RoomSignal.Working to R.string.room_working,
            RoomSignal.Unread to R.string.room_unread,
            RoomSignal.Question to R.string.room_question,
            RoomSignal.Error to R.string.status_error,
            RoomSignal.Delivery to R.string.room_delivery,
        )) {
            rule.runOnUiThread { status = RoomStatus(signal) }
            rule.waitForIdle()
            rule.onAllNodesWithContentDescription(context.getString(descriptionRes), useUnmergedTree = true)
                .assertCountEquals(0)
            val pixels = host.captureToImage().toPixelMap()
            for (y in 0 until pixels.height) for (x in 0 until pixels.width) {
                val c = pixels[x, y]
                val orange = c.red > 0.7f && c.green > 0.25f && c.green < 0.7f && c.blue < 0.35f && c.alpha > 0.5f
                val green = c.green > 0.45f && c.green > c.red * 1.7f && c.green > c.blue * 1.25f && c.alpha > 0.5f
                val gold = c.red > 0.65f && c.green > 0.45f && c.blue < 0.75f && c.red > c.blue * 1.35f && c.alpha > 0.5f
                val red = c.red > 0.65f && c.green < 0.35f && c.blue < 0.4f && c.alpha > 0.5f
                assertTrue("Header menu must not paint a $signal badge pixel at ($x,$y)", !orange && !green && !gold && !red)
            }
        }
        menu.performClick()
        rule.waitForIdle()
        assertEquals("Menu stays clickable without a background badge", 1, menuTaps)
    }

    @Test
    fun ellipsisOpensManagePanelDirectlyAndDrawerHasNoGuide() {
        val context = rule.activity
        val hub = Hub(context, server.origin)
        val account = Account("reader@example.com", listOf(Node("node-1", "test", true)), false)
        rule.setContent {
            MaterialTheme { Studio(hub, account, HubProfile(server.origin), {}, {}, {}, "") }
        }
        rule.waitUntil(5_000) { server.roomRequests.isNotEmpty() }
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(server.room.name).fetchSemanticsNodes().isNotEmpty()
        }
        rule.waitForIdle()
        rule.onAllNodesWithText(server.room.name).onFirst().performClick()
        val menuLabel = context.getString(R.string.studio_list)
        rule.waitUntil(5_000) {
            rule.onAllNodesWithContentDescription(menuLabel).fetchSemanticsNodes().isNotEmpty()
        }

        // 1) Drawer bottom must no longer show the guide link.
        rule.onNodeWithContentDescription(menuLabel).performClick()
        val closeDrawer = context.getString(R.string.collapse_drawer)
        rule.waitUntil(5_000) {
            rule.onAllNodesWithContentDescription(closeDrawer).fetchSemanticsNodes().isNotEmpty()
        }
        rule.waitForIdle()
        rule.onAllNodesWithText(context.getString(R.string.guide), substring = true).assertCountEquals(0)
        rule.onAllNodesWithContentDescription(context.getString(R.string.switch_node)).fetchSemanticsNodes()
        saveDeviceScreenshot("drawer-bottom.png")
        rule.onNodeWithContentDescription(closeDrawer).performClick()
        rule.waitUntil(5_000) {
            rule.onAllNodesWithContentDescription(closeDrawer).fetchSemanticsNodes().isEmpty()
        }

        // 2) The top-right ellipsis opens the management panel immediately, with no secondary menu.
        val manageLabel = context.getString(R.string.manage_studio)
        rule.onNodeWithContentDescription(manageLabel).performClick()
        val studioNameLabel = context.getString(R.string.studio_name)
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(studioNameLabel).fetchSemanticsNodes().isNotEmpty()
        }
        rule.waitForIdle()
        rule.onAllNodesWithText(manageLabel).assertCountEquals(0)
        val nameInput = rule.onNode(hasSetTextAction() and hasText(server.room.name))
        nameInput.assertIsDisplayed()
        val archiveLabel = context.getString(R.string.archive_studio)
        val saveLabel = context.getString(R.string.save_changes)
        val archiveButton = rule.onNode(hasText(archiveLabel) and hasClickAction())
        val saveButton = rule.onNode(hasText(saveLabel) and hasClickAction())
        archiveButton.assertIsDisplayed()
        saveButton.assertIsDisplayed()
        val density = rule.density.density
        val archiveBox = archiveButton.fetchSemanticsNode().boundsInRoot
        val saveBox = saveButton.fetchSemanticsNode().boundsInRoot
        assertTrue("Archive should sit to the left of Save in one row",
            archiveBox.left < saveBox.left && abs(archiveBox.center.y - saveBox.center.y) < 12f * density)
        saveDeviceScreenshot("manage-panel.png")

        // Bottom actions remain visible and usable on the Pin tab as well.
        rule.onNodeWithText(context.getString(R.string.pin)).performClick()
        rule.waitForIdle()
        archiveButton.assertIsDisplayed()
        saveButton.assertIsDisplayed()

        // 3) Edited name survives canceling the archive confirmation, then confirm closes the panel and archives.
        val editedName = "重命名中的工作室"
        nameInput.performTextReplacement(editedName)
        rule.waitForIdle()
        archiveButton.performClick()
        val cancelLabel = context.getString(R.string.cancel)
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(cancelLabel).fetchSemanticsNodes().isNotEmpty()
        }
        rule.waitForIdle()
        saveDeviceScreenshot("archive-confirm.png")
        rule.onNodeWithText(cancelLabel).performClick()
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(cancelLabel).fetchSemanticsNodes().isEmpty()
        }
        rule.waitForIdle()
        assertTrue("Cancel must not call archive", server.archiveRequests.isEmpty())
        rule.onNode(hasSetTextAction() and hasText(editedName)).assertIsDisplayed()
        archiveButton.assertIsDisplayed()
        saveButton.assertIsDisplayed()

        archiveButton.performClick()
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(cancelLabel).fetchSemanticsNodes().isNotEmpty()
        }
        rule.onNode(hasText(context.getString(R.string.archive)) and hasClickAction()).performClick()
        rule.waitUntil(5_000) { server.archiveRequests.isNotEmpty() }
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(studioNameLabel).fetchSemanticsNodes().isEmpty()
        }
        assertEquals(listOf("/rooms/room-1/archive"), server.archiveRequests.toList())
    }

    @Test
    fun homeKeepsNodeBarAndStudiosHeaderFixedWhileListScrolls() {
        server.extraRoomCount = 24
        val context = rule.activity
        val hub = Hub(context, server.origin)
        val account = Account(
            "reader@example.com",
            listOf(Node("node-1", "mini4", true), Node("node-2", "air2", false)),
            false,
        )
        rule.setContent {
            MaterialTheme { Studio(hub, account, HubProfile(server.origin), {}, {}, {}, "") }
        }
        rule.waitUntil(5_000) { server.roomRequests.isNotEmpty() }
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText("滚动工作室 1").fetchSemanticsNodes().isNotEmpty()
        }
        rule.waitForIdle()

        // Home node chips show only name + colored dot; online/offline meaning stays in accessibility semantics.
        rule.onAllNodesWithText(context.getString(R.string.online_dot), substring = true).assertCountEquals(0)
        rule.onAllNodesWithText(context.getString(R.string.offline_dot), substring = true).assertCountEquals(0)
        rule.onAllNodesWithContentDescription(context.getString(R.string.node_online), useUnmergedTree = true)
            .assertCountEquals(1)
        rule.onAllNodesWithContentDescription(context.getString(R.string.node_offline), useUnmergedTree = true)
            .assertCountEquals(1)

        val nodeChip = rule.onNodeWithText("mini4").assertIsDisplayed()
        val studioTitle = rule.onNodeWithText(context.getString(R.string.studios)).assertIsDisplayed()
        val createButton = rule.onNodeWithText(context.getString(R.string.create_studio)).assertIsDisplayed()
        val refreshButton = rule.onNodeWithContentDescription(context.getString(R.string.refresh)).assertIsDisplayed()
        fun boxOf(node: SemanticsNodeInteraction) = node.fetchSemanticsNode().boundsInRoot
        val before = listOf(boxOf(nodeChip), boxOf(studioTitle), boxOf(createButton), boxOf(refreshButton))
        saveDeviceScreenshot("home-top.png")

        rule.onNode(hasScrollToIndexAction()).performScrollToIndex(15)
        rule.waitForIdle()
        rule.onNodeWithText("滚动工作室 14").assertIsDisplayed()
        val after = listOf(boxOf(nodeChip), boxOf(studioTitle), boxOf(createButton), boxOf(refreshButton))
        for ((index, pair) in before.zip(after).withIndex()) {
            assertEquals("Fixed header $index moved horizontally", pair.first.left, pair.second.left, 0.5f)
            assertEquals("Fixed header $index moved vertically", pair.first.top, pair.second.top, 0.5f)
            assertEquals("Fixed header $index changed height", pair.first.height, pair.second.height, 0.5f)
        }
        nodeChip.assertIsDisplayed()
        studioTitle.assertIsDisplayed()
        createButton.assertIsDisplayed()
        refreshButton.assertIsDisplayed()
        saveDeviceScreenshot("home-scrolled.png")
    }

    @Test
    fun roomBadgesShareCenteredSlotAndWorkingDiameter() {
        server.statusRooms = true
        val context = rule.activity
        val hub = Hub(context, server.origin)
        val account = Account("reader@example.com", listOf(Node("node-1", "test", true)), false)
        rule.setContent {
            MaterialTheme { Studio(hub, account, HubProfile(server.origin), {}, {}, {}, "") }
        }
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText("Working studio").fetchSemanticsNodes().isNotEmpty()
        }
        rule.waitForIdle()
        rule.onNodeWithText("Working studio").performClick()
        val menuLabel = context.getString(R.string.studio_list)
        rule.waitUntil(5_000) {
            rule.onAllNodesWithContentDescription(menuLabel).fetchSemanticsNodes().isNotEmpty()
        }
        rule.onNodeWithContentDescription(menuLabel).performClick()
        val working = rule.onNodeWithContentDescription(context.getString(R.string.room_working), useUnmergedTree = true)
        val question = rule.onNodeWithContentDescription(context.getString(R.string.room_question), useUnmergedTree = true)
        val unread = rule.onNodeWithContentDescription(context.getString(R.string.room_unread), useUnmergedTree = true)
        rule.waitUntil(5_000) {
            listOf(R.string.room_working, R.string.room_question, R.string.room_unread).all { res ->
                rule.onAllNodesWithContentDescription(context.getString(res), useUnmergedTree = true)
                    .fetchSemanticsNodes().isNotEmpty()
            }
        }
        rule.waitForIdle()
        Thread.sleep(650)
        rule.waitForIdle()
        saveDeviceScreenshot("drawer-status-badges.png")

        val density = rule.density.density
        working.assert(hasTestTag("roomBadgeShape"))
        question.assert(hasTestTag("roomBadgeShape"))
        unread.assert(hasTestTag("roomBadgeShape"))
        val workingBounds = working.fetchSemanticsNode().boundsInRoot
        val questionBounds = question.fetchSemanticsNode().boundsInRoot
        val unreadBounds = unread.fetchSemanticsNode().boundsInRoot
        assertEquals("Working ring diameter X", 11f, workingBounds.width / density, 0.4f)
        assertEquals("Working ring diameter Y", 11f, workingBounds.height / density, 0.4f)
        assertEquals("Question badge diameter", 13f, questionBounds.width / density, 0.4f)
        assertEquals("Question badge height", 13f, questionBounds.height / density, 0.4f)
        assertEquals("Unread dot diameter", 7.5f, unreadBounds.width / density, 0.4f)
        assertEquals("Unread dot height", 7.5f, unreadBounds.height / density, 0.4f)
        val centers = listOf(workingBounds.center.x, questionBounds.center.x, unreadBounds.center.x)
        assertTrue("Status icons must share centerX within 1px in sidebar: $centers",
            centers.maxOrNull()!! - centers.minOrNull()!! <= 1f)
    }

    @Test
    fun messagesOverFiveRenderedLinesDefaultCollapseAndExpand() {
        val context = rule.activity
        val api = Hub(context, server.origin).Api("node-1", ImageCache())
        server.messageBody = "这是一条超过五行但少于七百字的长消息，用来验证按实际排版行数默认收起。".repeat(4)
        var mount by mutableIntStateOf(0)
        rule.setContent {
            MaterialTheme {
                androidx.compose.runtime.key(mount) {
                    Chat(server.room, api, "collapse-$mount", "", {}, {}, null, {}, {})
                }
            }
        }
        val expandLabel = context.getString(R.string.expand_full)
        val collapseLabel = context.getString(R.string.collapse)
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(expandLabel).fetchSemanticsNodes().isNotEmpty()
        }
        rule.waitForIdle()
        var tv: MessageTextView? = null
        rule.runOnIdle {
            tv = findDialogViews(MessageTextView::class.java).firstOrNull { it.text?.contains("默认收起") == true }
        }
        assertNotNull("Expected the long bubble TextView", tv)
        assertEquals("Messages over five rendered lines should default to five lines", 5, tv!!.maxLines)
        val collapsedLines = tv!!.layout?.lineCount ?: 0
        assertTrue("TextView layout should retain full total lines while maxLines=5 (was $collapsedLines)", collapsedLines > 5)
        val collapsedHeight = tv!!.height
        saveDeviceScreenshot("message-collapsed-5-lines.png")
        rule.onNodeWithText(expandLabel).performClick()
        rule.waitForIdle()
        rule.onNodeWithText(collapseLabel).assertExists()
        rule.runOnIdle {
            tv = findDialogViews(MessageTextView::class.java).firstOrNull { it.text?.contains("默认收起") == true }
        }
        assertEquals("Expand should remove the line cap", Int.MAX_VALUE, tv!!.maxLines)
        assertTrue("Expanded content should have more than five rendered lines", (tv!!.layout?.lineCount ?: 0) > 5)
        val expandedHeight = tv!!.height
        assertTrue("Expanded message should be taller than its five-line preview (collapsed=$collapsedHeight expanded=$expandedHeight)",
            expandedHeight > collapsedHeight)
        saveDeviceScreenshot("message-expanded.png")
        rule.onNodeWithText(collapseLabel).performClick()
        rule.waitForIdle()
        rule.runOnIdle {
            tv = findDialogViews(MessageTextView::class.java).firstOrNull { it.text?.contains("默认收起") == true }
        }
        assertEquals("Collapse should restore the five-line cap", 5, tv!!.maxLines)
        assertEquals("Collapse should restore the five-line height", collapsedHeight, tv!!.height)
        rule.onNodeWithText(expandLabel).assertExists()

        rule.runOnIdle {
            server.messageBody = "这是一条短消息。"
            mount++
        }
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(expandLabel).fetchSemanticsNodes().isEmpty()
        }
        rule.waitForIdle()
        rule.onAllNodesWithText(expandLabel).assertCountEquals(0)
        rule.onAllNodesWithText(collapseLabel).assertCountEquals(0)
        rule.runOnIdle {
            tv = findDialogViews(MessageTextView::class.java).firstOrNull { it.text?.contains("这是一条短消息") == true }
        }
        assertNotNull("Expected the short message TextView", tv)
        assertTrue("Short message should render within five lines", (tv!!.layout?.lineCount ?: 0) in 1..5)

        rule.runOnIdle {
            server.messageBody = "第一行\n\n第二行\n\n第三行\n\n第四行\n\n第五行"
            mount++
        }
        Thread.sleep(350)
        rule.waitForIdle()
        rule.onAllNodesWithText(expandLabel).assertCountEquals(0)
        rule.onAllNodesWithText(collapseLabel).assertCountEquals(0)
        rule.runOnIdle {
            tv = findDialogViews(MessageTextView::class.java).firstOrNull { it.text?.contains("第五行") == true }
        }
        assertNotNull("Expected the five-paragraph message TextView", tv)
        rule.runOnIdle {
            val layout = tv!!.layout
            val content = tv!!.text
            var nonBlank = 0
            var fifthPhysicalLine = -1
            for (line in 0 until layout.lineCount) {
                var hasText = false
                for (i in layout.getLineStart(line) until minOf(layout.getLineEnd(line), content.length)) {
                    if (!content[i].isWhitespace()) {
                        hasText = true
                        break
                    }
                }
                if (hasText) {
                    nonBlank++
                    if (nonBlank == 5) fifthPhysicalLine = line
                }
            }
            assertEquals("Five short paragraphs contain five non-blank text lines", 5, nonBlank)
            assertEquals("Five paragraphs stay fully expanded", Int.MAX_VALUE, tv!!.maxLines)
            assertTrue("Fifth paragraph must be fully visible",
                fifthPhysicalLine >= 0 && tv!!.height >= layout.getLineBottom(fifthPhysicalLine) - 1)
        }

        rule.runOnIdle {
            server.messageBody = "第一行\n\n第二行\n\n第三行\n\n第四行\n\n第五行\n\n第六行"
            mount++
        }
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(expandLabel).fetchSemanticsNodes().isNotEmpty()
        }
        rule.waitForIdle()
        rule.onNodeWithText(expandLabel).assertExists()
        rule.runOnIdle {
            tv = findDialogViews(MessageTextView::class.java).firstOrNull { it.text?.contains("第六行") == true }
            assertNotNull("Expected the six-paragraph message TextView", tv)
            val layout = tv!!.layout
            val content = tv!!.text
            var nonBlank = 0
            var fifthPhysicalLine = -1
            var sixthPhysicalLine = -1
            for (line in 0 until layout.lineCount) {
                var hasText = false
                for (i in layout.getLineStart(line) until minOf(layout.getLineEnd(line), content.length)) {
                    if (!content[i].isWhitespace()) {
                        hasText = true
                        break
                    }
                }
                if (hasText) {
                    nonBlank++
                    if (nonBlank == 5) fifthPhysicalLine = line
                    if (nonBlank == 6) sixthPhysicalLine = line
                }
            }
            assertEquals("Six short paragraphs contain six non-blank text lines", 6, nonBlank)
            assertEquals("Collapsed preview exposes through the fifth non-blank physical line",
                fifthPhysicalLine + 1, tv!!.maxLines)
            assertTrue("Fifth paragraph must be fully visible in six-paragraph preview: " +
                "maxLines=${tv!!.maxLines} height=${tv!!.height} fifthPhysical=$fifthPhysicalLine " +
                "fifthBottom=${layout.getLineBottom(fifthPhysicalLine)} sixthTop=${layout.getLineTop(sixthPhysicalLine)} " +
                "layoutLines=${layout.lineCount} layoutHeight=${layout.height}",
                fifthPhysicalLine >= 0 && tv!!.height >= layout.getLineBottom(fifthPhysicalLine) - 1)
            assertTrue("Sixth paragraph must stay hidden below the preview",
                sixthPhysicalLine >= 0 && layout.getLineTop(sixthPhysicalLine) >= tv!!.height - 1)
        }
    }

    @Test
    fun roomSignalsSurviveUnchangedResponsesAndReportOnceWhileVisible() {
        val context = rule.activity
        val hub = Hub(context, server.origin)
        val account = Account("reader@example.com", listOf(Node("node-1", "test", true)), false)
        rule.setContent {
            MaterialTheme {
                Studio(hub, account, HubProfile(server.origin), {}, {}, {}, "")
            }
        }
        rule.waitUntil(5000) { server.roomRequests.size >= 2 }
        assertEquals(listOf("", "abc"), server.roomRequests.take(2))
        rule.onNodeWithContentDescription(context.getString(R.string.room_working)).assertExists()
        rule.onNodeWithContentDescription(context.getString(R.string.room_unread)).assertExists()
        assertTrue(server.seenRequests.isEmpty())
        rule.onNodeWithText(server.room.name).performClick()
        rule.waitUntil(5000) { server.seenRequests.isNotEmpty() }
        rule.onNodeWithContentDescription(context.getString(R.string.studio_list)).performClick()
        rule.onAllNodesWithContentDescription(context.getString(R.string.room_unread)).assertCountEquals(0)
        rule.onAllNodesWithText(server.room.name).onLast().performClick()
        val scenario = rule.activityRule.scenario
        scenario.moveToState(androidx.lifecycle.Lifecycle.State.CREATED)
        Thread.sleep(150)
        val stopped = server.roomRequests.size
        Thread.sleep(1800)
        assertEquals(stopped, server.roomRequests.size)
        scenario.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED)
        rule.waitUntil(5000) { server.roomRequests.size > stopped }
        rule.waitForIdle()
        assertEquals(listOf(101L), server.seenRequests.toList())
        assertEquals("abc", server.roomRequests.last())
    }

    private fun pinFixture(id: Long) = Pin(id, "message", messageId = 6 + id, kind = "message", title = "Pin-$id")

    @Test
    fun oldPinOpensSeparatelyAndCanBeUnpinnedAndPinnedAgain() {
        val context = rule.activity
        val api = Hub(context, server.origin).Api("node-1", ImageCache())
        val pin = pinFixture(1).copy(title = "Codex #7 · 创建客户资料")
        val label = "创建客户资料"
        var room by mutableStateOf(server.room.copy(pins = listOf(pin)))
        val drawer = context.getSharedPreferences("pin_drawer", 0)
        val key = api.pinDrawerKey(room.id)
        drawer.edit().remove(key).apply()
        var mount by mutableStateOf(0)
        rule.setContent {
            androidx.compose.runtime.key(mount) {
            Chat(room, api, "pin-test", "", {}, {}, null, {}, {}, onPinsChanged = { room = it })
            }
        }

        rule.onNodeWithContentDescription(context.getString(R.string.pin_collapse)).performClick()
        rule.runOnIdle {
            assertTrue(drawer.getBoolean(key, false))
            mount++
        }
        rule.onNodeWithText(label).assertDoesNotExist()
        rule.onNodeWithContentDescription(context.getString(R.string.pin_expand))
            .assertWidthIsEqualTo(58.dp).assertHeightIsEqualTo(29.dp).performClick()
        val close = context.getString(R.string.close_reader)
        val more = context.getString(R.string.viewer_more_actions)
        fun open() {
            rule.onNodeWithText(label).assertWidthIsEqualTo(72.dp).performClick()
            rule.waitUntil(5_000) { rule.onAllNodesWithContentDescription(close).fetchSemanticsNodes().isNotEmpty() }
        }
        open()
        rule.onNodeWithContentDescription(close).performClick()
        open()
        assertEquals(1L, server.olderRequests.get())
        rule.onNodeWithContentDescription(more).performClick()
        rule.onNodeWithText(context.getString(R.string.unpin)).performClick()
        rule.waitUntil(5_000) { room.pins.isEmpty() }
        assertEquals("pins/delete", server.pinRequests.single().first)
        assertEquals(1L, server.pinRequests.single().second.getLong("id"))
        server.pinReply = listOf(pin)
        rule.onNodeWithContentDescription(more).performClick()
        rule.onNodeWithText(context.getString(R.string.pin)).performClick()
        rule.waitUntil(5_000) { room.pins == listOf(pin) }
        assertEquals("pins", server.pinRequests.last().first)
        assertEquals(7L, server.pinRequests.last().second.getLong("message_id"))
        assertEquals("Codex #7 · Older message", server.pinRequests.last().second.getString("title"))
        rule.onNodeWithContentDescription(close).performClick()
        rule.onNodeWithText(label).assertIsDisplayed()
        assertEquals(1L, server.olderRequests.get())
    }

    @Test
    fun drawerScrollsAfterFivePinsAndRestoresArtifactMenu() {
        val context = rule.activity
        val api = Hub(context, server.origin).Api("node-1", ImageCache())
        val document = Pin(6, "artifact", 101, "/tmp/plan.md", "doc", "codex", line = 5, endLine = 8, title = "plan.md")
        val messages = (1L..5L).map(::pinFixture)
        var room by mutableStateOf(server.room.copy(pins = messages + document))
        context.getSharedPreferences("pin_drawer", 0).edit().remove(api.pinDrawerKey(room.id)).apply()
        rule.setContent {
            Chat(room, api, "scroll-test", "", {}, {}, null, {}, {}, onPinsChanged = { room = it })
        }
        val widths = listOf(72, 66, 76, 68, 74)
        val rows = messages.mapIndexed { index, pin ->
            rule.onNodeWithText(pin.title).assertIsDisplayed().assertWidthIsEqualTo(widths[index].dp).assertHeightIsEqualTo(29.dp)
                .fetchSemanticsNode().boundsInRoot
        }
        val footer = rule.onNodeWithContentDescription(context.getString(R.string.pin_collapse))
            .assertWidthIsEqualTo(46.dp).assertHeightIsEqualTo(23.dp).fetchSemanticsNode().boundsInRoot
        (rows + footer).zipWithNext().forEach { (above, below) ->
            assertEquals(above.bottom, below.top, 0.5f)
            assertEquals(above.right, below.right, 0.5f)
        }
        rule.onNodeWithText(document.title).assertIsNotDisplayed()
        rule.onNode(hasScrollToIndexAction() and hasAnyDescendant(hasText(messages.first().title))).performScrollToIndex(5)
        rule.onNodeWithText(document.title).assertWidthIsEqualTo(64.dp).performClick()
        val more = hasContentDescription(context.getString(R.string.viewer_more_actions)) and isEnabled()
        rule.waitUntil(5_000) { rule.onAllNodes(more).fetchSemanticsNodes().isNotEmpty() }
        rule.onNode(more).performClick()
        server.pinReply = messages
        rule.onNodeWithText(context.getString(R.string.unpin)).performClick()
        rule.waitUntil(5_000) { room.pins == messages }
        assertEquals(6L, server.pinRequests.single().second.getLong("id"))
        rule.onNode(more).performClick()
        server.pinReply = messages + document
        rule.onNodeWithText(context.getString(R.string.pin)).performClick()
        rule.waitUntil(5_000) { room.pins == messages + document }
        val body = server.pinRequests.last().second
        assertEquals("artifact", body.getString("target_type"))
        assertEquals(document.path, body.getString("path"))
        assertEquals(document.sender, body.getString("sender"))
        assertEquals(document.kind, body.getString("kind"))
        assertEquals(document.line, body.getInt("line"))
        assertEquals(document.endLine, body.getInt("end_line"))
    }

    @Test
    fun activeTicketExtendsLeftAndLeavesThreeOpenNotches() {
        val pins = (1L..3L).map(::pinFixture)
        val selected = pins.last()
        rule.setContent {
            androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.screen(Paper)) {
                PinDrawer(pins, server.origin, selected.toEntry(), {})
            }
        }
        val ticket = rule.onNodeWithText(selected.title).assertWidthIsEqualTo(81.dp)
            .captureToImage().toPixelMap()
        for (i in 1..3) {
            assertEquals(Paper.toArgb(), ticket[0, ticket.height * i / 4].toArgb())
        }
        assertEquals(0xFFFBDE92.toInt(), ticket[ticket.width - 1, ticket.height / 2].toArgb())
        val second = rule.onNodeWithText(pins[1].title).captureToImage().toPixelMap()
        assertEquals(0xFF4F4643.toInt(), second[second.width - 1, second.height / 2].toArgb())
    }

    @Test
    fun pinManagerReordersOnDropRemovesAndOpens() {
        val context = rule.activity
        val api = Hub(context, server.origin).Api("node-1", ImageCache())
        val pins = listOf(pinFixture(1).copy(title = "Codex #7 · 创建客户资料"), pinFixture(2), pinFixture(3))
        var room by mutableStateOf(server.room.copy(pins = pins))
        var opened: Pin? = null
        rule.setContent {
            MemberEditor(api, room, listOf(room), {}, { room = it }, { opened = it }, saved = {})
        }
        val membersTab = rule.onNodeWithText(context.getString(R.string.agent_members))
        val pinsTab = rule.onNodeWithText(context.getString(R.string.pin) + " (3)")
        membersTab.assertIsSelected()
        pinsTab.assertIsNotSelected().performClick()
        pinsTab.assertIsSelected()
        membersTab.assertIsNotSelected()
        rule.onNodeWithText(pins.first().title).assertIsDisplayed()
        fun grip(pin: Pin) = rule.onNodeWithContentDescription(context.getString(R.string.pin_drag, pin.title))
        val distance = grip(pins.last()).fetchSemanticsNode().boundsInRoot.top -
            grip(pins.first()).fetchSemanticsNode().boundsInRoot.top
        val next = listOf(pins[1], pins[2], pins[0])
        server.pinReply = next
        grip(pins.first()).performTouchInput { swipe(center, center + Offset(0f, distance), 450L) }
        rule.waitUntil(5_000) { room.pins == next }
        assertEquals("pins/reorder", server.pinRequests.single().first)
        assertEquals("[2,3,1]", server.pinRequests.single().second.getJSONArray("ids").toString())
        server.pinReply = next.drop(1)
        rule.onNodeWithContentDescription(context.getString(R.string.remove_named, next.first().title)).performClick()
        rule.waitUntil(5_000) { room.pins == next.drop(1) }
        assertEquals(2L, server.pinRequests.last().second.getLong("id"))
        rule.onNodeWithText(next.last().title).performClick()
        rule.runOnIdle { assertEquals(next.last(), opened) }
    }

    @Test
    fun clearDraftRemovesAttachmentsCommentsAndStickyMention() {
        val id = "clear-draft"
        val prefs = rule.activity.getSharedPreferences("mentions", 0)
        prefs.edit().putString(id, "codex").apply()
        lateinit var draft: Draft
        rule.setContent {
            draft = rememberDraft(server.room, id)
            Composer(server.room, draft, androidx.compose.ui.Modifier, id) { _, _, _, _ -> error("Unexpected send") }
        }
        val clear = rule.onNodeWithContentDescription(rule.activity.getString(R.string.clear_draft))
        rule.runOnIdle {
            assertTrue(draft.field.text.isNotEmpty())
            draft.comments = listOf(Note(3, 7, "codex", 0, 1, 1, 1, "A", "Check"))
            draft.photos = listOf(Photo("pending.mp4", kind = "video", compressing = true))
            draft.expanded = true
        }
        clear.performClick()
        rule.onNodeWithText(rule.activity.getString(R.string.clear_draft_question)).assertIsDisplayed()
        rule.onNodeWithText(rule.activity.getString(R.string.cancel)).performClick()
        rule.runOnIdle {
            assertEquals("@Codex ", draft.field.text.toString())
            assertTrue(draft.comments.size == 1 && draft.photos.single().compressing && draft.expanded)
            assertEquals("codex", prefs.getString(id, null))
        }
        clear.performClick()
        rule.onNodeWithText(rule.activity.getString(R.string.clear)).performClick()
        rule.runOnIdle {
            assertTrue(draft.field.text.isEmpty() && draft.photos.isEmpty() && draft.comments.isEmpty())
            assertTrue(!prefs.contains(id) && !draft.expanded)
        }
        clear.assertDoesNotExist()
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
                    otherStatus = null,
                    refresh = { currentRoom = currentRoom.copy(revision = currentRoom.revision + 1) },
                    afterAction = {},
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
                evalJs(wv, "String(document.querySelectorAll('.sw-text-mark').length)") == "1" &&
                evalJs(wv, "String(document.querySelectorAll('.sw-pin').length)") == "0"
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
        val dismissLabel = context.getString(R.string.dismiss)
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
                        onBack = { activeReq = null },
                    )
                }
            }
        }
        rule.waitForIdle()

        val uiAuto = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().uiAutomation
        rule.mainClock.autoAdvance = false

        data class FrameSample(
            val dtMs: Long,
            val dark: Int,
            val white: Int,
            val total: Int,
            val centerInk: Int,
            val closeChecked: Boolean,
            val closeInk: Int,
            val closeWhite: Int,
            val outsideStageMaxDelta: Int,
        )

        fun tryScreenBounds(matcher: SemanticsMatcher): androidx.compose.ui.geometry.Rect? = try {
            val n = rule.onNode(matcher).fetchSemanticsNode()
            androidx.compose.ui.geometry.Rect(
                n.positionOnScreen,
                androidx.compose.ui.geometry.Size(n.size.width.toFloat(), n.size.height.toFloat()),
            )
        } catch (_: Throwable) {
            null
        }

        fun assertSmoothOpen(tag: String, req: ArtifactRequest) {
            rule.runOnUiThread { activeReq = null }
            repeat(4) { rule.mainClock.advanceTimeBy(16L) }
            Thread.sleep(120)

            val openGate = CountDownLatch(1)
            server.artifactOpenGate = openGate
            val samples = mutableListOf<FrameSample>()
            var cachedCloseBounds: androidx.compose.ui.geometry.Rect? = null
            var cachedMoreBounds: androidx.compose.ui.geometry.Rect? = null
            var cachedStageBounds: androidx.compose.ui.geometry.Rect? = null
            var baselineOutsidePixels: Map<Pair<Int, Int>, Int>? = null
            val moreLabel = context.getString(R.string.viewer_more_actions)
            val t0 = android.os.SystemClock.uptimeMillis()

            try {
                rule.runOnUiThread { activeReq = req }
                var preReleaseFramesWithHeader = 0

                repeat(68) { step ->
                    if (step == 25 || step == 38) {
                        rule.runOnUiThread {
                            currentRoom = currentRoom.copy(revision = currentRoom.revision + 1)
                        }
                    }
                    rule.mainClock.advanceTimeBy(20L)
                    if (cachedCloseBounds == null) {
                        cachedCloseBounds = tryScreenBounds(hasContentDescription(dismissLabel))
                    }
                    if (cachedMoreBounds == null) {
                        cachedMoreBounds = tryScreenBounds(hasContentDescription(moreLabel))
                    }
                    if (cachedStageBounds == null) {
                        cachedStageBounds = tryScreenBounds(hasTestTag("artifact-stage-box"))
                    }
                    val bmp = uiAuto.takeScreenshot()
                    val dt = android.os.SystemClock.uptimeMillis() - t0
                    if (bmp != null) {
                        var darkCount = 0
                        var whiteCount = 0
                        var total = 0
                        val sb = cachedStageBounds
                        val yStart = sb?.top?.toInt()?.plus(16)?.coerceIn(0, bmp.height - 1) ?: (bmp.height * 0.20f).toInt()
                        val yEnd = sb?.bottom?.toInt()?.minus(16)?.coerceIn(yStart + 1, bmp.height) ?: (bmp.height * 0.80f).toInt()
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
                        // Sample actual top-bar Close (X) button screen rect: both dark icon ink AND white header background
                        // must remain intact on every frame so neither pure-white nor webpage-background WebView overdraw leaks!
                        var closeInk = 0
                        var closeWhite = 0
                        val cb = cachedCloseBounds
                        if (cb != null) {
                            val x0 = cb.left.toInt().coerceIn(0, bmp.width - 1)
                            val x1 = cb.right.toInt().coerceIn(x0 + 1, bmp.width)
                            val y0 = cb.top.toInt().coerceIn(0, bmp.height - 1)
                            val y1 = cb.bottom.toInt().coerceIn(y0 + 1, bmp.height)
                            for (y in y0 until y1 step 2) {
                                for (x in x0 until x1 step 2) {
                                    val px = bmp.getPixel(x, y)
                                    val r = AndroidColor.red(px)
                                    val g = AndroidColor.green(px)
                                    val b = AndroidColor.blue(px)
                                    if (r < 95 && g < 95 && b < 115) closeInk++
                                    if (r > 244 && g > 244 && b > 244) closeWhite++
                                }
                            }
                        }
                        // Compare non-gesture pixels strictly outside stageBounds (top status bar, InspectorHeader's
                        // guaranteed 24.dp safety gap left of `...`, plus bottom system bar band when bottom inset > 0)
                        // against the settled pre-WebView loading baseline (captured while /artifact is still gated!).
                        var outsideMaxDelta = 0
                        val mb = cachedMoreBounds
                        if (cb != null && mb != null && sb != null) {
                            val coords = buildList {
                                val topInsetY = (cb.top.toInt() / 2).coerceIn(4, maxOf(4, sb.top.toInt() - 4))
                                val headerBgY = ((cb.top + cb.bottom) * 0.5f).toInt().coerceIn(0, maxOf(0, sb.top.toInt() - 4))
                                val safetyGapX = (mb.left.toInt() - 10).coerceIn(8, bmp.width - 8)
                                add((bmp.width * 0.82f).toInt() to topInsetY)
                                add(safetyGapX to headerBgY)
                                val bottomAvail = bmp.height - sb.bottom.toInt()
                                if (bottomAvail >= 12) {
                                    val bottomY = (sb.bottom.toInt() + bottomAvail / 2).coerceIn(sb.bottom.toInt() + 3, bmp.height - 3)
                                    add((bmp.width * 0.14f).toInt() to bottomY)
                                    add((bmp.width * 0.86f).toInt() to bottomY)
                                }
                            }
                            // Refresh baseline through the settled pre-release loading frames (still before /artifact returns,
                            // so AndroidView does not exist yet, while OS Dialog enter fade has finished settling).
                            if (openGate.count > 0 && preReleaseFramesWithHeader >= 1 && closeInk >= 10 && closeWhite >= 40) {
                                baselineOutsidePixels = coords.associateWith { (x, y) -> bmp.getPixel(x, y) }
                            }
                            baselineOutsidePixels?.forEach { (pt, basePx) ->
                                val curPx = bmp.getPixel(pt.first, pt.second)
                                val dr = abs(AndroidColor.red(curPx) - AndroidColor.red(basePx))
                                val dg = abs(AndroidColor.green(curPx) - AndroidColor.green(basePx))
                                val db = abs(AndroidColor.blue(curPx) - AndroidColor.blue(basePx))
                                outsideMaxDelta = maxOf(outsideMaxDelta, dr, dg, db)
                            }
                        }
                        bmp.recycle()
                        val dialogComposited = samples.isNotEmpty() || centerInk >= 20 || closeInk >= 10 || darkCount > 0
                        if (cb != null && sb != null && dialogComposited) {
                            samples.add(
                                FrameSample(
                                    dtMs = dt,
                                    dark = darkCount,
                                    white = whiteCount,
                                    total = total,
                                    centerInk = centerInk,
                                    closeChecked = true,
                                    closeInk = closeInk,
                                    closeWhite = closeWhite,
                                    outsideStageMaxDelta = outsideMaxDelta,
                                )
                            )
                            if (openGate.count > 0) {
                                preReleaseFramesWithHeader++
                                if (preReleaseFramesWithHeader >= 3) {
                                    openGate.countDown()
                                }
                            }
                        }
                    }
                    Thread.sleep(20)
                }
            } finally {
                openGate.countDown()
                server.artifactOpenGate = null
            }

            val summary = samples.joinToString(" | ") {
                "${it.dtMs}ms:d=${it.dark}/${it.total},c=${it.centerInk},h=${it.closeInk}/${it.closeWhite},out=${it.outsideStageMaxDelta}"
            }
            val firstSpinnerIdx = samples.indexOfFirst { it.dark == 0 && it.centerInk in 20..2500 }
            val firstPaintedIdx = samples.indexOfFirst { it.dark >= (it.total * 0.9f).toInt() }
            assertTrue("$tag captured no post-dialog samples! timeline=$summary", samples.isNotEmpty())
            assertNotNull("$tag never captured pre-WebView outside-stage baseline! timeline=$summary", baselineOutsidePixels)
            assertTrue("$tag never showed loading placeholder! timeline=$summary", firstSpinnerIdx >= 0)
            assertTrue("$tag never rendered dark page! timeline=$summary", firstPaintedIdx >= 0)
            assertTrue(
                "$tag loading placeholder did not precede page paint (spinner=$firstSpinnerIdx, painted=$firstPaintedIdx)! timeline=$summary",
                firstSpinnerIdx < firstPaintedIdx,
            )

            // 0) From the VERY FIRST sampled dialog frame (captured while /artifact was gated in loading==true)
            //    through WebView mount, background fill, and final HTML paint, InspectorHeader Close (X) and all
            //    pixels outside stageBounds must NEVER vanish or be overwritten by WebView!
            for (i in samples.indices) {
                val s = samples[i]
                assertTrue(
                    "$tag top InspectorHeader was missing/overwritten at sample#$i (${s.dtMs}ms, closeInk=${s.closeInk}, closeWhite=${s.closeWhite})! timeline=$summary",
                    s.closeChecked && s.closeInk >= 10 && s.closeWhite >= 40,
                )
                assertTrue(
                    "$tag WebView background leaked outside stageBounds at sample#$i (${s.dtMs}ms, maxDelta=${s.outsideStageMaxDelta})! timeline=$summary",
                    s.outsideStageMaxDelta <= 10,
                )
            }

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
            val pinTop = rule.onNodeWithText(context.getString(R.string.pin)).fetchSemanticsNode().boundsInRoot.top
            assertTrue(pinTop < rule.onNodeWithText(refreshLabel).fetchSemanticsNode().boundsInRoot.top)
            rule.onNodeWithText(refreshLabel).performClick()
            // A JS callback submitted to the outgoing document can be lost during navigation.
            // Wait for the refreshed fixture on the same WebView before inspecting its body.
            rule.waitUntil(5_000) {
                rule.runOnUiThread { htmlWebView!!.title == "Dark Demo v2" }
            }
            assertTrue(evalJs(htmlWebView!!, "document.body ? document.body.innerText : ''").contains("v2"))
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

    @Test
    fun markdownArtifactReservesMoreButtonSlotWithoutShiftingTitleAcrossLoad() {
        val context = rule.activity
        val backLabel = context.getString(R.string.back)
        val infoLabel = context.getString(R.string.item_info)
        val moreLabel = context.getString(R.string.viewer_more_actions)
        val dismissLabel = context.getString(R.string.dismiss)
        val viewSourceLabel = context.getString(R.string.artifact_view_source)
        val copyPathLabel = context.getString(R.string.artifact_copy_path)
        val gate = CountDownLatch(1)
        server.markdownGate = gate

        val hub = Hub(context, server.origin)
        val api = hub.Api("node-1", ImageCache())
        val draft = Draft("")

        fun screenBounds(matcher: SemanticsMatcher): androidx.compose.ui.geometry.Rect {
            val n = rule.onNode(matcher).fetchSemanticsNode()
            return androidx.compose.ui.geometry.Rect(
                n.positionOnScreen,
                androidx.compose.ui.geometry.Size(n.size.width.toFloat(), n.size.height.toFloat()),
            )
        }

        fun assertSameRect(name: String, before: androidx.compose.ui.geometry.Rect, after: androidx.compose.ui.geometry.Rect) {
            val maxDiff = maxOf(
                abs(before.left - after.left),
                abs(before.top - after.top),
                abs(before.right - after.right),
                abs(before.bottom - after.bottom),
            )
            assertTrue("$name rect shifted across load ($before -> $after, maxDiff=$maxDiff)", maxDiff <= 0.5f)
        }

        var activeRequest by mutableStateOf(
            ArtifactRequest(
                path = "/tmp/markdown-artifact-demo-long-filename-check.md",
                sender = "codex",
                messageId = 101L,
                nameHint = "markdown-artifact-demo-long-filename-check.md",
            )
        )

        try {
            rule.setContent {
                MaterialTheme(colorScheme = lightColorScheme(primary = Ink, background = Paper, onBackground = Ink)) {
                    ArtifactViewer(
                        request = activeRequest,
                        api = api,
                        room = server.room,
                        draft = draft,
                        onNavigate = {},
                        onChanged = {},
                        close = {},
                        onBack = {},
                    )
                }
            }
            rule.waitForIdle()

            // 1) Normal path Markdown: while loading == true, "..." slot is ALREADY mounted (disabled),
            //    info (i) is enabled, and all 5 header elements keep identical Rect + truncated text across load!
            rule.onNodeWithContentDescription(moreLabel).assertIsDisplayed().assertIsNotEnabled()
            rule.onNodeWithContentDescription(infoLabel).assertIsDisplayed().assertIsEnabled()
            val backBefore = screenBounds(hasContentDescription(backLabel))
            val titleRectBefore = screenBounds(hasTestTag("inspector-header-title"))
            val infoBefore = screenBounds(hasContentDescription(infoLabel))
            val moreBefore = screenBounds(hasContentDescription(moreLabel))
            val closeBefore = screenBounds(hasContentDescription(dismissLabel))
            val titleBefore = rule.onNodeWithTag("inspector-header-title").fetchSemanticsNode()
                .config[androidx.compose.ui.semantics.SemanticsProperties.Text].first().text

            gate.countDown()
            rule.waitUntil(5_000) {
                runCatching {
                    rule.onNodeWithContentDescription(moreLabel).assertIsEnabled()
                    true
                }.getOrDefault(false)
            }
            rule.waitForIdle()

            val backAfter = screenBounds(hasContentDescription(backLabel))
            val titleRectAfter = screenBounds(hasTestTag("inspector-header-title"))
            val infoAfter = screenBounds(hasContentDescription(infoLabel))
            val moreAfter = screenBounds(hasContentDescription(moreLabel))
            val closeAfter = screenBounds(hasContentDescription(dismissLabel))
            val titleAfter = rule.onNodeWithTag("inspector-header-title").fetchSemanticsNode()
                .config[androidx.compose.ui.semantics.SemanticsProperties.Text].first().text

            assertEquals("Truncated Markdown title changed when artifact loaded!", titleBefore, titleAfter)
            assertSameRect("Back button", backBefore, backAfter)
            assertSameRect("Header title", titleRectBefore, titleRectAfter)
            assertSameRect("Info (i) button", infoBefore, infoAfter)
            assertSameRect("More (...) button", moreBefore, moreAfter)
            assertSameRect("Close (X) button", closeBefore, closeAfter)

            rule.onNodeWithContentDescription(moreLabel).performClick()
            rule.waitUntil(3_000) {
                rule.onAllNodesWithText(viewSourceLabel).fetchSemanticsNodes().isNotEmpty()
            }
            rule.onNodeWithText(copyPathLabel).assertIsDisplayed()

            // 2) Unresolved media/<day>/<file> attachment shortcut: while loading == true, BOTH (i) and (...)
            //    keep their exact reserved slots but stay disabled so internal media/... shorthand is never exposed!
            val mediaGate = CountDownLatch(1)
            server.markdownGate = mediaGate
            rule.runOnUiThread {
                activeRequest = ArtifactRequest(
                    path = "media/2026-12-28/465bfaff-6593-486a-8490-9523dbb490f0.md",
                    sender = "user",
                    messageId = 101L,
                    mediaId = "2026-12-28/465bfaff-6593-486a-8490-9523dbb490f0.md",
                    nameHint = "attached-design-spec-long-filename.md",
                )
            }
            rule.waitForIdle()
            rule.onNodeWithContentDescription(infoLabel).assertIsDisplayed().assertIsNotEnabled()
            rule.onNodeWithContentDescription(moreLabel).assertIsDisplayed().assertIsNotEnabled()
            val mediaTitleRectBefore = screenBounds(hasTestTag("inspector-header-title"))
            val mediaInfoBefore = screenBounds(hasContentDescription(infoLabel))
            val mediaMoreBefore = screenBounds(hasContentDescription(moreLabel))

            mediaGate.countDown()
            rule.waitUntil(5_000) {
                runCatching {
                    rule.onNodeWithContentDescription(infoLabel).assertIsEnabled()
                    rule.onNodeWithContentDescription(moreLabel).assertIsEnabled()
                    true
                }.getOrDefault(false)
            }
            rule.waitForIdle()
            assertSameRect("Media attachment title", mediaTitleRectBefore, screenBounds(hasTestTag("inspector-header-title")))
            assertSameRect("Media attachment Info (i)", mediaInfoBefore, screenBounds(hasContentDescription(infoLabel)))
            assertSameRect("Media attachment More (...)", mediaMoreBefore, screenBounds(hasContentDescription(moreLabel)))
        } finally {
            gate.countDown()
            server.markdownGate = null
        }
    }

    @Test
    fun stackedArtifactBackNavigationPreservesSingleDialogAndMessageDetailScroll() {
        val context = rule.activity
        val backLabel = context.getString(R.string.back)
        val hub = Hub(context, server.origin)
        val api = hub.Api("node-1", ImageCache())
        val draft = Draft("")
        val longBody = (1..65).joinToString("\n\n") { i ->
            "第 $i 段：多层级返回栈长消息滚动保持测试 P-$i"
        }
        val msg = Message(
            id = 101L,
            time = System.currentTimeMillis(),
            from = "codex",
            to = "user",
            body = longBody,
            photos = emptyList(),
            receipt = Delivery("user", "posted", ""),
            deliveries = emptyList(),
            comments = emptyList(),
            batch = emptyList(),
        )

        var stack by mutableStateOf<List<InspectorEntry>>(listOf(InspectorEntry.MessageDetail(101L)))

        fun currentDialogRoots(): List<View> {
            val activityDecor = rule.activity.window.decorView
            val all = runCatching {
                val wmGlobalClass = Class.forName("android.view.WindowManagerGlobal")
                val wmGlobal = wmGlobalClass.getMethod("getInstance").invoke(null)
                val field = wmGlobalClass.getDeclaredField("mViews").apply { isAccessible = true }
                @Suppress("UNCHECKED_CAST")
                (field.get(wmGlobal) as? List<View>).orEmpty()
            }.getOrDefault(emptyList())
            return all.filter { it !== activityDecor }
        }

        rule.setContent {
            MaterialTheme(colorScheme = lightColorScheme(primary = Ink, background = Paper, onBackground = Ink)) {
                if (stack.isNotEmpty()) {
                    InspectorStackHost(
                        stack = stack,
                        messages = listOf(msg),
                        api = api,
                        room = server.room,
                        draft = draft,
                        onInspectBatch = {},
                        onPushArtifact = { req -> stack = stack + InspectorEntry.Artifact(req) },
                        onPopTo = { targetSize -> stack = stack.take(targetSize) },
                        onCloseAll = { stack = emptyList() },
                        onMessageNotesUpdated = { _, _ -> },
                        onArtifactChanged = {},
                    )
                }
            }
        }
        rule.waitForIdle()

        val rootsLayer1 = currentDialogRoots()
        assertEquals("Expected exactly 1 FullscreenDialog window on layer 1", 1, rootsLayer1.size)
        val persistentDialogRoot = rootsLayer1.single()

        // Scroll MessageReader down to the bottom (P-65) before pushing ArtifactViewer on layer 2.
        repeat(7) {
            rule.onNode(isDialog()).performTouchInput {
                swipeUp(startY = bottom * 0.85f, endY = top + height * 0.15f, durationMillis = 180)
            }
            rule.waitForIdle()
        }
        var tvBeforePush: MessageTextView? = null
        rule.runOnIdle {
            tvBeforePush = findDialogViews(MessageTextView::class.java).maxByOrNull { it.height }
        }
        assertNotNull("Expected MessageReader MessageTextView before push", tvBeforePush)
        val locBefore = IntArray(2)
        rule.runOnIdle { tvBeforePush!!.getLocationOnScreen(locBefore) }
        assertTrue(
            "Expected MessageReader to be scrolled far down before push, got top=${locBefore[1]}",
            locBefore[1] < -600,
        )

        // Push layer 2 (Markdown artifact) onto the stack: must reuse the EXACT same Dialog window!
        rule.runOnUiThread {
            stack = stack + InspectorEntry.Artifact(
                ArtifactRequest(
                    path = "/tmp/stack-child.md",
                    sender = "codex",
                    messageId = 101L,
                    nameHint = "stack-child.md",
                )
            )
        }
        rule.waitUntil(5_000) {
            rule.onAllNodesWithTag("inspector-header-title").fetchSemanticsNodes().any { node ->
                node.config[androidx.compose.ui.semantics.SemanticsProperties.Text].any { it.text.contains("stack-child") }
            }
        }
        rule.waitForIdle()
        val rootsLayer2 = currentDialogRoots()
        assertEquals("Expected still exactly 1 FullscreenDialog window on layer 2", 1, rootsLayer2.size)
        assertTrue("Layer 2 push must reuse the identical Dialog window instance!", rootsLayer2.single() === persistentDialogRoot)

        // Pop back to layer 1: same Dialog window stays alive (zero flash to underlying chat activity),
        // and MessageReader's exact bottom scroll position (P-65 screen Y) is preserved!
        rule.onNodeWithContentDescription(backLabel).performClick()
        rule.waitForIdle()
        assertEquals(1, stack.size)
        val rootsAfterPop = currentDialogRoots()
        assertEquals("Expected still 1 FullscreenDialog window after popping layer 2", 1, rootsAfterPop.size)
        assertTrue("Popping layer 2 must keep the identical Dialog window instance!", rootsAfterPop.single() === persistentDialogRoot)

        val locAfter = IntArray(2)
        rule.runOnIdle { tvBeforePush!!.getLocationOnScreen(locAfter) }
        assertTrue(
            "Expected MessageReader bottom scroll preserved across push+pop (before=${locBefore[1]}, after=${locAfter[1]})",
            abs(locAfter[1] - locBefore[1]) <= 4,
        )
    }

    @Test
    fun htmlCrossTagCommentTracksTabVisibilityReloadAndTapOpensComment() {
        val context = rule.activity
        val hub = Hub(context, server.origin)
        val api = hub.Api("node-1", ImageCache())
        val room = server.room
        val draft = Draft("")
        val commentLabel = context.getString(R.string.comment)
        val saveLabel = context.getString(R.string.save_comment)
        val dismissLabel = context.getString(R.string.dismiss)
        val moreLabel = context.getString(R.string.viewer_more_actions)
        val refreshLabel = context.getString(R.string.artifact_refresh)
        val selectRegionLabel = context.getString(R.string.artifact_select_region)

        rule.setContent {
            MaterialTheme(colorScheme = lightColorScheme(primary = Ink, background = Paper, onBackground = Ink)) {
                ArtifactViewer(
                    request = ArtifactRequest(path = "/tmp/interactive-steps.html", sender = "codex", messageId = 101L),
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
            var wv: ArtifactWebView? = null
            rule.runOnIdle { wv = findDialogViews(ArtifactWebView::class.java).firstOrNull() }
            wv != null &&
                evalJs(wv!!, "document.getElementById('step2-copy') ? 'yes' : 'no'") == "yes" &&
                rule.onAllNodesWithContentDescription(selectRegionLabel).fetchSemanticsNodes().isNotEmpty()
        }
        var webView: ArtifactWebView? = null
        rule.runOnIdle { webView = findDialogViews(ArtifactWebView::class.java).first() }
        val wv = webView!!

        fun tapCssElement(selector: String) {
            val raw = evalJs(
                wv,
                """(function(){
                    var el = document.querySelector('$selector');
                    if (!el) return '';
                    var rc = el.getBoundingClientRect();
                    return ((rc.left + rc.width / 2) / Math.max(1, window.innerWidth)) + ',' +
                           ((rc.top + rc.height / 2) / Math.max(1, window.innerHeight));
                })()""",
            )
            val parts = raw.split(',')
            assertEquals("Expected normalized coordinates for $selector, got '$raw'", 2, parts.size)
            val rx = parts[0].toFloat()
            val ry = parts[1].toFloat()
            rule.onNodeWithTag("artifact-stage-box").performTouchInput {
                click(Offset(width * rx, height * ry))
            }
        }

        // 1) Select cross-tag text spanning <code>studiowire</code> in <strong>Step 2</strong> inside #step2-copy.
        val selectedQuote = evalJs(
            wv,
            """(function(){
                var codeNode = document.querySelector('#step2-copy code').firstChild;
                var strongNode = document.querySelector('#step2-copy strong').firstChild;
                var r = document.createRange();
                r.setStart(codeNode, 0);
                r.setEnd(strongNode, strongNode.nodeValue.length);
                var s = window.getSelection();
                s.removeAllRanges();
                s.addRange(r);
                document.dispatchEvent(new Event('selectionchange'));
                return s.toString().trim();
            })()""",
        )
        assertEquals("studiowire in Step 2", selectedQuote)

        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(commentLabel).fetchSemanticsNodes().isNotEmpty()
        }
        rule.onNodeWithText(commentLabel).performClick()
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(saveLabel).fetchSemanticsNodes().isNotEmpty()
        }
        val textCommentBody = "跨标签与动态Tab显隐点击查看验收"
        rule.onAllNodes(hasSetTextAction())[0].performTextInput(textCommentBody)
        rule.onNodeWithText(saveLabel).performClick()

        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(saveLabel).fetchSemanticsNodes().isEmpty() &&
                evalJs(wv, "String(document.querySelectorAll('.sw-text-mark').length)") == "1"
        }
        assertEquals("0", evalJs(wv, "String(document.querySelectorAll('.sw-pin').length)"))
        assertEquals("0", evalJs(wv, "String(document.querySelectorAll('.sw-region-box').length)"))
        assertEquals(
            "rgba(0, 0, 0, 0)",
            evalJs(wv, "window.getComputedStyle(document.querySelector('.sw-text-mark')).backgroundColor"),
        )

        // Attach bounding x/y/w/h to the saved text comment (matching Web text-comment payload) and reload:
        // must STILL render as a text underline (0 pins, 0 region boxes) and survive reload!
        val savedMeta = JSONObject(server.comments[0].getString("target_meta"))
            .put("x", 40)
            .put("y", 56)
            .put("w", 180)
            .put("h", 22)
        server.comments[0].put("target_meta", savedMeta.toString())

        rule.onNodeWithContentDescription(moreLabel).performClick()
        rule.waitUntil(3_000) {
            rule.onAllNodesWithText(refreshLabel).fetchSemanticsNodes().isNotEmpty()
        }
        rule.onNodeWithText(refreshLabel).performClick()
        rule.waitUntil(5_000) {
            var loads = 0
            rule.runOnIdle { loads = wv.loadCount }
            loads == 2 &&
                rule.onAllNodesWithContentDescription(selectRegionLabel).fetchSemanticsNodes().isNotEmpty()
        }
        rule.waitUntil(5_000) {
            evalJs(wv, "String(document.querySelectorAll('.sw-text-mark').length)") == "1"
        }
        assertEquals("0", evalJs(wv, "String(document.querySelectorAll('.sw-pin').length)"))
        assertEquals("0", evalJs(wv, "String(document.querySelectorAll('.sw-region-box').length)"))

        // 2) Switch interactive HTML Tab (Step 2 -> Step 3): Step 2's .sw-text-mark must hide cleanly (count == 0, 0 ghost fallback).
        tapCssElement("#btn-step-3")
        rule.waitUntil(5_000) {
            evalJs(wv, "document.getElementById('panel-step-3') && !document.getElementById('panel-step-3').hidden ? 'yes' : 'no'") == "yes" &&
                evalJs(wv, "String(document.querySelectorAll('.sw-text-mark').length)") == "0"
        }
        assertEquals("0", evalJs(wv, "String(document.querySelectorAll('.sw-pin').length)"))

        // 3) Switch back (Step 3 -> Step 2): Step 2's .sw-text-mark must automatically reappear (count == 1).
        tapCssElement("#btn-step-2")
        rule.waitUntil(5_000) {
            evalJs(wv, "document.getElementById('panel-step-2') && !document.getElementById('panel-step-2').hidden ? 'yes' : 'no'") == "yes" &&
                evalJs(wv, "String(document.querySelectorAll('.sw-text-mark').length)") == "1"
        }
        assertEquals("0", evalJs(wv, "String(document.querySelectorAll('.sw-pin').length)"))

        // 4) Tapping the underlined .sw-text-mark opens the comment view showing the comment's text!
        tapCssElement(".sw-text-mark")
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(textCommentBody).fetchSemanticsNodes().isNotEmpty()
        }
        rule.onNodeWithText(textCommentBody).assertIsDisplayed()
        assertEquals("1", evalJs(wv, "String(document.querySelectorAll('.sw-text-mark.sw-active').length)"))
        rule.onNodeWithText(dismissLabel).performClick()
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(textCommentBody).fetchSemanticsNodes().isEmpty() &&
                evalJs(wv, "String(document.querySelectorAll('.sw-text-mark.sw-active').length)") == "0"
        }

        // 5) Region comment on a JS-swapped container records textHint, numbers pins 1-based among region comments,
        //    hides when Tab 3 swaps container text, restores on Tab 2, and opens comment on pin tap.
        rule.onNodeWithContentDescription(selectRegionLabel).performClick()
        rule.waitForIdle()
        tapCssElement("#slot-card")
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(commentLabel).fetchSemanticsNodes().isNotEmpty()
        }
        rule.onNodeWithText(commentLabel).performClick()
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(saveLabel).fetchSemanticsNodes().isNotEmpty()
        }
        val regionCommentBody = "区域批注随Tab文本切换自动显隐"
        rule.onAllNodes(hasSetTextAction())[0].performTextInput(regionCommentBody)
        rule.onNodeWithText(saveLabel).performClick()
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(saveLabel).fetchSemanticsNodes().isEmpty() &&
                evalJs(wv, "String(document.querySelectorAll('.sw-region-box').length)") == "1" &&
                evalJs(wv, "String(document.querySelectorAll('.sw-pin').length)") == "1"
        }
        assertEquals("1", evalJs(wv, "document.querySelector('.sw-pin').textContent"))
        val regionMeta = JSONObject(server.comments.last().getString("target_meta"))
        assertTrue("Expected textHint on region comment, got $regionMeta", regionMeta.optString("textHint").contains("Step 2 Live Card"))

        // Exit regionMode so normal page interaction is active.
        rule.onNodeWithContentDescription(selectRegionLabel).performClick()
        rule.waitForIdle()

        tapCssElement("#btn-step-3")
        rule.waitUntil(5_000) {
            evalJs(wv, "String(document.querySelectorAll('.sw-region-box').length)") == "0" &&
                evalJs(wv, "String(document.querySelectorAll('.sw-pin').length)") == "0"
        }
        tapCssElement("#btn-step-2")
        rule.waitUntil(5_000) {
            evalJs(wv, "String(document.querySelectorAll('.sw-region-box').length)") == "1" &&
                evalJs(wv, "String(document.querySelectorAll('.sw-pin').length)") == "1"
        }
        tapCssElement(".sw-pin")
        rule.waitUntil(5_000) {
            rule.onAllNodesWithText(regionCommentBody).fetchSemanticsNodes().isNotEmpty()
        }
        rule.onNodeWithText(regionCommentBody).assertIsDisplayed()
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
    val olderRequests = AtomicLong()
    val roomRequests = CopyOnWriteArrayList<String>()
    val seenRequests = CopyOnWriteArrayList<Long>()
    val pinRequests = CopyOnWriteArrayList<Pair<String, JSONObject>>()
    val archiveRequests = CopyOnWriteArrayList<String>()
    @Volatile var extraRoomCount = 0
    @Volatile var statusRooms = false
    @Volatile var pinReply = emptyList<Pin>()
    @Volatile var artifactOpenGate: CountDownLatch? = null
    @Volatile var markdownGate: CountDownLatch? = null
    val comments = CopyOnWriteArrayList<JSONObject>()
    val origin: String get() = "http://127.0.0.1:${socket.localPort}"

    private val longBody = (1..65).joinToString("\n\n") { i ->
        "第 $i 段：移动端长消息滚动保持定位测试段落内容标记 P-$i，验证底部选中文字保存评论后绝不跳回顶部。"
    }
    @Volatile var messageBody: String = longBody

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
            path.endsWith("/rooms") && method == "GET" -> {
                val digest = queryParam("digest")
                roomRequests.add(digest)
                if (digest == "abc") """{"unchanged":true,"digest":"abc"}""".toByteArray()
                else {
                    val rooms = JSONArray()
                    if (statusRooms) {
                        rooms.put(JSONObject("""{"id":"room-working","name":"Working studio","revision":1,"last_incoming_id":0,"last_seen_id":0,"members":{"codex":{"id":"cw","project":"work","state":"working"}}}"""))
                        rooms.put(JSONObject("""{"id":"room-question","name":"Question studio","revision":1,"last_incoming_id":0,"last_seen_id":0,"prompts":[{"id":"q1","kind":"async","blocking":false,"questions":[]}],"members":{"codex":{"id":"cq","project":"question","state":"idle"}}}"""))
                        rooms.put(JSONObject("""{"id":"room-unread","name":"Unread studio","revision":1,"last_incoming_id":101,"last_seen_id":0,"members":{"codex":{"id":"cu","project":"unread","state":"idle"}}}"""))
                    } else {
                        rooms.put(JSONObject(
                            """{"id":"room-1","name":"测试工作室","revision":1,"last_incoming_id":101,"last_seen_id":0,"members":{"codex":{"id":"c1","project":"test","state":"idle"}}}"""
                        ))
                        rooms.put(JSONObject("""{"id":"room-2","name":"Other","members":{"codex":{"id":"c2","state":"working"}}}"""))
                        for (i in 1..extraRoomCount) rooms.put(JSONObject().put("id", "extra-$i")
                            .put("name", "滚动工作室 $i").put("members", JSONObject().put("codex", JSONObject().put("id", "x$i").put("state", "idle"))))
                    }
                    JSONObject().put("rooms", rooms).put("digest", "abc").put("sidecar", true)
                        .put("binary_upload", true).toString().toByteArray()
                }
            }
            path.endsWith("/rooms/room-1/seen") && method == "POST" -> {
                seenRequests.add(JSONObject(String(bodyBytes)).getLong("id"))
                """{"last_seen_id":101}""".toByteArray()
            }
            path.endsWith("/rooms/room-1/archive") && method == "POST" -> {
                archiveRequests.add(path.substringAfter("/api"))
                "{}".toByteArray()
            }
            path.endsWith("/messages") && method == "GET" && queryParam("before") == "8" -> {
                olderRequests.incrementAndGet()
                """[{"id":7,"time":1,"from":"codex","to":"user","body":"Older message","status":"posted"}]""".toByteArray()
            }
            "/rooms/room-1/pins" in path && method == "POST" -> {
                pinRequests.add(path.substringAfter("/room-1/") to JSONObject(String(bodyBytes)))
                val pins = JSONArray()
                for (pin in pinReply) pins.put(JSONObject().put("id", pin.id).put("title", pin.title)
                    .put("target_type", pin.targetType).put("message_id", pin.messageId).put("kind", pin.kind)
                    .put("sender", pin.sender).put("path", pin.path).put("line", pin.line).put("end_line", pin.endLine))
                JSONObject().put("id", room.id).put("name", room.name).put("members", JSONObject())
                    .put("revision", room.revision + pinRequests.size).put("pins", pins).toString().toByteArray()
            }
            path.endsWith("/messages") && method == "GET" -> {
                val msgComments = JSONArray()
                comments.forEach { msgComments.put(it) }
                JSONArray().put(
                    JSONObject()
                        .put("id", 101L)
                        .put("time", System.currentTimeMillis())
                        .put("from", "codex")
                        .put("to", "user")
                        .put("body", messageBody)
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
                Thread.sleep(320)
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
                artifactOpenGate?.await(5, TimeUnit.SECONDS)
                val p = queryParam("path")
                val resolvedPath = if (p.startsWith("media/")) "/tmp/${p.substringAfterLast('/')}" else p
                val fileComments = JSONArray()
                comments.filter { it.optString("target_path") == resolvedPath }.forEach { fileComments.put(it) }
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
                } else if (p.endsWith(".md")) {
                    markdownGate?.await(5, TimeUnit.SECONDS)
                    val md = "# Markdown 稳定性验收\n\n顶栏三个点与标题宽度从首帧起保持稳定零跳动。\n"
                    JSONObject()
                        .put("path", resolvedPath)
                        .put("name", resolvedPath.substringAfterLast('/'))
                        .put("kind", "markdown")
                        .put("size", md.toByteArray().size)
                        .put("mime", "text/markdown; charset=utf-8")
                        .put("content", md)
                        .put("comments", fileComments)
                        .toString().toByteArray()
                } else if (p.endsWith("interactive-steps.html")) {
                    val interactiveHtml = """<!doctype html>
<html>
<head>
<title>Interactive Steps</title>
<style>
  body { font-family: sans-serif; margin: 0; padding: 18px; background: #fff; color: #1f1d28; }
  .tabs { display: flex; gap: 10px; margin-bottom: 18px; }
  .tabs button { padding: 10px 16px; border: 1.5px solid #2a2533; border-radius: 8px; background: #f5f3ee; font-weight: 700; }
  .tabs button[aria-selected="true"] { background: #ffdc62; }
  .panel { padding: 16px; border: 1px solid #d5d0c5; border-radius: 10px; margin-bottom: 16px; }
  .slot-card { padding: 16px; border: 1px dashed #7a7388; border-radius: 10px; background: #faf9fd; }
  code { background: #eeeaf8; padding: 1px 4px; border-radius: 4px; }
</style>
</head>
<body>
  <div class="tabs" role="tablist">
    <button id="btn-step-2" role="tab" aria-selected="true">Step 2</button>
    <button id="btn-step-3" role="tab" aria-selected="false">Step 3</button>
  </div>
  <section id="panel-step-2" class="panel" data-step="2">
    <p id="step2-copy" style="white-space:nowrap">Run <code>studiowire</code> in <strong>Step 2</strong></p>
  </section>
  <section id="panel-step-3" class="panel" data-step="3" hidden>
    <p id="step3-copy" style="white-space:nowrap">Inspect final report in <strong>Step 3</strong></p>
  </section>
  <div id="shared-slot">
    <div id="slot-card" class="slot-card">Step 2 Live Card</div>
  </div>
  <script>
    (function(){
      var b2 = document.getElementById('btn-step-2');
      var b3 = document.getElementById('btn-step-3');
      var p2 = document.getElementById('panel-step-2');
      var p3 = document.getElementById('panel-step-3');
      var card = document.getElementById('slot-card');
      function setStep(step) {
        var is2 = step === 2;
        p2.hidden = !is2;
        p3.hidden = is2;
        b2.setAttribute('aria-selected', is2 ? 'true' : 'false');
        b3.setAttribute('aria-selected', is2 ? 'false' : 'true');
        card.textContent = is2 ? 'Step 2 Live Card' : 'Step 3 Live Card';
      }
      b2.addEventListener('click', function(){ setStep(2); });
      b3.addEventListener('click', function(){ setStep(3); });
    })();
  </script>
</body>
</html>"""
                    JSONObject()
                        .put("path", p)
                        .put("name", "interactive-steps.html")
                        .put("kind", "html")
                        .put("size", interactiveHtml.toByteArray().size)
                        .put("mime", "text/html")
                        .put("content", interactiveHtml)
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
