package dev.amang.codeandroid.runtime

import android.content.Context
import android.os.Process as AndroidProcess
import android.system.Os
import dev.amang.codeandroid.BuildConfig
import java.io.File
import java.io.OutputStream
import java.util.concurrent.TimeUnit

/**
 * The embedded Linux environment: a Debian rootfs in the app's own storage, entered through proot.
 *
 * filesDir/
 *   bin/       proot, its loaders and the two Android libraries it links against (copied from the APK)
 *   debian/    the rootfs; the guest sees it as /
 *   tmp/       proot's scratch directory
 *   fakeproc/  stand-ins for /proc files Android hides from apps
 *   logs/      setup and bridge logs
 *
 * Only works while the app targets SDK 28 or lower: later targets may not exec() files from their own storage.
 */
class Runtime(context: Context) {
    val files: File = context.filesDir
    val bin = File(files, "bin")
    val rootfs = File(files, "debian")
    val tmp = File(files, "tmp")
    val logs = File(files, "logs")
    private val fakeProc = File(files, "fakeproc")
    private val assets = context.assets

    /** The rootfs has been unpacked and prepared; packages may still be missing. */
    val rootfsReady: Boolean get() = File(rootfs, READY_MARKER).exists()

    /** Everything the bridge needs is in place. */
    val installed: Boolean
        get() = rootfsReady && guestFile("$BRIDGE_DIR/server.js").exists() && guestFile(CLAUDE_BIN).exists()

    /** The version of the bridge inside the rootfs, which may lag behind the app after an update. */
    val installedBridgeVersion: String?
        get() = runCatching { guestFile(BRIDGE_VERSION_FILE).readText().trim() }.getOrNull()

    fun guestFile(path: String) = File(rootfs, path.trimStart('/'))

    /** Copies proot out of the APK when this build's copy is not there yet. */
    fun installBinaries() {
        val marker = File(bin, ".version")
        if (marker.exists() && marker.readText() == BuildConfig.VERSION_CODE.toString()) return
        bin.mkdirs()
        for (name in assets.list("runtime").orEmpty()) {
            val target = File(bin, name)
            val partial = File(bin, "$name.partial")
            assets.open("runtime/$name").use { input -> partial.outputStream().use { input.copyTo(it) } }
            Os.chmod(partial.path, "700".toInt(8))
            check(partial.renameTo(target)) { "Could not install $name" }
        }
        marker.writeText(BuildConfig.VERSION_CODE.toString())
    }

    /** Files the rootfs needs that a container image leaves to the container runtime. */
    fun prepareRootfs(root: File = rootfs) {
        File(root, "etc/resolv.conf").apply {
            delete()
            writeText("nameserver 1.1.1.1\nnameserver 8.8.8.8\n")
        }
        File(root, "etc/hosts").writeText("127.0.0.1 localhost\n::1 localhost ip6-localhost ip6-loopback\n")
        File(root, "etc/apt/apt.conf.d/99android").writeText(
            // apt drops privileges to _apt, which proot's fake root cannot do. Phones often lack an IPv6 route.
            "APT::Sandbox::User \"root\";\nAcquire::ForceIPv4 \"true\";\nAcquire::Retries \"3\";\n",
        )
        File(root, "tmp").mkdirs()
        Os.chmod(File(root, "tmp").path, "1777".toInt(8))
        File(root, "root").mkdirs()
        File(root, READY_MARKER).writeText("1")
    }

    /**
     * Starts [script] with bash inside the rootfs, as proot's fake root. Output and errors are merged.
     * [env] is added to a small fixed environment; nothing from the app's own environment leaks in.
     */
    fun start(script: String, env: Map<String, String> = emptyMap(), cwd: String = "/root"): GuestProcess {
        tmp.mkdirs()
        writeFakeProc()
        val guestEnv = baseEnv + env
        val command = buildList {
            // The shell prints its pid and then becomes proot, so the pid is proot's: see GuestProcess.terminate.
            addAll(listOf("/system/bin/sh", "-c", "echo \$\$; exec \"\$0\" \"\$@\""))
            add(File(bin, "proot").path)
            addAll(listOf("--kill-on-exit", "--link2symlink", "--sysvipc", "-L", "-0"))
            addAll(listOf("-r", rootfs.path))
            for (dir in listOf("/dev", "/proc", "/sys")) addAll(listOf("-b", dir))
            addAll(listOf("-b", "/proc/self/fd:/dev/fd"))
            addAll(listOf("-b", "/proc/self/fd/0:/dev/stdin", "-b", "/proc/self/fd/1:/dev/stdout", "-b", "/proc/self/fd/2:/dev/stderr"))
            addAll(listOf("-b", "${File(rootfs, "tmp").path}:/dev/shm"))
            // The phone's own storage, at the same path the app uses, plus the usual /sdcard alias.
            if (File(SHARED_STORAGE).exists()) addAll(listOf("-b", SHARED_STORAGE, "-b", "$SHARED_STORAGE:/sdcard"))
            addAll(procBinds())
            addAll(listOf("-w", cwd))
            add("/usr/bin/env")
            add("-i")
            guestEnv.forEach { (k, v) -> add("$k=$v") }
            // Debian's /etc/profile resets PATH for login shells, so set it again after it has run.
            addAll(listOf("/bin/bash", "-lc", "export PATH='${guestEnv.getValue("PATH")}'; $script"))
        }
        val builder = ProcessBuilder(command).redirectErrorStream(true).directory(files)
        builder.environment().apply {
            clear()
            putAll(hostEnv)
        }
        val process = builder.start()
        val pid = readPid(process)
        return GuestProcess(process, pid)
    }

