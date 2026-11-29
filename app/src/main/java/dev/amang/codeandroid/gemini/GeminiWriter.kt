package dev.amang.codeandroid.gemini

import dev.amang.codeandroid.bridge.BridgeClient
import dev.amang.codeandroid.bridge.str
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

/**
 * Answers the bridge's `gemini.write` pushes (from Claude's `gemini` tool) with a `gemini.result` request:
 * the Gemini app's reply, or why there is none.
 */
class GeminiWriter(private val bridge: BridgeClient, private val web: GeminiWeb, private val scope: CoroutineScope) {
    fun handle(push: JsonObject) {
        val requestId = push.str("requestId") ?: return
        scope.launch(Dispatchers.IO) {
            val timeoutMs = ((push["timeoutSeconds"] as? JsonPrimitive)?.longOrNull ?: 600L).coerceIn(30L, 1800L) * 1000
            val outcome = runCatching {
                web.write(push.str("prompt").orEmpty(), push.str("model"), push.str("thinking"), timeoutMs)
            }
            runCatching {
                bridge.send("gemini.result", timeoutMs = 30_000) {
                    put("requestId", requestId)
                    outcome.onSuccess { r ->
                        put("text", r.text)
                        put("words", r.words)
                        put("seconds", r.seconds)
                        put("label", r.label)
                    }
                    outcome.onFailure { e ->
                        put("error", e.message ?: e.toString())
                        put("code", (e as? GeminiWeb.Fail)?.code ?: "error")
                    }
                }
            }
        }
    }
}
