package dev.amang.codeandroid.runtime

import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.File
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.DigestInputStream
import java.security.MessageDigest
import java.util.zip.GZIPInputStream

/**
 * Downloads Debian's official arm64 container image (one layer) from Docker Hub and unpacks it.
 * The layer's digest is its SHA-256, so the download is checked against the registry's own manifest.
 */
class RootfsInstaller(private val log: (String) -> Unit, private val progress: (Int) -> Unit) {
    private val repo = "library/debian"
    private val tag = "trixie-slim"

    fun install(target: File) {
        val token = JSONObject(
            get("https://auth.docker.io/token?service=registry.docker.io&scope=repository:$repo:pull").use { it.bufferedReader().readText() },
        ).getString("token")
        val auth = "Bearer $token"

        val index = JSONObject(
            get(
                "https://registry-1.docker.io/v2/$repo/manifests/$tag", auth,
                "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json",
            ).use { it.bufferedReader().readText() },
        )
        val manifests = index.getJSONArray("manifests")
        val arm64 = (0 until manifests.length()).map { manifests.getJSONObject(it) }.first {
            val p = it.getJSONObject("platform")
            p.optString("architecture") == "arm64" && p.optString("os") == "linux"
        }.getString("digest")

        val manifest = JSONObject(
            get(
                "https://registry-1.docker.io/v2/$repo/manifests/$arm64", auth,
                "application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json",
            ).use { it.bufferedReader().readText() },
        )
        val layers = manifest.getJSONArray("layers")
        require(layers.length() == 1) { "Expected a single-layer image, got ${layers.length()}" }
        val layer = layers.getJSONObject(0)
        val digest = layer.getString("digest")
        val size = layer.getLong("size")
        log("Debian $tag arm64 layer $digest (${size / 1_000_000} MB)")

        val partial = File(target.parentFile, "${target.name}.partial")
        partial.deleteRecursively()
        partial.mkdirs()

        val sha = MessageDigest.getInstance("SHA-256")
        val started = System.currentTimeMillis()
        get("https://registry-1.docker.io/v2/$repo/blobs/$digest", auth).use { raw ->
            val counted = ProgressStream(raw, size, progress)
            val hashed = DigestInputStream(counted, sha)
            val entries = TarExtractor(partial).extract(GZIPInputStream(BufferedInputStream(hashed, 1 shl 16), 1 shl 16))
            // Read whatever gzip left unread so the hash covers the whole blob.
            val sink = ByteArray(1 shl 16)
            while (hashed.read(sink) >= 0) Unit
            log("Unpacked $entries entries in ${(System.currentTimeMillis() - started) / 1000}s")
        }
        val actual = "sha256:" + sha.digest().joinToString("") { "%02x".format(it) }
        if (actual != digest) {
            partial.deleteRecursively()
            error("Checksum mismatch: expected $digest, got $actual")
        }
        log("Checksum OK")
        target.deleteRecursively()
        check(partial.renameTo(target)) { "Could not move the rootfs into place" }
    }

    private fun get(url: String, auth: String? = null, accept: String? = null): InputStream {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.connectTimeout = 20_000
        conn.readTimeout = 60_000
        auth?.let { conn.setRequestProperty("Authorization", it) }
        accept?.let { conn.setRequestProperty("Accept", it) }
        val code = conn.responseCode
        if (code !in 200..299) error("GET $url: HTTP $code")
        return conn.inputStream
    }

    private class ProgressStream(private val inner: InputStream, private val total: Long, private val report: (Int) -> Unit) :
        InputStream() {
        private var read = 0L
        private var last = -1

        private fun count(n: Int) {
            if (n <= 0) return
            read += n
            val pct = (read * 100 / total).toInt()
            if (pct != last) {
                last = pct
                report(pct)
            }
        }

        override fun read(): Int = inner.read().also { if (it >= 0) count(1) }
        override fun read(b: ByteArray, off: Int, len: Int): Int = inner.read(b, off, len).also { count(it) }
        override fun close() = inner.close()
    }
}
