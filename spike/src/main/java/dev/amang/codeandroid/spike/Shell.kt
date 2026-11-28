package dev.amang.codeandroid.spike

import android.util.Log
import java.io.File
import java.io.OutputStream
import kotlin.concurrent.thread

/**
 * Runs one command at a time inside the rootfs and streams its output.
 * Lives in an object so it survives the activity being recreated.
 */
object Shell {
    private const val TAG = "spike"

    @Volatile private var process: Process? = null
    @Volatile private var stdin: OutputStream? = null
    private val listeners = mutableListOf<(String) -> Unit>()
    private val backlog = ArrayDeque<String>()
    private var logFile: File? = null

    val busy get() = process?.isAlive == true

    fun init(files: File) {
        logFile = File(files, "spike.log")
    }

    @Synchronized
    fun listen(listener: (String) -> Unit) {
        backlog.forEach(listener)
        listeners += listener
    }

    @Synchronized
    fun unlisten(listener: (String) -> Unit) {
        listeners -= listener
    }

    /** Everything shown on screen also goes to logcat (tag "spike") and files/spike.log, for adb. */
    @Synchronized
    fun emit(line: String) {
        Log.i(TAG, line)
        logFile?.appendText(line + "\n")
        backlog.addLast(line)
        while (backlog.size > 2000) backlog.removeFirst()
        listeners.forEach { it(line) }
    }

    fun run(runtime: Runtime, script: String) {
        if (busy) {
            emit("! busy; stop the running command first")
            return
        }
        emit("$ $script")
        val started = System.currentTimeMillis()
        val pb = ProcessBuilder(runtime.command(script)).redirectErrorStream(true).directory(runtime.files)
        pb.environment().apply {
            clear()
            putAll(runtime.hostEnvironment())
        }
        val p = try {
            pb.start()
        } catch (e: Exception) {
            emit("! could not start proot: $e")
            return
        }
        process = p
        stdin = p.outputStream
        thread(name = "shell-output") {
            p.inputStream.bufferedReader().useLines { lines -> lines.forEach { emit(it) } }
            val code = p.waitFor()
            emit("[exit $code after ${(System.currentTimeMillis() - started) / 1000}s]")
            process = null
            stdin = null
        }
    }

    /** Sends one line to the running command's stdin, e.g. a sign-in code. */
    fun send(line: String) {
        val out = stdin ?: return emit("! nothing is running")
        thread {
            runCatching {
                out.write((line + "\n").toByteArray())
                out.flush()
            }.onFailure { emit("! stdin: $it") }
        }
    }

    fun stop() {
        process?.destroy()
    }

    fun runOnHost(command: List<String>) {
        thread {
            runCatching {
                val p = ProcessBuilder(command).redirectErrorStream(true).start()
                p.inputStream.bufferedReader().useLines { lines -> lines.forEach { emit(it) } }
                emit("[host exit ${p.waitFor()}]")
            }.onFailure { emit("! $it") }
        }
    }
}
