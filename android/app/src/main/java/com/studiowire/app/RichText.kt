package com.studiowire.app

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.text.Layout
import android.text.Selection
import android.text.Spannable
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.StaticLayout
import android.text.method.LinkMovementMethod
import android.text.method.ArrowKeyMovementMethod
import android.text.TextPaint
import android.text.style.CharacterStyle
import android.text.style.ClickableSpan
import android.view.ActionMode
import android.view.View
import android.text.style.ForegroundColorSpan
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.widget.PopupMenu
import android.widget.TextView
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.gestures.BringIntoViewSpec
import androidx.compose.foundation.gestures.LocalBringIntoViewSpec
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import io.noties.markwon.AbstractMarkwonPlugin
import io.noties.markwon.Markwon
import io.noties.markwon.MarkwonConfiguration
import io.noties.markwon.core.MarkwonTheme
import io.noties.markwon.core.spans.CodeBlockSpan
import io.noties.markwon.core.spans.CodeSpan
import io.noties.markwon.ext.latex.JLatexMathPlugin
import io.noties.markwon.ext.strikethrough.StrikethroughPlugin
import io.noties.markwon.ext.tables.TablePlugin
import io.noties.markwon.inlineparser.MarkwonInlineParserPlugin
import java.util.concurrent.Executors

private val mathExecutor = Executors.newFixedThreadPool(2)
private const val PREVIEW_LINES = 5

@OptIn(ExperimentalFoundationApi::class)
internal val NoAutoBringIntoViewSpec = object : BringIntoViewSpec {
    override fun calculateScrollDistance(offset: Float, size: Float, containerSize: Float): Float = 0f
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun DisableFocusAutoScroll(content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalBringIntoViewSpec provides NoAutoBringIntoViewSpec, content = content)
}

private class Highlight : CharacterStyle() {
    override fun updateDrawState(tp: TextPaint) {
        tp.bgColor = 0xFFFFEDAA.toInt()
        if (android.os.Build.VERSION.SDK_INT >= 29) {
            tp.underlineColor = 0xFFE8A600.toInt()
            tp.underlineThickness = tp.density * 1.6f
        } else tp.isUnderlineText = true
    }
}

// The reader owns the actions. TextView still manages drag handles and magnification.
internal class ReaderSelection {
    private var view by mutableStateOf<MessageTextView?>(null)
    val active get() = view != null
    var bounds by mutableStateOf<IntRect?>(null)
        private set
    var hidden by mutableStateOf(false)

    fun changed(text: MessageTextView) {
        view = text.takeIf { it.hasSelection() }
        bounds = view?.selectionBounds()
        if (view == null) hidden = false
    }

    fun selectAll() {
        view?.onTextContextMenuItem(android.R.id.selectAll)
    }

    fun copy() {
        val text = view ?: return
        val a = text.selectionStart
        val b = text.selectionEnd
        text.context.copy(text.text.substring(minOf(a, b), maxOf(a, b)))
        clear()
    }

    fun takePassage(): Passage? {
        val text = view ?: return null
        val passage = text.offsets?.passage(text.selectionStart, text.selectionEnd)
        clear()
        return passage
    }

    fun clear() {
        val text = view ?: return
        text.finishReaderMode()
        if (text.hasSelection()) (text.text as? Spannable)?.let(Selection::removeSelection)
    }
}

internal class MessageTextView(context: Context) : TextView(context) {
    var offsets: SourceOffsets? = null
    var reader: ReaderSelection? = null
    var onArtifactLink: ((LocalArtifactLink) -> Unit)? = null
    var onLineOverflowChange: ((Boolean) -> Unit)? = null
    var collapsedPreview = false
    var previewMaxLines = PREVIEW_LINES
        private set
    private var readerMode: ReaderMode? = null
    private var reportedOverflow: Boolean? = null
    private var checkedContent: CharSequence? = null
    private var checkedWidth = -1
    private var checkedVisibleLines = -1

    fun resetOverflowReport() {
        reportedOverflow = null
        checkedContent = null
        checkedWidth = -1
        checkedVisibleLines = -1
        previewMaxLines = PREVIEW_LINES
    }

