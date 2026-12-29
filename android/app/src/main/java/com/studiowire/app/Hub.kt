package com.studiowire.app

import android.content.Context
import android.net.Uri
import android.util.Base64
import android.util.Base64OutputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

data class Node(val id: String, val name: String, val online: Boolean)
data class Account(val email: String, val nodes: List<Node>, val google: Boolean,
                   val name: String = "", val avatar: String = "")
data class Session(val id: String, val project: String, val path: String, val title: String, val projectId: String,
                   val state: String = "idle", val stateDetail: String = "",
                   val deliveryError: Boolean = false, val deliveryDetail: String = "")
data class Project(val id: String, val name: String, val path: String, val sessions: List<Session>, val existingOnly: Boolean = false)
data class Catalog(val id: String, val available: Boolean, val canCreate: Boolean, val error: String, val projects: List<Project>)
data class QuestionOption(val label: String, val description: String)
data class Question(val title: String, val custom: Boolean, val options: List<QuestionOption>)
data class Prompt(val id: String, val kind: String, val blocking: Boolean, val questions: List<Question>)
data class Pin(val id: Long, val targetType: String, val messageId: Long = 0L,
               val path: String = "", val kind: String, val sender: String = "", val mediaId: String = "",
               val line: Int = 0, val endLine: Int = 0, val title: String, val position: Int = 0, val time: Long = 0L)

data class Room(val id: String, val name: String, val members: Map<String, Session>, val archived: Boolean,
                val revision: Long, val incoming: Long, val prompts: List<Prompt> = emptyList(),
                val pins: List<Pin> = emptyList(), val lastSeen: Long? = null)
data class Rooms(val list: List<Room>, val sidecar: Boolean, val digest: String = "")
data class Attachment(val id: String, val name: String, val path: String = "", val kind: String = "") {
    val resolvedKind: String get() = resolveAttachmentKind(kind, id, name)
}
data class Delivery(val to: String, val status: String, val detail: String)
data class Note(val id: Long, val message: Long, val from: String, val start: Int, val end: Int,
                val line: Int, val lastLine: Int, val quote: String, val text: String,
                val targetPath: String = "", val targetKind: String = "", val targetMeta: String = "")
data class Message(val id: Long, val time: Long, val from: String, val to: String, val body: String,
                   val photos: List<Attachment>, val receipt: Delivery, val deliveries: List<Delivery>,
                   val comments: List<Note>, val batch: List<Note>)
data class ArtifactData(val path: String, val name: String, val kind: String, val size: Long,
                        val mime: String, val content: String, val reason: String, val comments: List<Note>,
                        val previewPath: String = "")
data class ArtifactRequest(val path: String, val sender: String, val messageId: Long,
                           val line: Int? = null, val endLine: Int? = null,
                           val mediaId: String? = null, val nameHint: String? = null)
class HubError(message: String) : Exception(message)

private fun <T> JSONArray?.objects(parse: (JSONObject) -> T): List<T> =
    if (this == null) emptyList() else List(length()) { parse(getJSONObject(it)) }

private fun session(j: JSONObject) = Session(j.getString("id"), j.optString("project"), j.optString("path"),
    j.optString("title"), j.optString("project_id"),
    j.optString("state", "idle").ifBlank { "idle" }, j.optString("state_detail"),
    j.optBoolean("delivery_error"), j.optString("delivery_detail"))

private fun prompt(p: JSONObject) = Prompt(p.getString("id"), p.getString("kind"), p.getBoolean("blocking"),
    p.optJSONArray("questions").objects { q ->
        Question(q.getString("title"), q.optBoolean("custom"), q.optJSONArray("options").objects {
            QuestionOption(it.getString("label"), it.optString("description"))
        })
    })

private fun pin(j: JSONObject) = Pin(
    j.getLong("id"), j.getString("target_type"), j.optLong("message_id"),
    j.optString("path"), j.getString("kind"), j.optString("sender"), j.optString("media_id"),
    j.optInt("line"), j.optInt("end_line"), j.getString("title"), j.optInt("position"), j.optLong("time"),
)

