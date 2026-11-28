package dev.amang.codeandroid.spike

import android.content.Context
import android.system.Os
import java.io.File

/**
 * Where everything lives, and how to start a command inside the Debian rootfs through proot.
 *
 * filesDir/
 *   bin/      proot, its loaders and the two bionic libraries it links against (from the APK's assets)
 *   debian/   the rootfs
 *   tmp/      proot's scratch directory
 *   fakeproc/ stand-ins for /proc files Android hides from apps
 */
private const val GUEST_PATH = "/root/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

class Runtime(context: Context) {
    val files: File = context.filesDir
    val bin = File(files, "bin")
    val rootfs = File(files, "debian")
    val tmp = File(files, "tmp")
    private val fakeProc = File(files, "fakeproc")
    private val assets = context.assets

    val rootfsReady get() = File(rootfs, ".spike-ready").exists()

    /** Copies the proot binaries out of the APK. Cheap, so it runs on every start. */
    fun installBinaries() {
        bin.mkdirs()
        tmp.mkdirs()
        for (name in assets.list("runtime").orEmpty()) {
            val target = File(bin, name)
            assets.open("runtime/$name").use { input -> target.outputStream().use { input.copyTo(it) } }
            Os.chmod(target.path, "700".toInt(8))
        }
        writeFakeProc()
    }

    /** Files the rootfs needs that the container image leaves to the container runtime. */
    fun prepareRootfs() {
        File(rootfs, "etc/resolv.conf").apply { delete(); writeText("nameserver 1.1.1.1\nnameserver 8.8.8.8\n") }
        File(rootfs, "etc/hosts").writeText("127.0.0.1 localhost\n::1 localhost ip6-localhost ip6-loopback\n")
        // apt drops privileges to _apt, which proot's fake root cannot do.
        File(rootfs, "etc/apt/apt.conf.d/99proot").writeText("APT::Sandbox::User \"root\";\n")
        File(rootfs, "tmp").mkdirs()
        Os.chmod(File(rootfs, "tmp").path, "1777".toInt(8))
        File(rootfs, "root").mkdirs()
        File(rootfs, ".spike-ready").writeText("1")
    }

    private fun writeFakeProc() {
        fakeProc.mkdirs()
        val cpus = java.lang.Runtime.getRuntime().availableProcessors()
        val cpuLines = (0 until cpus).joinToString("") { "cpu$it 1000 0 1000 100000 0 0 0 0 0 0\n" }
        File(fakeProc, "stat").writeText(
            "cpu  ${cpus * 1000} 0 ${cpus * 1000} ${cpus * 100000} 0 0 0 0 0 0\n$cpuLines" +
                "intr 0\nctxt 0\nbtime 0\nprocesses 1\nprocs_running 1\nprocs_blocked 0\nsoftirq 0 0 0 0 0 0 0 0 0 0 0\n",
        )
        File(fakeProc, "loadavg").writeText("0.12 0.07 0.02 2/165 765\n")
        File(fakeProc, "uptime").writeText("124.08 932.80\n")
        File(fakeProc, "vmstat").writeText("nr_free_pages 1000000\n")
    }

    /** Android hides some /proc files from apps; programs that read them get our stand-ins instead. */
    private fun procBinds(): List<String> =
        listOf("stat", "loadavg", "uptime", "vmstat").flatMap { name ->
            val readable = runCatching { File("/proc/$name").readText() }.isSuccess
            if (readable) emptyList() else listOf("-b", "${File(fakeProc, name).path}:/proc/$name")
        }

    fun command(script: String): List<String> = buildList {
        add(File(bin, "proot").path)
        addAll(listOf("--kill-on-exit", "--link2symlink", "--sysvipc", "-L", "-0"))
        addAll(listOf("-r", rootfs.path))
        for (dir in listOf("/dev", "/proc", "/sys")) addAll(listOf("-b", dir))
        addAll(listOf("-b", "/proc/self/fd:/dev/fd"))
        addAll(listOf("-b", "/proc/self/fd/0:/dev/stdin", "-b", "/proc/self/fd/1:/dev/stdout", "-b", "/proc/self/fd/2:/dev/stderr"))
        addAll(listOf("-b", "${File(rootfs, "tmp").path}:/dev/shm"))
        addAll(procBinds())
        addAll(listOf("-w", "/root"))
        addAll(
            listOf(
                "/usr/bin/env", "-i",
                "HOME=/root",
                "USER=root",
                "SHELL=/bin/bash",
                "TERM=xterm-256color",
                "LANG=C.UTF-8",
                "TMPDIR=/tmp",
                "DEBIAN_FRONTEND=noninteractive",
                "PATH=$GUEST_PATH",
                // Debian's /etc/profile resets PATH for login shells, dropping ~/.local/bin.
                "/bin/bash", "-lc", "export PATH=$GUEST_PATH; $script",
            ),
        )
    }

    /** Environment for proot itself (a bionic program). The guest gets a clean one from `env -i`. */
    fun hostEnvironment(): Map<String, String> = mapOf(
        "PATH" to "${bin.path}:/system/bin",
        "LD_LIBRARY_PATH" to bin.path,
        "PROOT_TMP_DIR" to tmp.path,
        "PROOT_LOADER" to File(bin, "loader").path,
        "PROOT_LOADER_32" to File(bin, "loader32").path,
        "HOME" to files.path,
        "TMPDIR" to tmp.path,
    )
}
