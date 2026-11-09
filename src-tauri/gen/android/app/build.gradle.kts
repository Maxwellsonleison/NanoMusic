import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

android {
    ndkVersion = "30.0.16248370"
    compileSdk = 36
    namespace = "com.nanomusic.player"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "com.nanomusic.player"
        minSdk = 24
        targetSdk = 36
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            isMinifyEnabled = true
            proguardFiles(
                *fileTree(".") { include("**/*.pro") }
                    .plus(getDefaultProguardFile("proguard-android-optimize.txt"))
                    .toList().toTypedArray()
            )
        }
    }
    kotlinOptions {
        jvmTarget = "1.8"
    }
    buildFeatures {
        buildConfig = true
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.media3:media3-exoplayer:1.11.1")
    implementation("androidx.media3:media3-session:1.11.1")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = "tauri.build.gradle.kts")

// Backport only the Android stream hook for the locked Wry 0.55.1; do not
// modify Cargo caches or upgrade desktop dependencies. Wry regenerates this
// source during Rust builds, so apply the guarded hook after Rust and before
// Kotlin compilation. Remove this task hook when adopting upstream #1865.
tasks.matching { it.name.matches(Regex("compile(Universal|Arm64|Arm|X86|X86_64)(Debug|Release)Kotlin")) }.configureEach {
    val variant = name.removePrefix("compile").removeSuffix("Kotlin")
    dependsOn("rustBuild$variant")
    doFirst {
        val source = file("src/main/java/com/nanomusic/player/generated/RustWebViewClient.kt")
        val code = source.readText()
        val hook = "AndroidPartialContent.wrap(request, response)"
        if (!code.contains(hook) && !code.contains("wrapPartialContentBody(request, response)")) {
            val anchor = "            interceptedState[request.url.toString()] = response != null"
            check(code.contains(anchor)) { "Wry request hook changed; review the Android range backport before compiling" }
            source.writeText(code.replace(anchor, "            if (response != null) $hook\n$anchor"))
        }
        val current = source.readText()
        val recovery = "AndroidRendererRecovery.onGone(view, detail)"
        if (!current.contains(recovery)) {
            check(!current.contains("onRenderProcessGone")) { "Wry now handles renderer exit; review the local recovery hook" }
            val declaration = "class RustWebViewClient(webView: RustWebView, context: Context): WebViewClient() {"
            check(current.contains(declaration)) { "Wry WebViewClient changed; review renderer recovery before compiling" }
            source.writeText(current.replace(declaration, declaration + "\n" +
                "    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean =\n" +
                "        $recovery\n"))
        }
    }
}
