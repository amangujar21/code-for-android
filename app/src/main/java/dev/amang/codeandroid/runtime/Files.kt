package dev.amang.codeandroid.runtime

import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import java.io.File

/**
 * Deletes this file or directory tree without following symlinks. A link is removed, never what it points
 * to, so a link inside the rootfs to phone storage (or anywhere else) cannot take real files with it.
 * Kotlin's [File.deleteRecursively] follows links to directories, which is why this exists.
 * Returns false if anything could not be deleted.
 */
fun File.deleteTree(): Boolean {
    val mode = try {
        Os.lstat(path).st_mode
    } catch (_: ErrnoException) {
        return true // already gone
    }
    var ok = true
    if (OsConstants.S_ISDIR(mode)) {
        // Children of a read-only directory cannot be removed until it is writable again.
        runCatching { Os.chmod(path, "700".toInt(8)) }
        list()?.forEach { name -> ok = File(this, name).deleteTree() && ok }
    }
    return runCatching { Os.remove(path) }.isSuccess && ok
}

/** True when this path is a symlink (dangling or not). */
fun File.isSymlink(): Boolean = runCatching { OsConstants.S_ISLNK(Os.lstat(path).st_mode) }.getOrDefault(false)
