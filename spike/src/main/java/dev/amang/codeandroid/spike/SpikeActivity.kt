package dev.amang.codeandroid.spike

import android.app.Activity
import android.content.Intent
import android.graphics.Typeface
import android.os.Bundle
import android.view.View
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import kotlin.concurrent.thread

/**
 * One screen: preset checks, a free-form command line, stdin for prompts, and the output.
 *
 * Also driven from adb:
 *   am start -n dev.amang.codeandroid.spike/.SpikeActivity --es preset info
 *   am start -n dev.amang.codeandroid.spike/.SpikeActivity --es cmd 'ls /'
 *   am start -n dev.amang.codeandroid.spike/.SpikeActivity --es send '<line for stdin>'
 *   am start -n dev.amang.codeandroid.spike/.SpikeActivity --ez setup true
 */
class SpikeActivity : Activity() {
    private lateinit var runtime: Runtime
    private lateinit var output: TextView
    private lateinit var scroll: ScrollView
    private val listener: (String) -> Unit = { line -> runOnUiThread { append(line) } }

    private val presets = linkedMapOf(
        "info" to "uname -a; cat /etc/debian_version; nproc; free -m; df -h / | tail -1; id; " +
            "grep -m1 stack /proc/self/maps; head -1 /proc/stat",
        "apt" to "apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git ripgrep nodejs procps",
        "node" to "node -e 'const os = require(\"os\"); console.log(process.version, os.cpus().length + \" cpus\", " +
            "Math.round(os.totalmem() / 1e9) + \" GB\", os.loadavg())'",
        "claude-install" to "curl -fsSL https://claude.ai/install.sh | bash",
        "claude-version" to "claude --version",
        "claude-login" to "claude auth login",
        "claude-p" to "cd /root && claude -p 'Use the Bash tool to run `uname -m && git --version`, then reply with the output.' " +
            "--allowedTools Bash",
        "agy-install" to "curl -fsSL https://antigravity.google/cli/install.sh | bash",
        "agy-version" to "agy --version",
    )

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        runtime = Runtime(this)
        Shell.init(filesDir)
        SpikeService.start(this)
        setContentView(buildUi())
        Shell.listen(listener)
        thread {
            runCatching { runtime.installBinaries() }.onFailure { Shell.emit("! installing binaries: $it") }
            if (!runtime.rootfsReady) Shell.emit("Rootfs not installed yet: tap Setup.")
            runOnUiThread { handle(intent) }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    override fun onDestroy() {
        Shell.unlisten(listener)
        super.onDestroy()
    }

    private fun handle(intent: Intent?) {
        intent ?: return
        if (intent.getBooleanExtra("setup", false)) setup()
        intent.getStringExtra("preset")?.let { name -> presets[name]?.let { Shell.run(runtime, it) } ?: Shell.emit("! no preset $name") }
        intent.getStringExtra("cmd")?.let { Shell.run(runtime, it) }
        intent.getStringExtra("send")?.let { Shell.send(it) }
        if (intent.getBooleanExtra("stop", false)) Shell.stop()
        intent.replaceExtras(Bundle())
    }

    private fun setup() {
        thread {
            try {
                Shell.emit("Installing Debian rootfs into ${runtime.rootfs}")
                RootfsInstaller(Shell::emit).install(runtime.rootfs)
                runtime.prepareRootfs()
                Shell.emit("Rootfs ready.")
            } catch (e: Exception) {
                Shell.emit("! setup failed: $e")
            }
        }
    }

    private fun append(line: String) {
        output.append(line)
        output.append("\n")
        if (output.lineCount > 3000) output.text = output.text.takeLast(100_000)
        scroll.post { scroll.fullScroll(View.FOCUS_DOWN) }
    }

    private fun buildUi(): View {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(16, 16, 16, 16)
            fitsSystemWindows = true
        }
        val buttons = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        fun button(label: String, onClick: () -> Unit) =
            buttons.addView(Button(this).apply { text = label; isAllCaps = false; setOnClickListener { onClick() } })
        button("Setup") { setup() }
        presets.forEach { (name, script) -> button(name) { Shell.run(runtime, script) } }
        button("Stop") { Shell.stop() }
        button("Clear") { output.text = "" }
        root.addView(HorizontalScrollView(this).apply { addView(buttons) })

        val command = EditText(this).apply {
            hint = "command (runs in Debian via bash -lc)"
            setSingleLine()
            typeface = Typeface.MONOSPACE
            imeOptions = EditorInfo.IME_ACTION_GO
            setOnEditorActionListener { v, _, _ ->
                Shell.run(runtime, v.text.toString())
                true
            }
        }
        root.addView(command)

        val stdin = EditText(this).apply {
            hint = "send a line to the running command's stdin"
            setSingleLine()
            typeface = Typeface.MONOSPACE
            imeOptions = EditorInfo.IME_ACTION_SEND
            setOnEditorActionListener { v, _, _ ->
                Shell.send(v.text.toString())
                v.text = ""
                true
            }
        }
        root.addView(stdin)

        output = TextView(this).apply {
            typeface = Typeface.MONOSPACE
            textSize = 11f
            setTextIsSelectable(true)
        }
        scroll = ScrollView(this).apply { addView(output) }
        root.addView(scroll, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
        return root
    }
}