    private fun measureTextLines(content: CharSequence, measured: Layout): Pair<Boolean, Int> {
        var count = 0
        var previewLines = measured.lineCount
        for (line in 0 until measured.lineCount) {
            val start = measured.getLineStart(line)
            val end = minOf(measured.getLineEnd(line), content.length)
            var hasText = false
            for (i in start until end) if (!content[i].isWhitespace()) {
                hasText = true
                break
            }
            if (hasText) {
                count++
                if (count == PREVIEW_LINES) previewLines = line + 1
                if (count > PREVIEW_LINES) return true to previewLines
            }
        }
        return false to previewLines
    }

    fun syncPreviewLimit() {
        val target = if (collapsedPreview) previewMaxLines else Int.MAX_VALUE
        if (maxLines != target) {
            maxLines = target
            if (collapsedPreview) scrollTo(0, 0)
        }
    }

    fun checkOverflow(measuredWidthPx: Int = width) {
        if (onLineOverflowChange == null) return
        val content = text ?: return
        val available = measuredWidthPx - compoundPaddingLeft - compoundPaddingRight
        if (available <= 0 || content.isEmpty()) return
        // TextView keeps the full laid-out line count while maxLines only clips drawing.
        // If a platform caps layout.lineCount at maxLines, measure with an uncapped StaticLayout.
        val currentLayout = layout
        val visibleLines = currentLayout?.takeIf { it.text === content && it.width == available }?.lineCount ?: 0
        if (content === checkedContent && available == checkedWidth && visibleLines == checkedVisibleLines) {
            syncPreviewLimit()
            return
        }
        checkedContent = content
        checkedWidth = available
        checkedVisibleLines = visibleLines
        val measured = if (currentLayout != null && currentLayout.text === content &&
            currentLayout.width == available && (maxLines == Int.MAX_VALUE || visibleLines > maxLines)) currentLayout else {
            StaticLayout.Builder.obtain(content, 0, content.length, paint, available)
                .setAlignment(layout?.alignment ?: Layout.Alignment.ALIGN_NORMAL)
                .setIncludePad(includeFontPadding)
                .setLineSpacing(lineSpacingExtra, lineSpacingMultiplier)
                .setBreakStrategy(breakStrategy)
                .setHyphenationFrequency(hyphenationFrequency)
                .build()
        }
        val (overflow, previewLines) = measureTextLines(content, measured)
        previewMaxLines = previewLines
        syncPreviewLimit()
        if (overflow != reportedOverflow) {
            reportedOverflow = overflow
            post { onLineOverflowChange?.invoke(overflow) }
        }
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
        val previousMaxLines = maxLines
        checkOverflow(measuredWidth)
        if (maxLines != previousMaxLines) super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    }

    // maxLines clips the view but leaves the full layout scrollable. LinkMovementMethod
    // can scroll it on the first move, before the timeline takes over the gesture.
    override fun scrollTo(x: Int, y: Int) {
        super.scrollTo(x, if (collapsedPreview) 0 else y)
    }

    override fun canScrollVertically(direction: Int): Boolean =
        !collapsedPreview && super.canScrollVertically(direction)

    // Compose owns scrolling in Reader / Source / Markdown stages. Prevent AOSP
    // TextView + ArrowKeyMovementMethod (which resets cursor offset to 0 on setText
    // and requests rectangle (0,0) when a ModalBottomSheet closes) from yanking
    // the parent scroll container back to the top.
    override fun requestRectangleOnScreen(rectangle: android.graphics.Rect?, immediate: Boolean): Boolean = false

    override fun onSelectionChanged(selStart: Int, selEnd: Int) {
        super.onSelectionChanged(selStart, selEnd)
        reader?.changed(this)
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        super.onLayout(changed, left, top, right, bottom)
        if (hasSelection()) reader?.changed(this)
        val previousMaxLines = maxLines
        checkOverflow(width)
        if (maxLines != previousMaxLines) requestLayout()
    }

