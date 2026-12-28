plugins {
    id("com.android.application") version "8.10.1"
    id("org.jetbrains.kotlin.android") version "2.3.21"
    id("org.jetbrains.kotlin.plugin.compose") version "2.3.21"
}

// Read at build time so the footer follows the checkout, including local Android edits.
fun git(vararg args: String): String = runCatching {
    providers.exec {
        workingDir(rootDir)
        commandLine("git", *args)
    }.standardOutput.asText.get().trim()
}.getOrDefault("")

val commit = git("rev-parse", "--short=8", "HEAD").ifBlank { "—" }
val modified = git("status", "--porcelain", "--", ".").isNotEmpty()

android {
    namespace = "com.studiowire.app"
    compileSdk = 35
    defaultConfig {
        applicationId = "com.studiowire.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 29
        versionName = "1.7.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        manifestPlaceholders["usesCleartext"] = providers.gradleProperty("testCleartext").getOrElse("false")
        buildConfigField("String", "GIT_COMMIT", "\"" + commit + (if (modified) "-dirty" else "") + "\"")
        buildConfigField("String", "HUB", "\"" + providers.gradleProperty("studioHub").getOrElse("https://console.sophist.dev") + "\"")
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures { compose = true; buildConfig = true }
}
kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }
dependencies {
    implementation("androidx.exifinterface:exifinterface:1.4.1")
    implementation("androidx.media3:media3-transformer:1.5.1")
    implementation("androidx.media3:media3-effect:1.5.1")
    implementation("androidx.media3:media3-common:1.5.1")
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.compose.material3:material3:1.4.0")
    implementation("androidx.compose.foundation:foundation:1.11.2")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.9.1")
    for (module in listOf("core", "ext-tables", "ext-strikethrough", "ext-latex", "inline-parser")) {
        implementation("io.noties.markwon:$module:4.6.2")
    }
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.compose.ui:ui-test-junit4:1.10.0")
    debugImplementation("androidx.compose.ui:ui-test-manifest:1.10.0")
}
