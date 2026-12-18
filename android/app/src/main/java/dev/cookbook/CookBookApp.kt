package dev.cookbook

import android.app.Activity
import android.app.Application
import android.os.Bundle
import coil.ImageLoader
import coil.ImageLoaderFactory
import coil.disk.DiskCache
import dev.cookbook.data.Api
import dev.cookbook.data.Repository
import dev.cookbook.data.Settings
import dev.cookbook.data.Tailnet
import dev.cookbook.logic.Timers
import kotlinx.coroutines.launch

/** Process-wide singletons; small enough that a DI framework would be ceremony. */
class CookBookApp : Application(), ImageLoaderFactory {
	lateinit var settings: Settings
	lateinit var api: Api
	lateinit var repo: Repository
	lateinit var timers: Timers

	/** Emits the server address after a pairing link filled in the settings. */
	val paired = kotlinx.coroutines.flow.MutableSharedFlow<String>(replay = 1, extraBufferCapacity = 1)

	/** A link to import: "" opens the dialog empty, null closes it. */
	val pendingImport = kotlinx.coroutines.flow.MutableStateFlow<String?>(null)

	override fun onCreate() {
		super.onCreate()
		settings = Settings(this)
		api = Api(settings)
		Tailnet.init(this, settings)
		Tailnet.onStopped = { api.http.connectionPool.evictAll() } // pooled connections point at the old proxy
		registerActivityLifecycleCallbacks(ForegroundTracker)
		repo = Repository(this, api, settings)
		timers = Timers(this)
		syncWhenOnline()
	}

	/**
	 * Grocery changes made offline (in the shop, Tailscale down) are sent as soon
	 * as any network is back, without waiting for someone to open the list.
	 */
	private fun syncWhenOnline() {
		val scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.IO)
		val cm = getSystemService(android.net.ConnectivityManager::class.java)
		cm.registerDefaultNetworkCallback(object : android.net.ConnectivityManager.NetworkCallback() {
			override fun onAvailable(network: android.net.Network) {
				scope.launch {
					kotlinx.coroutines.delay(2000) // let Tailscale re-establish its tunnel (the built-in node starts on demand)
					if (repo.pendingOps.value > 0) repo.grocery()
				}
			}
		})
	}

	/**
	 * Coil shares the API's OkHttp client (so photos carry the token) and keeps
	 * a generous disk cache: photos seen once stay available offline.
	 */
	override fun newImageLoader(): ImageLoader = ImageLoader.Builder(this)
		.okHttpClient(api.http)
		.diskCache { DiskCache.Builder().directory(cacheDir.resolve("images")).maxSizeBytes(200L * 1024 * 1024).build() }
		.respectCacheHeaders(false)
		.crossfade(true)
		.build()
}

/**
 * Tells [Tailnet] whether one of our activities is visible. On coming to the front the node is
 * started, but only after the first frame: loading the 16 MB Go library while it is drawn
 * stretched TVhome's cold start ~5x. Leaving lets the node stop once it is idle.
 */
private object ForegroundTracker : Application.ActivityLifecycleCallbacks {
	private var started = 0

	override fun onActivityStarted(activity: Activity) {
		if (started++ == 0) {
			activity.window.decorView.viewTreeObserver.registerFrameCommitCallback {
				if (started > 0) Tailnet.onForeground()
			}
		}
	}

	override fun onActivityStopped(activity: Activity) {
		if (--started == 0) Tailnet.onBackground()
	}

	override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
	override fun onActivityResumed(activity: Activity) {}
	override fun onActivityPaused(activity: Activity) {}
	override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
	override fun onActivityDestroyed(activity: Activity) {}
}
