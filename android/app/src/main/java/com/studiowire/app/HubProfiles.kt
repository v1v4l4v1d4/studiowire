package com.studiowire.app

import android.content.SharedPreferences
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.net.URI
import org.json.JSONArray
import org.json.JSONObject

const val OFFICIAL_HUB = "https://console.sophist.dev"

// The origin is also the key used by existing versions for the session and node preferences.
fun hubOrigin(input: String): String? {
    val uri = runCatching { URI(input.trim()) }.getOrNull() ?: return null
    if (!uri.scheme.equals("https", ignoreCase = true) || uri.rawUserInfo != null ||
        uri.rawQuery != null || uri.rawFragment != null || uri.rawPath !in listOf("", "/")) return null
    val host = uri.host?.lowercase() ?: return null
    if (host.isEmpty() || '%' in host || uri.rawAuthority.endsWith(':')) return null
    val port = uri.port
    if (port != -1 && port !in 1..65535) return null
    return "https://$host" + if (port == -1 || port == 443) "" else ":$port"
}

data class HubProfile(val origin: String, val name: String = "")

data class HubProfiles(val items: List<HubProfile>, val active: String) {
    val current = items.first { it.origin == active }

    fun select(origin: String) = copy(active = origin)

    fun save(previous: String?, profile: HubProfile): HubProfiles {
        require(items.none { it.origin == profile.origin && it.origin != previous })
        if (previous == null) return HubProfiles(items + profile, profile.origin)
        require(items.any { it.origin == previous })
        return HubProfiles(items.map { if (it.origin == previous) profile else it },
            if (active == previous) profile.origin else active)
    }

    fun remove(origin: String): HubProfiles {
        val rest = items.filterNot { it.origin == origin }.ifEmpty { listOf(HubProfile(OFFICIAL_HUB)) }
        return HubProfiles(rest, if (active == origin) rest.first().origin else active)
    }
}

class ProfileStore(private val prefs: SharedPreferences) {
    var state by mutableStateOf(load())
        private set

    private fun load(): HubProfiles {
        val saved = prefs.getString("profiles", null)
        val items = if (saved == null) emptyList() else runCatching {
            val array = JSONArray(saved)
            (0 until array.length()).mapNotNull { i ->
                val item = array.optJSONObject(i) ?: return@mapNotNull null
                val origin = hubOrigin(item.optString("origin")) ?: return@mapNotNull null
                HubProfile(origin, item.optString("name"))
            }.distinctBy { it.origin }
        }.getOrDefault(emptyList())
        val list = items.ifEmpty { listOf(HubProfile(hubOrigin(BuildConfig.HUB) ?: OFFICIAL_HUB)) }
        val selected = prefs.getString("active", null)
        return HubProfiles(list, list.find { it.origin == selected }?.origin ?: list.first().origin)
    }

    fun save(after: HubProfiles) {
        val json = JSONArray()
        for (item in after.items) json.put(JSONObject().put("name", item.name).put("origin", item.origin))
        val edit = prefs.edit().putString("profiles", json.toString()).putString("active", after.active)
        // Changing or removing a URL forgets its cookie. Just switching keeps both logins.
        for (old in state.items) if (after.items.none { it.origin == old.origin }) edit.remove(old.origin)
        edit.apply()
        state = after
    }
}