    // Offsets here belong to the rendered text, not the Markdown source. The
    // exclusive end can be the first character of the next wrapped line.
    fun selectionBounds(): IntRect? {
        val lines = layout ?: return null
        val start = minOf(selectionStart, selectionEnd)
        val end = maxOf(selectionStart, selectionEnd)
        if (start < 0 || start >= end || end > lines.text.length) return null
        val first = lines.getLineForOffset(start)
        val last = lines.getLineForOffset(end - 1)
        val x = totalPaddingLeft - scrollX
        val y = totalPaddingTop - scrollY
        val left = if (first == last) lines.getPrimaryHorizontal(start).toInt() else 0
        val right = if (first != last) lines.width
            else if (lines.getLineForOffset(end) != last) lines.getLineRight(last).toInt()
            else lines.getPrimaryHorizontal(end).toInt()
        return IntRect(x + minOf(left, right), y + lines.getLineTop(first),
            x + maxOf(left, right), y + lines.getLineBottom(last))
    }

    // Some ROMs append assistant actions even after onPrepareActionMode clears the menu.
    // Keep TextView's selection lifecycle without asking the window to show a floating bar.
    override fun startActionMode(callback: ActionMode.Callback, type: Int): ActionMode? {
        if (reader == null || type != ActionMode.TYPE_FLOATING || !hasSelection()) {
            return super.startActionMode(callback, type)
        }
        val mode = ReaderMode(callback)
        if (!callback.onCreateActionMode(mode, mode.menu)) return null
        readerMode = mode
        mode.invalidate()
        return mode
    }

    fun finishReaderMode() {
        readerMode?.finish()
    }

    private inner class ReaderMode(private val callback: Callback) : ActionMode() {
        // PopupMenu provides a framework Menu for TextView's callbacks. Never show it.
        private val actions = PopupMenu(context, this@MessageTextView)
        init { type = TYPE_FLOATING }

        // Android sends these signals while the native handles and magnifier move.
        private val reveal = Runnable { if (readerMode === this) reader?.hidden = false }
        override fun hide(duration: Long) {
            if (readerMode !== this) return
            removeCallbacks(reveal)
            reader?.hidden = duration != 0L
            if (duration != 0L) postDelayed(reveal,
                if (duration < 0) ViewConfiguration.getDefaultActionModeHideDuration() else duration)
        }

        override fun invalidate() {
            if (readerMode === this) callback.onPrepareActionMode(this, menu)
        }

        override fun finish() {
            if (readerMode !== this) return
            removeCallbacks(reveal)
            reader?.hidden = false
            readerMode = null
            callback.onDestroyActionMode(this)
        }

        override fun getMenu() = actions.menu
        override fun getMenuInflater() = actions.menuInflater
        override fun setTitle(title: CharSequence?) = Unit
        override fun setTitle(resId: Int) = Unit
        override fun getTitle(): CharSequence? = null
        override fun setSubtitle(subtitle: CharSequence?) = Unit
        override fun setSubtitle(resId: Int) = Unit
        override fun getSubtitle(): CharSequence? = null
        override fun setCustomView(view: View?) = Unit
        override fun getCustomView(): View? = null
    }
}

@Composable
fun rememberMarkdown(fontSize: Int = 15): Markwon {
    val context = LocalContext.current
    val px = with(LocalDensity.current) { fontSize.sp.toPx() }
    return remember(context, px) {
        Markwon.builder(context)
            .usePlugin(MarkwonInlineParserPlugin.create())
            .usePlugin(io.noties.markwon.SoftBreakAddsNewLinePlugin.create())
            .usePlugin(StrikethroughPlugin.create())
            .usePlugin(TablePlugin.create(context))
            .usePlugin(JLatexMathPlugin.create(px) {
                it.inlinesEnabled(true).executorService(mathExecutor).errorHandler { _, _ -> null }
            })
            .usePlugin(object : AbstractMarkwonPlugin() {
                override fun configureTheme(builder: MarkwonTheme.Builder) {
                    builder.headingTextSizeMultipliers(floatArrayOf(1.35f, 1.25f, 1.18f, 1.1f, 1.05f, 1f))
                        .headingBreakHeight(0).linkColor(MentionBlue.toArgb()).blockMargin((px * 1.2).toInt())
                        .codeBackgroundColor(0x10000000).codeBlockBackgroundColor(0x10000000)
                }
                override fun configureConfiguration(builder: MarkwonConfiguration.Builder) {
                    builder.linkResolver { view, link ->
                        openStudioLink(context, view, link)
                    }
                }
            }).build()
    }
}