private fun room(j: JSONObject): Room {
    val members = j.getJSONObject("members")
    return Room(j.getString("id"), j.getString("name"),
        members.keys().asSequence().sortedBy { agents.indexOf(it) }.associateWith { session(members.getJSONObject(it)) },
        j.optBoolean("archived"), j.optLong("revision"), j.optLong("last_incoming_id"),
        j.optJSONArray("prompts").objects(::prompt), j.optJSONArray("pins").objects(::pin),
        if (j.has("last_seen_id")) j.getLong("last_seen_id") else null)
}

private fun delivery(j: JSONObject) = Delivery(j.getString("to"), j.getString("status"), j.optString("detail"))
private fun note(j: JSONObject) = Note(j.getLong("id"), j.getLong("message_id"), j.getString("from"),
    j.getInt("start"), j.getInt("end"), j.getInt("line"), j.getInt("last_line"), j.getString("quote"), j.getString("text"),
    j.optString("target_path"), j.optString("target_kind"), j.optString("target_meta"))
private fun message(j: JSONObject) = Message(j.getLong("id"), j.getLong("time"), j.getString("from"),
    j.getString("to"), j.getString("body"), j.optJSONArray("images").objects {
        Attachment(it.getString("id"), it.getString("name"), it.optString("path"), it.optString("kind"))
    }, delivery(j), j.optJSONArray("deliveries").objects(::delivery),
    j.optJSONArray("comments").objects(::note), j.optJSONArray("comment_batch").objects(::note))
private fun artifact(j: JSONObject) = ArtifactData(j.getString("path"), j.optString("name"),
    j.optString("kind", "unsupported"), j.optLong("size"), j.optString("mime"),
    j.optString("content"), j.optString("reason"), j.optJSONArray("comments").objects(::note),
    j.optString("preview_path"))

// Every request, including work still in flight during a switch, belongs to one origin.
class Hub(context: Context, val origin: String) {
    private val resources = context.resources
    private val auth = context.getSharedPreferences("hub", Context.MODE_PRIVATE)
    private val cookie = "__Secure-sw_session="

    init {
        // Only the original build-time Hub can import a legacy WebView login.
        if (origin == hubOrigin(BuildConfig.HUB) && !auth.contains(origin) && !auth.contains("profiles")) {
            val old = if (!context.dataDir.resolve("app_webview").isDirectory) "" else runCatching {
                val store = android.webkit.CookieManager.getInstance()
                val value = store.getCookie("$origin/hub/me").orEmpty().split(';').map { it.trim() }
                    .firstOrNull { it.startsWith(cookie) }.orEmpty()
                store.setCookie("$origin/hub/", "$cookie; Max-Age=0; Path=/hub/; Secure; HttpOnly")
                store.flush()
                value
            }.getOrDefault("")
            auth.edit().putString(origin, old).apply()
        }
    }

