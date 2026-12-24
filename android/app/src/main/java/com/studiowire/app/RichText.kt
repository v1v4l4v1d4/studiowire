package com.studiowire.app

import android.content.Intent
import android.net.Uri
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.method.LinkMovementMethod
import android.text.style.ForegroundColorSpan
import android.view.GestureDetector
import android.view.MotionEvent
import android.widget.TextView
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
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
fun RichText(markdown: Markwon, body: String, collapsed: Boolean, modifier: Modifier = Modifier,
             fontSize: Int = 15, onDoubleTap: (() -> Unit)? = null) {
    val open = rememberUpdatedState(onDoubleTap)
    val styled = remember(markdown, body) {
        runCatching {
            SpannableStringBuilder(markdown.toMarkdown(markdownMath(body))).also { result ->
                for (m in mention.findAll(result)) result.setSpan(ForegroundColorSpan(MentionBlue.toArgb()),
                    m.range.first, m.range.last + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            }
        }.getOrElse { SpannableStringBuilder(body) }
    }
    AndroidView(modifier = modifier, factory = { context ->
        TextView(context).apply {
            textSize = fontSize.toFloat()
            setTextColor(Ink.toArgb())
            setLineSpacing(0f, 1.18f)
            setTextIsSelectable(true)
            movementMethod = LinkMovementMethod.getInstance()
            includeFontPadding = false
            // Selectable TextView handles touches before the surrounding Compose bubble.
            if (onDoubleTap != null) {
                val taps = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
                    override fun onDoubleTap(e: MotionEvent): Boolean {
                        open.value?.invoke()
                        return true
                    }
                    override fun onDoubleTapEvent(e: MotionEvent) = true
                }).apply { setIsLongpressEnabled(false) }
                setOnTouchListener { _, event -> taps.onTouchEvent(event) }
            }
        }
    }) { view ->
        val lines = if (collapsed) 12 else Int.MAX_VALUE
        if (view.maxLines != lines) view.maxLines = lines
        if (view.tag !== styled) {
            view.tag = styled
            markdown.setParsedMarkdown(view, styled)
        }
    }
}