private fun openStudioLink(context: Context, view: View, link: String) {
    val local = parseLocalArtifactHref(link)
    val handler = (view as? MessageTextView)?.onArtifactLink
    if (local != null && handler != null) {
        handler(local)
        return
    }
    val uri = Uri.parse(link)
    if (uri.scheme in listOf("https", "http", "mailto") && (!uri.host.isNullOrBlank() || uri.scheme == "mailto")) {
        runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, uri)) }
    }
}

private class BareHttpLinkSpan(
    private val url: String,
    private val linkColor: Int,
) : ClickableSpan() {
    override fun onClick(widget: View) {
        openStudioLink(widget.context, widget, url)
    }

    override fun updateDrawState(ds: TextPaint) {
        ds.color = linkColor
        ds.isUnderlineText = true
    }
}

private fun hitCharOffset(tv: TextView, rawX: Float, rawY: Float): Int {
    val layout = tv.layout ?: return -1
    if (layout.lineCount <= 0) return -1
    val x = rawX - tv.totalPaddingLeft + tv.scrollX
    val y = rawY - tv.totalPaddingTop + tv.scrollY
    if (y < layout.getLineTop(0) - 8f || y > layout.getLineBottom(layout.lineCount - 1) + 8f) return -1
    val line = layout.getLineForVertical(y.toInt().coerceAtLeast(0))
    if (x < layout.getLineLeft(line) - 12f || x > layout.getLineRight(line) + 12f) return -1
    val off = layout.getOffsetForHorizontal(line, x)
    val lineStart = layout.getLineStart(line)
    val lineEnd = layout.getLineEnd(line)
    if (off > lineStart) {
        val prevLeft = layout.getPrimaryHorizontal(off - 1)
        val curLeft = if (off < lineEnd) layout.getPrimaryHorizontal(off) else layout.getLineRight(line)
        val minX = minOf(prevLeft, curLeft)
        val maxX = maxOf(prevLeft, curLeft)
        if (x in (minX - 2f)..(maxX + 2f) && (off >= lineEnd || x < curLeft)) {
            return off - 1
        }
    }
    return off
}

private fun findVisibleQuoteRange(visibleText: String, rawQuote: String): IntRange? {
    val needle = rawQuote.trim()
    if (needle.isEmpty()) return null
    val direct = visibleText.indexOf(needle)
    if (direct >= 0) return direct until (direct + needle.length)
    val parts = needle.split(Regex("\\s+")).filter { it.isNotEmpty() }
    if (parts.size <= 1) return null
    val pattern = Regex(parts.joinToString("\\s+") { Regex.escape(it) })
    return pattern.find(visibleText)?.range
}

