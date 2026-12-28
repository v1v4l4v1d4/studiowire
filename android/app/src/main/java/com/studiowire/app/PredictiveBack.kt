package com.studiowire.app

import android.view.WindowManager
import androidx.activity.BackEventCompat
import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

private val backEasing = CubicBezierEasing(.1f, .1f, 0f, 1f)

@Stable
internal class BackMotion {
    val drag = Animatable(0f)
    var direction by mutableFloatStateOf(1f)
    var exit by mutableFloatStateOf(0f)
    val previewing by derivedStateOf { drag.value > 0f || exit > 0f }
    val progress get() = exit + (1f - exit) * drag.value
    val drawerOffset get() = exit + (1f - exit) * .45f * drag.value
}

@Composable
internal fun rememberBackMotion(enabled: Boolean = true, close: () -> Unit): BackMotion {
    val motion = remember(enabled) { BackMotion() }
    val scope = rememberCoroutineScope()
    val onClose by rememberUpdatedState(close)
    PredictiveBackHandler(enabled) { events ->
        motion.exit = 0f
        try {
            events.collect { event ->
                motion.direction = if (event.swipeEdge == BackEventCompat.EDGE_RIGHT) -1f else 1f
                motion.drag.snapTo(backEasing.transform(event.progress.coerceIn(0f, 1f)))
            }
        } catch (e: CancellationException) {
            // The gesture coroutine is cancelled. A new drag can interrupt the return animation.
            scope.launch { motion.drag.animateTo(0f, tween(150)) }
            throw e
        }
        // A hardware back press completes without progress events.
        if (motion.drag.value > 0f) {
            animate(0f, 1f, animationSpec = tween(135)) { value, _ -> motion.exit = value }
        }
        onClose()
    }
    return motion
}

// Read the gesture in the graphics layer, not in the message list's composition.
internal fun Modifier.backPage(motion: BackMotion) = graphicsLayer {
    val progress = motion.progress
    scaleX = 1f - .20f * progress
    scaleY = scaleX
    translationX = motion.direction * size.width * .08f * progress
    alpha = 1f - motion.exit
    clip = progress > 0f
    if (clip) {
        shape = RoundedCornerShape(28.dp * progress)
        shadowElevation = 16.dp.toPx() * progress
    }
}

@Composable
internal fun FullscreenDialog(
    close: () -> Unit,
    enabled: Boolean = true,
    dark: Boolean = false,
    onDismiss: (() -> Unit)? = null,
    content: @Composable () -> Unit,
) {
    Dialog(
        onDismissRequest = {
            if (onDismiss != null) onDismiss()
            else if (enabled) close()
        },
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            decorFitsSystemWindows = false,
            dismissOnClickOutside = false,
        ),
    ) {
        val back = rememberBackMotion(enabled, close)
        val lightBars = !dark || back.previewing
        val window = (LocalView.current.parent as? DialogWindowProvider)?.window
        LaunchedEffect(window) {
            if (window != null) {
                window.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
                window.setDimAmount(0f)
            }
        }
        LaunchedEffect(window, lightBars) {
            if (window != null) {
                WindowCompat.getInsetsController(window, window.decorView).apply {
                    isAppearanceLightStatusBars = lightBars
                    isAppearanceLightNavigationBars = lightBars
                }
            }
        }
        Box(Modifier.fillMaxSize().backPage(back)) { content() }
    }
}