    private fun readPid(process: Process): Int {
        val stream = process.inputStream
        val line = StringBuilder()
        while (true) {
            val c = stream.read()
            if (c < 0 || c == '\n'.code) break
            line.append(c.toChar())
        }
        return line.toString().trim().toIntOrNull() ?: -1
    }

    private val baseEnv = linkedMapOf(
        "HOME" to "/root",
        "USER" to "root",
        "LOGNAME" to "root",
        "SHELL" to "/bin/bash",
        "TERM" to "xterm-256color",
        "LANG" to "C.UTF-8",
        "TMPDIR" to "/tmp",
        "DEBIAN_FRONTEND" to "noninteractive",
        "PATH" to "/root/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    )

    /** For proot itself, an Android program. */
    private val hostEnv: Map<String, String>
        get() = mapOf(
            "PATH" to "${bin.path}:/system/bin",
            "LD_LIBRARY_PATH" to bin.path,
            "PROOT_TMP_DIR" to tmp.path,
            "PROOT_LOADER" to File(bin, "loader").path,
            "PROOT_LOADER_32" to File(bin, "loader32").path,
            "HOME" to files.path,
            "TMPDIR" to tmp.path,
        )

    /** Android hides some /proc files from apps; programs that read them get stand-ins instead. */
    private fun procBinds(): List<String> =
        FAKE_PROC_FILES.flatMap { name ->
            val readable = runCatching { File("/proc/$name").readText() }.isSuccess
            if (readable) emptyList() else listOf("-b", "${File(fakeProc, name).path}:/proc/$name")
        }

    private fun writeFakeProc() {
        if (File(fakeProc, "stat").exists()) return
        fakeProc.mkdirs()
        val cpus = java.lang.Runtime.getRuntime().availableProcessors()
        val perCpu = (0 until cpus).joinToString("") { "cpu$it 1000 0 1000 100000 0 0 0 0 0 0\n" }
        File(fakeProc, "stat").writeText(
            "cpu  ${cpus * 1000} 0 ${cpus * 1000} ${cpus * 100000} 0 0 0 0 0 0\n$perCpu" +
                "intr 0\nctxt 0\nbtime 0\nprocesses 1\nprocs_running 1\nprocs_blocked 0\nsoftirq 0 0 0 0 0 0 0 0 0 0 0\n",
        )
        File(fakeProc, "loadavg").writeText("0.12 0.07 0.02 2/165 765\n")
        File(fakeProc, "uptime").writeText("124.08 932.80\n")
        File(fakeProc, "vmstat").writeText("nr_free_pages 1000000\n")
    }

    companion object {
        const val SHARED_STORAGE = "/storage/emulated/0"
        const val BRIDGE_DIR = "/opt/code-bridge/app"
        const val BRIDGE_VERSION_FILE = "/opt/code-bridge/version"
        const val CLAUDE_BIN = "/opt/claude/claude"
        private const val READY_MARKER = ".code-android-ready"
        private val FAKE_PROC_FILES = listOf("stat", "loadavg", "uptime", "vmstat")
    }
}

/** A command running inside the rootfs. [pid] is proot's, or -1 if it could not be read. */
class GuestProcess(val process: Process, val pid: Int) {
    val output get() = process.inputStream
    val input: OutputStream get() = process.outputStream
    val alive get() = process.isAlive

    fun waitFor(): Int = process.waitFor()

    /**
     * Asks proot to stop, which ends everything it started (--kill-on-exit). Killing proot outright would
     * leave its children running, detached, so SIGKILL is only the fallback.
     */
    fun terminate(graceMs: Long = 3000) {
        if (!process.isAlive) return
        if (pid > 0) AndroidProcess.sendSignal(pid, 15)
        if (!process.waitFor(graceMs, TimeUnit.MILLISECONDS)) process.destroy()
    }
}
