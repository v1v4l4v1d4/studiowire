package com.studiowire.app

import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.lifecycleScope
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

val Ink = Color(0xFF24222C)
val Paper = Color(0xFFF8F6F0)
val DashboardPaper = Color(0xFFF7F5ED)
val Lilac = Color(0xFFE4DAFF)
val Mint = Color(0xFFB8F1DD)
val Sun = Color(0xFFFFDC62)
val stroke = BorderStroke(1.5.dp, Ink)
val round = RoundedCornerShape(16.dp)

// Paint behind the system bars, but keep interactive content inside the safe area.
fun Modifier.screen(background: Color) =
    fillMaxSize().background(background).safeDrawingPadding().imePadding()

// Reader / Artifact dialogs render NoteWriter inside a separate ModalBottomSheet window
// that handles its own IME insets; ignoring IME on the underlying reader avoids resizing
// or reflowing scrolled content, WebViews, and zoomed images when the keyboard opens.
fun Modifier.readerScreen(background: Color, applyIme: Boolean = false) =
    fillMaxSize()
        .background(background)
        .systemBarsPadding()
        .displayCutoutPadding()
        .then(if (applyIme) Modifier.imePadding() else Modifier)

fun Throwable.notice(context: Context): String {
    if (this is CancellationException) throw this
    return if (this is HubError) message.orEmpty() else context.getString(R.string.network)
}

class MainActivity : ComponentActivity() {
    // Use one Chinese translation for both scripts. Android otherwise skips
    // values-zh on Traditional Chinese devices and can select a secondary locale.
    override fun attachBaseContext(base: Context) {
        val primary = base.resources.configuration.locales[0]
        val config = Configuration().apply {
            setLocale(if (primary.language == "zh") Locale.SIMPLIFIED_CHINESE else Locale.ENGLISH)
        }
        super.attachBaseContext(base.createConfigurationContext(config))
    }

    private var account by mutableStateOf<Account?>(null)
    private var busy by mutableStateOf(false)
    private var error by mutableStateOf("")
    private val handoffPrefs by lazy { getSharedPreferences("handoff", MODE_PRIVATE) }
    private val profiles by lazy { ProfileStore(getSharedPreferences("hub", MODE_PRIVATE)) }
    private lateinit var hub: Hub
    private var request: Job? = null

    private fun applyProfiles(next: HubProfiles) {
        profiles.save(next)
        if (next.active == hub.origin) return
        handoffPrefs.edit().clear().apply()
        request?.cancel()
        account = null
        busy = false
        hub = Hub(this, next.active)
        update(hub)
    }

    private fun update(client: Hub, action: (suspend Hub.() -> Unit)? = null) {
        if (client !== hub || (busy && action == null)) return
        request?.cancel()
        busy = true
        error = ""
        request = lifecycleScope.launch {
            try {
                action?.invoke(client)
                account = client.account()
            } catch (e: Exception) {
                if (isActive) error = e.notice(this@MainActivity)
            } finally {
                if (isActive) busy = false
            }
        }
    }

    private fun google(client: Hub) {
        if (client !== hub) return
        val verifier = client.verifier()
        handoffPrefs.edit().putString("origin", client.origin).putString("verifier", verifier).apply()
        val uri = Uri.parse(client.origin + "/hub/google?android=" + client.challenge(verifier))
        runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri)) }
            .onFailure { handoffPrefs.edit().clear().apply(); error = getString(R.string.no_browser) }
    }

    private fun handoff(uri: Uri?): Boolean {
        if (uri == null || uri.scheme != "studiowire" || uri.host != "login" || !uri.isHierarchical) return false
        if (handoffPrefs.getString("origin", null) != hub.origin) return false
        val verifier = handoffPrefs.getString("verifier", null) ?: return false
        if (uri.getQueryParameter("challenge") != hub.challenge(verifier)) return false
        val code = uri.getQueryParameter("code") ?: return false
        handoffPrefs.edit().clear().apply()
        update(hub) { login(code, verifier = verifier) }
        return true
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handoff(intent.data)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val bars = SystemBarStyle.light(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT)
        enableEdgeToEdge(statusBarStyle = bars, navigationBarStyle = bars)
        hub = Hub(this, profiles.state.active)
        if (!handoff(intent.data)) update(hub)
        setContent {
            MaterialTheme(colorScheme = lightColorScheme(primary = Ink, background = Paper, onBackground = Ink)) {
                var choosing by rememberSaveable { mutableStateOf(false) }
                val profile = profiles.state.current
                val client = hub
                key(profile.origin) {
                    val user = account
                    if (user != null && user.email.isNotBlank()) {
                        key(user.email) {
                            Studio(client, user, profile, manageProfiles = { choosing = true },
                                refresh = { update(client) }, logout = { update(client) { logout(); account = null } },
                                error = error)
                        }
                    } else Login(client, user?.google, profile) { choosing = true }
                }
                if (choosing) ProfilePicker(profiles.state, dismiss = { choosing = false }) {
                    choosing = false
                    applyProfiles(it)
                }
            }
        }
    }

    @Composable
    private fun Brand() {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Image(painterResource(R.drawable.logo), null, Modifier.size(46.dp))
            Text("StudioWire", fontSize = 25.sp, fontWeight = FontWeight.Black, letterSpacing = (-1).sp)
        }
    }

    @Composable
    private fun Login(client: Hub, google: Boolean?, profile: HubProfile, choose: () -> Unit) {
        var fallback by rememberSaveable { mutableStateOf(false) }
        var email by rememberSaveable { mutableStateOf("") }
        var code by remember { mutableStateOf("") }
        Column(Modifier.screen(Paper).verticalScroll(rememberScrollState()).padding(24.dp),
            verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
            Brand()
            Spacer(Modifier.height(24.dp))
            Text(stringResource(R.string.sign_in_hint), color = Muted, textAlign = TextAlign.Center)
            Spacer(Modifier.height(24.dp))
            ProfileButton(profile, choose)
            Spacer(Modifier.height(16.dp))
            if (error.isNotEmpty()) Text(error, Modifier.padding(bottom = 12.dp), color = Red)
            if (google == null) {
                if (busy) CircularProgressIndicator() else TextButton({ update(client) }) { Text(stringResource(R.string.reconnect)) }
                return@Column
            }
            if (google) {
                Button(onClick = { google(client) }, modifier = Modifier.fillMaxWidth().height(54.dp), enabled = !busy,
                    shape = round, border = stroke, colors = ButtonDefaults.buttonColors(containerColor = Sun, contentColor = Ink)) {
                    Text(stringResource(R.string.google), fontWeight = FontWeight.Bold)
                }
                TextButton({ fallback = !fallback }) { Text(stringResource(R.string.use_code)) }
            }
            if (fallback || !google) {
                OutlinedTextField(email, { email = it }, Modifier.fillMaxWidth(), singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email), label = { Text(stringResource(R.string.email)) })
                OutlinedTextField(code, { code = it }, Modifier.fillMaxWidth(), singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                    visualTransformation = PasswordVisualTransformation(), label = { Text(stringResource(R.string.code)) })
                Spacer(Modifier.height(16.dp))
                Button({
                    handoffPrefs.edit().clear().apply()
                    update(client) { login(code, email) }
                }, Modifier.fillMaxWidth(), enabled = !busy && email.isNotBlank() && code.isNotBlank()) {
                    Text(stringResource(R.string.sign_in))
                }
            }
        }
    }
}
