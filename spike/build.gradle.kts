// Throwaway spike: checks that proot + a Debian rootfs + Claude Code / Antigravity CLI run inside
// an ordinary app on the phone, with no Termux. Not part of the shipped app.
plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "dev.amang.codeandroid.spike"
    compileSdk = 36

    defaultConfig {
        applicationId = "dev.amang.codeandroid.spike"
        minSdk = 26
        // 28 is the last target that may exec() files from the app's own data directory.
        @Suppress("ExpiredTargetSdkVersion")
        targetSdk = 28
        versionCode = 1
        versionName = "spike"
        ndk { abiFilters += "arm64-v8a" }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    lint {
        checkReleaseBuilds = false
    }
}
