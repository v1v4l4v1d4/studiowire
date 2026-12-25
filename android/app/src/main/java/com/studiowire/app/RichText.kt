package com.studiowire.app

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.text.Selection
import android.text.Spannable
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.method.LinkMovementMethod
import android.text.method.ArrowKeyMovementMethod
import android.text.TextPaint
import android.text.style.CharacterStyle
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.text.style.ForegroundColorSpan
import android.view.GestureDetector
import android.view.MotionEvent
import android.widget.TextView
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.isEmpty
import io.noties.markwon.AbstractMarkwonPlugin
import io.noties.markwon.Markwon
import io.noties.markwon.MarkwonConfiguration
import io.noties.markwon.core.MarkwonTheme
import io.noties.markwon.ext.latex.JLatexMathPlugin
import io.noties.markwon.ext.strikethrough.StrikethroughPlugin
import io.noties.markwon.ext.tables.TablePlugin
import io.noties.markwon.inlineparser.MarkwonInlineParserPlugin
import java.util.concurrent.Executors

private val mathExecutor = Executors.newFixedThreadPool(2)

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
internal class ReaderSelection : ActionMode.Callback {
    private var view by mutableStateOf<MessageTextView?>(null)
    private var actionMode: ActionMode? = null
    val active get() = view != null

    fun changed(text: MessageTextView) {
        view = text.takeIf { it.hasSelection() }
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
        actionMode?.finish()
        if (text.hasSelection()) (text.text as? Spannable)?.let(Selection::removeSelection)
    }

    override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
        actionMode = mode
        return true
    }
    override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean {
        // Android can repopulate the menu after creation and on each selection change.
        if (menu.isEmpty()) return false
        menu.clear()
        return true
    }
    override fun onDestroyActionMode(mode: ActionMode) {
        if (actionMode === mode) actionMode = null
    }
    override fun onActionItemClicked(mode: ActionMode, item: MenuItem) = false
}

internal class MessageTextView(context: Context) : TextView(context) {
    var offsets: SourceOffsets? = null
    var reader: ReaderSelection? = null
        set(value) {
            field = value
            customSelectionActionModeCallback = value
        }

    override fun onSelectionChanged(selStart: Int, selEnd: Int) {
        super.onSelectionChanged(selStart, selEnd)
        reader?.changed(this)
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
                    builder.linkResolver { _, link ->
                        val uri = Uri.parse(link)
                        if (uri.scheme in listOf("https", "http") && !uri.host.isNullOrBlank()) {
                            runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, uri)) }
                        }
                    }
                }
            }).build()
    }
}

@Composable
internal fun RichText(markdown: Markwon, body: String, collapsed: Boolean, modifier: Modifier = Modifier,
             fontSize: Int = 15, onDoubleTap: (() -> Unit)? = null,
             notes: List<Note> = emptyList(), onHighlight: ((List<Long>) -> Unit)? = null,
             raw: Boolean = false, selection: ReaderSelection? = null, writing: Passage? = null) {
    val open = rememberUpdatedState(onDoubleTap)
    val highlight = rememberUpdatedState(onHighlight)
    val parsed = remember(markdown, body, raw) {
        if (raw) return@remember SpannableStringBuilder(body)
        runCatching {
            SpannableStringBuilder(markdown.toMarkdown(markdownMath(body))).also { result ->
                for (m in mention.findAll(result)) result.setSpan(ForegroundColorSpan(MentionBlue.toArgb()),
                    m.range.first, m.range.last + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            }
        }.getOrElse { SpannableStringBuilder(body) }
    }
    val mapping = remember(parsed, body) { SourceOffsets(body, parsed.toString()) }
    val ranges = remember(mapping, notes) {
        notes.mapNotNull { note -> mapping.visible(note.start, note.end)?.let { note.id to it } }
    }
    val current = rememberUpdatedState(ranges)
    val styled = remember(parsed, ranges, writing) {
        SpannableStringBuilder(parsed).apply {
            fun mark(range: IntRange) = setSpan(Highlight(), range.first, range.last + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            ranges.forEach { mark(it.second) }
            writing?.let { mapping.visible(it.start, it.end)?.let(::mark) }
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
            if (onDoubleTap != null || onHighlight != null) {
                val taps = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
                    override fun onSingleTapConfirmed(e: MotionEvent): Boolean {
                        if (hasSelection()) return false
                        val offset = getOffsetForPosition(e.x, e.y)
                        val ids = current.value.filter { offset in it.second }.map { it.first }
                        if (ids.isEmpty()) return false
                        highlight.value?.invoke(ids)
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
        val lines = if (collapsed) 12 else Int.MAX_VALUE
        if (view.maxLines != lines) view.maxLines = lines
        if (view.tag !== styled || view.reader !== selection) {
            view.reader?.clear()
            view.tag = styled
            view.offsets = mapping
            view.reader = selection
            markdown.setParsedMarkdown(view, styled)
            view.movementMethod = if (selection != null) ArrowKeyMovementMethod.getInstance() else LinkMovementMethod.getInstance()
        }
    }
}
