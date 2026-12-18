plugins {
	alias(libs.plugins.android.application)
	alias(libs.plugins.kotlin.android)
	alias(libs.plugins.kotlin.compose)
	alias(libs.plugins.kotlin.serialization)
}

android {
	namespace = "dev.cookbook"
	compileSdk = 35

	defaultConfig {
		applicationId = "dev.cookbook"
		minSdk = 29
		targetSdk = 35
		versionCode = 1
		versionName = "0.1.0"
	}

	buildTypes {
		release {
			isMinifyEnabled = true
			isShrinkResources = true
			proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
		}
	}

	compileOptions {
		sourceCompatibility = JavaVersion.VERSION_11
		targetCompatibility = JavaVersion.VERSION_11
	}
	kotlinOptions { jvmTarget = "11" }

	buildFeatures { compose = true }

	packaging {
		// libgojni.so is already stripped; skips the NDK strip step (no NDK needed to build the app).
		jniLibs.keepDebugSymbols += "**/libgojni.so"
	}
}

dependencies {
	implementation(libs.androidx.core.ktx)
	implementation(libs.androidx.lifecycle.runtime.ktx)
	implementation(libs.androidx.lifecycle.runtime.compose)
	implementation(libs.androidx.lifecycle.viewmodel.compose)
	implementation(libs.androidx.activity.compose)
	implementation(libs.androidx.navigation.compose)

	implementation(platform(libs.androidx.compose.bom))
	implementation(libs.androidx.ui)
	implementation(libs.androidx.ui.graphics)
	implementation(libs.androidx.ui.tooling.preview)
	implementation(libs.androidx.foundation)
	implementation(libs.androidx.material3)
	implementation(libs.androidx.material.icons)

	// Token at rest, encrypted by the Android Keystore.
	implementation(libs.androidx.security.crypto)

	implementation(libs.okhttp)
	implementation(libs.kotlinx.serialization.json)
	implementation(libs.coil.compose)

	// Step videos stream through the same OkHttp client, so they work over the built-in node too
	// (the platform VideoView can't use a proxy).
	implementation(libs.media3.exoplayer)
	implementation(libs.media3.ui)
	implementation(libs.media3.okhttp)

	// The embedded Tailscale node (gomobile, arm64-v8a): built by ../tsnode/build.sh, checked in.
	implementation(files("libs/tsnode.aar"))

	testImplementation(libs.junit)
}
