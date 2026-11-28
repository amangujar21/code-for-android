package dev.amang.codeandroid.runtime

import android.system.Os
import java.io.EOFException
import java.io.File
import java.io.InputStream
import java.io.OutputStream

/**
 * Minimal tar reader: ustar, GNU long names and pax path/linkpath/size. Writes regular files, directories
 * and symlinks; hard links become copies (apps may not create hard links). Nothing can land outside [root].
 */
class TarExtractor(private val root: File) {
    private val rootPath = root.canonicalPath

    fun extract(input: InputStream): Int {
        val header = ByteArray(512)
        var longName: String? = null
        var longLink: String? = null
        var pax: Map<String, String> = emptyMap()
        var count = 0
        val dirs = mutableListOf<Pair<File, Int>>()

        while (true) {
            if (!readBlock(input, header)) break
            if (header.all { it.toInt() == 0 }) break

            val type = header[156].toInt().toChar()
            var size = parseSize(header)
            pax["size"]?.let { size = it.toLong() }
            val name = pax["path"] ?: longName ?: ustarName(header)
            val link = pax["linkpath"] ?: longLink ?: cString(header, 157, 100)
            val mode = parseOctal(header, 100, 8).toInt()

            when (type) {
                'L' -> { longName = readString(input, size); continue }
                'K' -> { longLink = readString(input, size); continue }
                'x' -> { pax = parsePax(readString(input, size)); continue }
                'g' -> { skip(input, padded(size)); continue }
            }
            longName = null
            longLink = null
            pax = emptyMap()

            val out = resolve(name)
            if (out == null) {
                skip(input, padded(size))
                continue
            }
            when (type) {
                '5' -> {
                    out.mkdirs()
                    dirs += out to mode
                }
                '2' -> {
                    out.parentFile?.mkdirs()
                    removeExisting(out)
                    Os.symlink(link, out.path)
                }
                '1' -> {
                    val source = resolve(link)
                    out.parentFile?.mkdirs()
                    removeExisting(out)
                    if (source != null && source.isFile) {
                        source.copyTo(out)
                        Os.chmod(out.path, (Os.stat(source.path).st_mode and "7777".toInt(8)))
                    }
                }
                '0', '\u0000', '7' -> {
                    out.parentFile?.mkdirs()
                    removeExisting(out)
                    out.outputStream().use { copyExactly(input, it, size) }
                    skip(input, padded(size) - size)
                    // Keep the owner able to rewrite and delete; there is no real root to fall back on.
                    Os.chmod(out.path, (mode and "777".toInt(8)) or "600".toInt(8))
                    count++
                    continue
                }
                else -> Unit // devices, fifos: not needed in a container layer
            }
            skip(input, padded(size))
            count++
        }
        // Directory modes last, so read-only directories do not block their own contents.
        for ((dir, mode) in dirs.asReversed()) Os.chmod(dir.path, (mode and "7777".toInt(8)) or "700".toInt(8))
        return count
    }

    private fun resolve(name: String): File? {
        val clean = name.trimStart('/').removePrefix("./").trimEnd('/')
        if (clean.isEmpty() || clean.split('/').any { it == ".." }) return null
        val file = File(root, clean)
        // The parent is resolved through symlinks, so an absolute link in the archive cannot redirect a write
        // outside the rootfs. The entry itself is not resolved: it may legitimately be a symlink.
        val parent = file.parentFile?.canonicalPath ?: return null
        return if (parent == rootPath || parent.startsWith(rootPath + File.separator)) file else null
    }

    private fun removeExisting(file: File) {
        runCatching { Os.lstat(file.path) }.onSuccess {
            if (file.isDirectory && !isSymlink(file)) file.deleteRecursively() else file.delete()
        }
    }

    private fun isSymlink(file: File) = runCatching {
        (Os.lstat(file.path).st_mode and "170000".toInt(8)) == "120000".toInt(8)
    }.getOrDefault(false)

    private fun ustarName(h: ByteArray): String {
        val name = cString(h, 0, 100)
        val magic = String(h, 257, 5, Charsets.US_ASCII)
        val prefix = if (magic == "ustar") cString(h, 345, 155) else ""
        return if (prefix.isNotEmpty()) "$prefix/$name" else name
    }

    private fun parseSize(h: ByteArray): Long {
        if (h[124].toInt() and 0x80 != 0) {
            var v = 0L
            for (i in 125 until 136) v = (v shl 8) or (h[i].toLong() and 0xff)
            return v
        }
        return parseOctal(h, 124, 12)
    }

    private fun parseOctal(h: ByteArray, off: Int, len: Int): Long {
        val s = String(h, off, len, Charsets.US_ASCII).trim { it == ' ' || it == '\u0000' }
        return if (s.isEmpty()) 0 else s.toLong(8)
    }

    private fun cString(h: ByteArray, off: Int, len: Int): String {
        var end = off
        while (end < off + len && h[end].toInt() != 0) end++
        return String(h, off, end - off, Charsets.UTF_8)
    }

    private fun parsePax(text: String): Map<String, String> = buildMap {
        var i = 0
        while (i < text.length) {
            val space = text.indexOf(' ', i)
            if (space < 0) break
            val len = text.substring(i, space).toInt()
            val record = text.substring(space + 1, i + len - 1)
            val eq = record.indexOf('=')
            if (eq > 0) put(record.substring(0, eq), record.substring(eq + 1))
            i += len
        }
    }

    private fun readString(input: InputStream, size: Long): String {
        val bytes = ByteArray(size.toInt())
        readFully(input, bytes)
        skip(input, padded(size) - size)
        return String(bytes, Charsets.UTF_8).trimEnd('\u0000')
    }

    private fun padded(size: Long) = (size + 511) / 512 * 512

    private fun readBlock(input: InputStream, buf: ByteArray): Boolean {
        var n = 0
        while (n < buf.size) {
            val r = input.read(buf, n, buf.size - n)
            if (r < 0) return if (n == 0) false else throw EOFException("Truncated tar header")
            n += r
        }
        return true
    }

    private fun readFully(input: InputStream, buf: ByteArray) {
        var n = 0
        while (n < buf.size) {
            val r = input.read(buf, n, buf.size - n)
            if (r < 0) throw EOFException()
            n += r
        }
    }

    private fun copyExactly(input: InputStream, out: OutputStream, size: Long) {
        val buf = ByteArray(1 shl 16)
        var left = size
        while (left > 0) {
            val r = input.read(buf, 0, minOf(buf.size.toLong(), left).toInt())
            if (r < 0) throw EOFException()
            out.write(buf, 0, r)
            left -= r
        }
    }

    private fun skip(input: InputStream, n: Long) {
        var left = n
        val buf = ByteArray(8192)
        while (left > 0) {
            val r = input.read(buf, 0, minOf(buf.size.toLong(), left).toInt())
            if (r < 0) throw EOFException()
            left -= r
        }
    }
}
