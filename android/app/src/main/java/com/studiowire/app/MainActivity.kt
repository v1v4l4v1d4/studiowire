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
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.lifecycleScope
import java.util.Locale
import kotlinx.coroutines.CancellationException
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

fun Throwable.notice(): String {
    if (this is CancellationException) throw this
    return if (this is HubError) message.orEmpty() else Hub.networkError()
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
    private val preferences by lazy { getSharedPreferences("handoff", MODE_PRIVATE) }

    private fun update(action: suspend () -> Unit = {}) {
        if (busy) return
        busy = true
        error = ""
        lifecycleScope.launch {
            try {
                action()
                account = Hub.account()
            } catch (e: Exception) {
                error = e.notice()
            } finally {
                busy = false
            }
        }
    }

    private fun google() {
        val verifier = Hub.verifier()
        preferences.edit().putString("verifier", verifier).apply()
        val uri = Uri.parse(Hub.origin + "/hub/google?android=" + Hub.challenge(verifier))
        runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri)) }
            .onFailure { error = getString(R.string.no_browser) }
    }

    private fun handoff(uri: Uri?): Boolean {
        if (uri == null || uri.scheme != "studiowire" || uri.host != "login" || !uri.isHierarchical) return false
        val verifier = preferences.getString("verifier", null) ?: return false
        if (uri.getQueryParameter("challenge") != Hub.challenge(verifier)) return false
        val code = uri.getQueryParameter("code") ?: return false
        preferences.edit().remove("verifier").apply()
        update { Hub.login(code, verifier = verifier) }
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
        Hub.init(this)
        if (!handoff(intent.data)) update()
        setContent {
            MaterialTheme(colorScheme = lightColorScheme(primary = Ink, background = Paper, onBackground = Ink)) {
                val user = account
                if (user != null && user.email.isNotBlank()) {
                    key(user.email) {
                        Studio(user, refresh = { update() }, logout = { update { Hub.logout(); account = null } },
                            error = error)
                    }
                } else Column(Modifier.screen(Paper)) {
                    if (error.isNotEmpty()) Text(error, Modifier.padding(16.dp), color = MaterialTheme.colorScheme.error)
                    if (user == null) Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        if (busy) CircularProgressIndicator() else TextButton({ update() }) { Text(stringResource(R.string.reconnect)) }
                    } else Login(user.google)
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
    private fun Login(google: Boolean) {
        var fallback by rememberSaveable { mutableStateOf(!google) }
        var email by rememberSaveable { mutableStateOf("") }
        var code by remember { mutableStateOf("") }
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp),
            verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
            Brand()
            Spacer(Modifier.height(24.dp))
            Text(stringResource(R.string.sign_in_hint))
            Spacer(Modifier.height(24.dp))
            if (google) {
                Button(onClick = { google() }, modifier = Modifier.fillMaxWidth().height(54.dp), enabled = !busy,
                    shape = round, border = stroke, colors = ButtonDefaults.buttonColors(containerColor = Sun, contentColor = Ink)) {
                    Text(stringResource(R.string.google), fontWeight = FontWeight.Bold)
                }
                TextButton({ fallback = !fallback }) { Text(stringResource(R.string.use_code)) }
            }
            if (fallback) {
                OutlinedTextField(email, { email = it }, Modifier.fillMaxWidth(), singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email), label = { Text(stringResource(R.string.email)) })
                OutlinedTextField(code, { code = it }, Modifier.fillMaxWidth(), singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                    visualTransformation = PasswordVisualTransformation(), label = { Text(stringResource(R.string.code)) })
                Spacer(Modifier.height(16.dp))
                Button({ update { Hub.login(code, email) } }, Modifier.fillMaxWidth(), enabled = !busy && email.isNotBlank() && code.isNotBlank()) {
                    Text(stringResource(R.string.sign_in))
                }
            }
        }
    }
}