@Composable
internal fun RichText(markdown: Markwon, body: String, collapsed: Boolean, modifier: Modifier = Modifier,
             fontSize: Int = 15, onDoubleTap: (() -> Unit)? = null,
             onSingleTap: (() -> Unit)? = null,
             notes: List<Note> = emptyList(), onHighlight: ((List<Long>) -> Unit)? = null,
             onOpenLink: ((LocalArtifactLink) -> Unit)? = null,
             onLineOverflowChange: ((Boolean) -> Unit)? = null,
             raw: Boolean = false, monospace: Boolean = false,
             selection: ReaderSelection? = null, writing: Passage? = null) {
    val open = rememberUpdatedState(onDoubleTap)
    val singleTap = rememberUpdatedState(onSingleTap)
    val highlight = rememberUpdatedState(onHighlight)
    val linkHandler = rememberUpdatedState(onOpenLink)
    val parsed = remember(markdown, body, raw) {
        if (raw) return@remember SpannableStringBuilder(body)
        runCatching {
            SpannableStringBuilder(markdown.toMarkdown(markdownMath(body))).also { result ->
                val linkColor = MentionBlue.toArgb()
                for (m in mention.findAll(result)) result.setSpan(ForegroundColorSpan(linkColor),
                    m.range.first, m.range.last + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                val fullText = result.toString()
                for (hit in findBareHttpUrls(fullText)) {
                    val hasExistingLink = result.getSpans(hit.start, hit.end, ClickableSpan::class.java).isNotEmpty()
                    val inInlineCode = result.getSpans(hit.start, hit.end, CodeSpan::class.java).isNotEmpty()
                    val inCodeBlock = result.getSpans(hit.start, hit.end, CodeBlockSpan::class.java).isNotEmpty()
                    if (!hasExistingLink && !inInlineCode && !inCodeBlock) {
                        result.setSpan(BareHttpLinkSpan(hit.url, linkColor), hit.start, hit.end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                    }
                }
            }
        }.getOrElse { SpannableStringBuilder(body) }
    }
    val visibleText = remember(parsed) { parsed.toString() }
    val mapping = remember(visibleText, body) { SourceOffsets(body, visibleText) }
    val ranges = remember(mapping, visibleText, notes) {
        notes.mapNotNull { note ->
            val mapped = if (note.end > note.start) {
                mapping.visible(note.start, note.end)
            } else if (note.start == 0 && note.end == 0 && !note.targetMeta.contains("\"mode\":\"whole\"")) {
                findVisibleQuoteRange(visibleText, note.quote)
            } else {
                null
            }
            mapped?.let { note.id to it }
        }
    }
    val current = rememberUpdatedState(ranges)
    val styled = remember(parsed, ranges, writing) {
        SpannableStringBuilder(parsed).apply {
            fun mark(range: IntRange) = setSpan(Highlight(), range.first, range.last + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            ranges.forEach { mark(it.second) }
            writing?.let { w ->
                val range = if (w.end > w.start) mapping.visible(w.start, w.end) else findVisibleQuoteRange(visibleText, w.quote)
                range?.let(::mark)
            }
        }
    }
    AndroidView(modifier = modifier, factory = { context ->
        MessageTextView(context).apply {
            textSize = fontSize.toFloat()
            setTextColor(Ink.toArgb())
            setLineSpacing(0f, 1.18f)
            setTextIsSelectable(true)
            includeFontPadding = false
            // Selectable TextView handles touches before the surrounding Compose bubble.
            if (onDoubleTap != null || onSingleTap != null || onHighlight != null || selection != null) {
                val taps = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
                    override fun onSingleTapConfirmed(e: MotionEvent): Boolean {
                        if (hasSelection()) return false
                        val offset = hitCharOffset(this@apply, e.x, e.y)
                        val ids = if (offset >= 0) current.value.filter { offset in it.second }.map { it.first } else emptyList()
                        if (ids.isNotEmpty()) {
                            highlight.value?.invoke(ids)
                            return true
                        }
                        val span = if (offset >= 0) {
                            (text as? Spanned)?.getSpans(offset, offset + 1, android.text.style.ClickableSpan::class.java)?.firstOrNull()
                        } else null
                        if (span != null) {
                            if (reader != null) {
                                span.onClick(this@apply)
                                return true
                            }
                            return false
                        }
                        val tap = singleTap.value ?: return false
                        tap.invoke()
                        return true
                    }
                    override fun onDoubleTap(e: MotionEvent): Boolean {
                        if (open.value == null) return false
                        open.value?.invoke()
                        return true
                    }
                    override fun onDoubleTapEvent(e: MotionEvent) = open.value != null
                }).apply { setIsLongpressEnabled(false) }
                setOnTouchListener { _, event -> taps.onTouchEvent(event) }
            }
        }
    }) { view ->
        view.onArtifactLink = linkHandler.value
        view.onLineOverflowChange = onLineOverflowChange
        view.collapsedPreview = collapsed
        val wantedTypeface = if (monospace) android.graphics.Typeface.MONOSPACE else android.graphics.Typeface.DEFAULT
        if (view.typeface !== wantedTypeface) view.typeface = wantedTypeface
        if (view.tag !== styled || view.reader !== selection) {
            view.reader?.clear()
            view.tag = styled
            view.offsets = mapping
            view.reader = selection
            val wantedMethod = if (selection != null) ArrowKeyMovementMethod.getInstance() else LinkMovementMethod.getInstance()
            if (view.movementMethod !== wantedMethod) {
                view.movementMethod = wantedMethod
            }
            markdown.setParsedMarkdown(view, styled)
            (view.text as? Spannable)?.let(Selection::removeSelection)
            view.resetOverflowReport()
        }
        view.checkOverflow()
        view.syncPreviewLimit()
    }
}