    private fun encode(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.NO_PADDING or Base64.NO_WRAP or Base64.URL_SAFE)
    fun verifier() = encode(ByteArray(32).also { SecureRandom().nextBytes(it) })
    fun challenge(verifier: String) = encode(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()))

    private suspend fun request(path: String, contentType: String = "application/json",
                                write: ((OutputStream) -> Unit)? = null): ByteArray = withContext(Dispatchers.IO) {
        val connection = URL("$origin/hub/$path").openConnection() as HttpURLConnection
        try {
            connection.connectTimeout = 12000
            connection.readTimeout = 90000
            connection.instanceFollowRedirects = false
            connection.setRequestProperty("X-StudioWire", "1")
            connection.setRequestProperty("Accept-Language", resources.configuration.locales[0].toLanguageTag())
            val session = auth.getString(origin, "").orEmpty()
            if (session.isNotEmpty()) connection.setRequestProperty("Cookie", session)
            if (write != null) {
                connection.doOutput = true
                connection.setChunkedStreamingMode(65536)
                connection.setRequestProperty("Content-Type", contentType)
                connection.outputStream.buffered().use(write)
            }
            val status = connection.responseCode
            if (status !in 200..299) {
                val error = connection.errorStream?.bufferedReader()?.use { it.readText() }.orEmpty()
                throw HubError(runCatching { JSONObject(error).getString("error") }.getOrDefault(resources.getString(R.string.connection_status, status)))
            }
            val cookieChange = when (path) {
                "login" -> connection.getHeaderField("Set-Cookie").orEmpty().substringBefore(';')
                    .takeIf { it.startsWith(cookie) && it.length > cookie.length }
                    ?: throw HubError(resources.getString(R.string.missing_session))
                "logout" -> ""
                else -> null
            }
            connection.inputStream.use { it.readBytes() } to cookieChange
        } finally {
            connection.disconnect()
        }
    }.let { (bytes, cookieChange) ->
        // Commit on the caller's coroutine only after the cancellable I/O boundary.
        if (cookieChange != null) auth.edit().putString(origin, cookieChange).apply()
        bytes
    }

    private suspend fun json(path: String, data: JSONObject? = null): JSONObject {
        val bytes = if (data == null) request(path) else request(path) { it.write(data.toString().toByteArray()) }
        return if (bytes.isEmpty()) JSONObject() else withContext(Dispatchers.Default) { JSONObject(String(bytes)) }
    }

    suspend fun login(code: String, email: String = "", verifier: String = "") {
        json("login", JSONObject().put("email", email.trim()).put("code", code.trim()).put("verifier", verifier))
    }
    suspend fun logout() { json("logout", JSONObject()) }
    suspend fun account(): Account {
        val j = try { json("me") } catch (_: JSONException) { throw HubError(resources.getString(R.string.invalid_hub)) }
        if (j.opt("google") !is Boolean || j.optJSONArray("nodes") == null)
            throw HubError(resources.getString(R.string.invalid_hub))
        return Account(j.optString("email"), j.optJSONArray("nodes").objects {
            Node(it.getString("id"), it.getString("name"), it.getBoolean("online"))
        }, j.optBoolean("google"), j.optString("name"), j.optString("avatar"))
    }
    suspend fun avatar(id: String) = request("avatar/${Uri.encode(id)}")
    suspend fun enroll(): String {
        val j = json("enroll", JSONObject())
        // A custom Hub supplies a token, never shell syntax or a different destination.
        val token = j.optString("token")
        if (!token.matches(Regex("[A-Za-z0-9_-]{43}"))) throw HubError(resources.getString(R.string.invalid_hub))
        val address = if ('[' in origin) "'$origin'" else origin
        return "studiowire node join --hub $address --token $token"
    }
    suspend fun remove(node: String) { json("nodes/${Uri.encode(node)}/remove", JSONObject()) }

    inner class Api(private val nodeId: String, private val images: ImageCache) {
        private var binaryUpload = false
        private val base = "nodes/${Uri.encode(nodeId)}/api/"

        fun previewUrl(previewPath: String): String {
            if (previewPath.isBlank()) return ""
            val rest = previewPath.removePrefix("preview/")
            return "$origin/hub/preview/${Uri.encode(nodeId)}/$rest"
        }
        suspend fun answer(room: String, prompt: String, answers: List<String>, dismiss: Boolean) {
            val body = JSONObject().put("id", prompt)
            if (dismiss) body.put("dismiss", true) else body.put("answers", JSONArray(answers))
            json(roomPath(room) + "/answers", body)
        }

        private fun roomPath(id: String) = base + "rooms/" + Uri.encode(id)

        suspend fun rooms(previous: Rooms? = null): Rooms {
            val digest = previous?.digest.orEmpty()
            val query = if (digest.isEmpty()) "" else "?digest=" + Uri.encode(digest)
            val j = json(base + "rooms" + query)
            if (j.optBoolean("unchanged")) {
                check(previous != null && digest.isNotEmpty() && digest == j.getString("digest"))
                return previous
            }
            binaryUpload = j.optBoolean("binary_upload")
            return Rooms(j.getJSONArray("rooms").objects(::room), j.optBoolean("sidecar"), j.optString("digest"))
        }

        suspend fun markSeen(id: String, incoming: Long) {
            json(roomPath(id) + "/seen", JSONObject().put("id", incoming))
        }
        suspend fun catalog() = withContext(Dispatchers.Default) {
            json(base + "sessions").optJSONArray("agents").objects { a ->
                Catalog(a.getString("id"), a.optBoolean("available"), a.optBoolean("can_create"), a.optString("error"),
                    a.optJSONArray("projects").objects { p ->
                        Project(p.getString("id"), p.getString("name"), p.optString("path"), p.optJSONArray("sessions").objects(::session), p.optBoolean("existing_only"))
                    })
            }
        }
        suspend fun save(old: Room?, name: String, selection: Map<String, Session>, prompt: String): Room {
            val changes = JSONObject()
            for (id in selection.keys + old?.members.orEmpty().keys) {
                val s = selection[id]
                if (s != null && s.id == old?.members?.get(id)?.id) continue
                changes.put(id, when {
                    s == null -> JSONObject()
                    s.id.isEmpty() -> JSONObject().put("project_id", s.projectId)
                    else -> JSONObject().put("session_id", s.id)
                })
            }
            val body = JSONObject().put("initial_prompt", prompt.trim())
            if (old == null) return room(json(base + "rooms", body.put("name", name.trim()).put("members", changes)))
            var result = old
            if (name.trim() != old.name) result = room(json(roomPath(old.id) + "/name", JSONObject().put("name", name.trim())))
            if (changes.length() > 0) result = room(json(roomPath(old.id) + "/members", body.put("changes", changes)))
            return result
        }
        fun pinDrawerKey(roomId: String) = "$origin|$nodeId|$roomId"

        suspend fun addPin(roomId: String, target: Pin): Room {
            val body = JSONObject().put("target_type", target.targetType).put("title", target.title)
            if (target.messageId > 0) body.put("message_id", target.messageId)
            if (target.targetType == "artifact") {
                body.put("path", target.path).put("kind", target.kind).put("sender", target.sender)
                    .put("media_id", target.mediaId).put("line", target.line).put("end_line", target.endLine)
            }
            return room(json(roomPath(roomId) + "/pins", body))
        }

        suspend fun deletePin(roomId: String, pinId: Long): Room =
            room(json(roomPath(roomId) + "/pins/delete", JSONObject().put("id", pinId)))

        suspend fun reorderPins(roomId: String, ids: List<Long>): Room =
            room(json(roomPath(roomId) + "/pins/reorder", JSONObject().put("ids", JSONArray(ids))))

        suspend fun archiveOrDelete(r: Room) {
            json(roomPath(r.id) + if (r.archived) "/delete" else "/archive", JSONObject())
        }
        suspend fun history(id: String, mine: Boolean, before: Long? = null) = withContext(Dispatchers.Default) {
            val query = listOfNotNull(if (mine) "filter=mine" else null, before?.let { "before=$it" })
            val url = roomPath(id) + "/messages" + if (query.isEmpty()) "" else query.joinToString("&", "?")
            val raw = String(request(url))
            if (raw == "null") emptyList() else JSONArray(raw).objects(::message)
        }
        suspend fun image(id: String, full: Boolean): ByteArray {
            require(id.matches(Regex("""[\d-]+/[\w-]+\.\w+""")))
            val path = base + "media/" + id + if (full) "" else "?thumb=1"
            return images.load(path) { request(path) }
        }
        fun peekImage(id: String, full: Boolean): ByteArray? {
            val path = base + "media/" + id + if (full) "" else "?thumb=1"
            return images.peek(path)
        }
        suspend fun artifact(room: String, path: String, sender: String): ArtifactData {
            val url = roomPath(room) + "/artifact?path=" + Uri.encode(path) + "&sender=" + Uri.encode(sender)
            return artifact(json(url))
        }
        suspend fun artifactRaw(room: String, path: String, sender: String, thumb: Boolean = false, cacheable: Boolean = true): ByteArray {
            val url = roomPath(room) + "/artifact?path=" + Uri.encode(path) + "&sender=" + Uri.encode(sender) + "&raw=1" + if (thumb) "&thumb=1" else ""
            return if (cacheable) images.load(url) { request(url) } else request(url)
        }
        fun peekArtifactRaw(room: String, path: String, sender: String, thumb: Boolean): ByteArray? {
            val url = roomPath(room) + "/artifact?path=" + Uri.encode(path) + "&sender=" + Uri.encode(sender) + "&raw=1" + if (thumb) "&thumb=1" else ""
            return images.peek(url)
        }
        suspend fun comment(room: String, message: Long, selection: Passage, text: String): Note =
            note(json(roomPath(room) + "/comments", JSONObject().put("message_id", message)
                .put("start", selection.start).put("end", selection.end).put("quote", selection.quote)
                .put("text", text.trim()).put("key", selection.key)))
        suspend fun artifactComment(room: String, message: Long, targetPath: String, targetKind: String,
                                    targetMeta: String, start: Int, end: Int, quote: String, text: String,
                                    key: String = UUID.randomUUID().toString()): Note {
            val payload = JSONObject().put("message_id", message).put("start", start).put("end", end)
                .put("quote", quote).put("text", text.trim()).put("key", key)
                .put("target_path", targetPath).put("target_kind", targetKind)
            if (targetMeta.isNotEmpty()) payload.put("target_meta", targetMeta)
            return note(json(roomPath(room) + "/comments", payload))
        }

        suspend fun updateComment(room: String, id: Long, text: String): Note =
            note(json(roomPath(room) + "/comments/update", JSONObject().put("id", id).put("text", text.trim())))

        suspend fun deleteComment(room: String, id: Long) {
            json(roomPath(room) + "/comments/delete", JSONObject().put("id", id))
        }

        suspend fun revokePreview(room: String, targetUrl: String) {
            json(roomPath(room) + "/preview/revoke", JSONObject().put("path", targetUrl))
        }

        suspend fun send(id: String, key: String, to: String, body: String, photos: List<Photo>, comments: List<Note>): Message {
            val fields = JSONObject().put("to", to).put("body", body).put("key", key)
            if (comments.isNotEmpty()) fields.put("comment_ids", JSONArray(comments.map { it.id }))
            val path = roomPath(id) + "/messages"
            if (photos.isEmpty()) return message(json(path, fields))
            val bytes = if (binaryUpload) {
                val boundary = "StudioWire-" + UUID.randomUUID()
                request(path, "multipart/form-data; boundary=$boundary") { out ->
                    fun emit(s: String) = out.write(s.toByteArray())
                    emit("--$boundary\r\nContent-Disposition: form-data; name=\"message\"\r\n\r\n$fields\r\n")
                    for (photo in photos) {
                        val name = photo.name.replace("\r", "%0D").replace("\n", "%0A")
                            .replace("\"", "%22").replace("\\", "_")
                        emit("--$boundary\r\nContent-Disposition: form-data; name=\"images\"; filename=\"$name\"\r\n")
                        emit("Content-Type: application/octet-stream\r\n\r\n")
                        photo.writeTo(out)
                        emit("\r\n")
                    }
                    emit("--$boundary--\r\n")
                }
            } else request(path) { out ->
                // Legacy nodes only accept JSON.
                fun emit(s: String) = out.write(s.toByteArray())
                emit(fields.toString().dropLast(1) + ",\"images\":[")
                photos.forEachIndexed { i, photo ->
                    if (i > 0) emit(",")
                    emit("{\"name\":" + JSONObject.quote(photo.name) + ",\"data\":\"")
                    Base64OutputStream(out, Base64.NO_WRAP or Base64.NO_CLOSE).use { photo.writeTo(it) }
                    emit("\"}")
                }
                emit("]}")
            }
            return message(JSONObject(String(bytes)))
        }
    }
}
