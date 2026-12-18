package dev.cookbook.data

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import dev.cookbook.go.tsnode.Tsnode
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.InetSocketAddress
import java.net.Proxy
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/**
 * The app's own Tailscale node, so the phone reaches the server without the Tailscale app or a
 * VPN slot. Ported from TVhome (tsnode/ + Tailnet.kt, see its docs/tailscale-embedding.md).
 *
 * Just in time: the node runs only while it is needed. It is started when the app comes to the
 * front (after the first frame: loading the 16 MB Go library during it stretches a cold start
 * several-fold), or by the first request that needs it (a grocery sync in the background, say).
 * It stops once the app is in the background, no request is in flight and none has been made
 * for [IDLE_STOP_MS]. Its identity stays in filesDir, so the next start reconnects in ~2 s
 * without logging in again.
 *
 * Tsnode calls never run on the main thread: start and stop go through [node] in order.
 */
object Tailnet {
	data class Status(
		val state: String,
		val ips: List<String>,
		val authUrl: String,
		val dnsName: String,
		val tailnet: String,
		val health: List<String>,
		val error: String,
	) {
		val running get() = state == "Running"

		companion object {
			val STOPPED = Status("Stopped", emptyList(), "", "", "", emptyList(), "")
		}
	}

	private const val TAG = "Tailnet"
	private const val IDLE_STOP_MS = 60_000L

	private val node = Executors.newSingleThreadExecutor { Thread(it, "tailnet-node") }
	private val main = Handler(Looper.getMainLooper())
	private val lock = Object()
	private lateinit var stateDir: File
	private lateinit var settings: Settings

	/** The current node's proxy and the Proxy-Authorization it wants; null while no node runs. */
	@Volatile var proxy: Proxy? = null
		private set
	@Volatile var proxyAuth: String? = null
		private set

	/** Why the last start failed (e.g. no library for this CPU), shown in Settings. */
	@Volatile var startError: String = ""
		private set

	@Volatile private var loaded = false
	@Volatile private var foreground = false
	@Volatile private var lastUse = 0L
	private val inFlight = AtomicInteger()

	/** Called when the node stops, so pooled connections to the old proxy port are dropped. */
	var onStopped: () -> Unit = {}

	fun init(context: Context, settings: Settings) {
		stateDir = File(context.applicationContext.filesDir, "tailscale") // the node's identity: keep it
		this.settings = settings
	}

	val enabled: Boolean get() = settings.builtInTailscale.value

	/** This phone's name in the admin console, e.g. "cookbook-pixel-8". */
	val hostname: String
		get() = "cookbook-" + Build.MODEL.lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-').take(40)

	/** Starts the node unless it's running. Loads the Go library, so never during the first frame. */
	fun start() = node.execute {
		if (proxy != null || !enabled) return@execute
		val t0 = SystemClock.elapsedRealtime()
		try {
			Tsnode.setVerbose(false)
			loaded = true
			val addr = Tsnode.start(stateDir.path, hostname, settings.tsAuthKey)
			val colon = addr.lastIndexOf(':')
			synchronized(lock) {
				proxyAuth = Tsnode.proxyAuthorization()
				proxy = Proxy(Proxy.Type.HTTP, InetSocketAddress(addr.substring(0, colon), addr.substring(colon + 1).toInt()))
				lock.notifyAll()
			}
			startError = ""
			Log.i(TAG, "node started in ${SystemClock.elapsedRealtime() - t0} ms, proxy on $addr")
		} catch (e: Throwable) { // UnsatisfiedLinkError on a CPU the library wasn't built for
			startError = e.message ?: e.javaClass.simpleName
			Log.e(TAG, "node failed to start", e)
		}
		scheduleIdleCheck()
	}

	fun stop() = node.execute {
		if (proxy == null) return@execute
		synchronized(lock) {
			proxy = null
			proxyAuth = null
		}
		onStopped()
		val t0 = SystemClock.elapsedRealtime()
		Tsnode.stop()
		Log.i(TAG, "node stopped in ${SystemClock.elapsedRealtime() - t0} ms")
	}

	/** Starts the node if needed and waits up to [timeoutMs] for its proxy; blocking. */
	fun awaitProxy(timeoutMs: Long): String? {
		start()
		val deadline = SystemClock.elapsedRealtime() + timeoutMs
		synchronized(lock) {
			while (proxyAuth == null) {
				val left = deadline - SystemClock.elapsedRealtime()
				if (left <= 0) break
				lock.wait(left)
			}
			return proxyAuth
		}
	}

	/** Brackets every request that goes through the node, so it isn't stopped under one. */
	fun <T> using(block: () -> T): T {
		inFlight.incrementAndGet()
		try {
			return block()
		} finally {
			lastUse = SystemClock.elapsedRealtime()
			inFlight.decrementAndGet()
			scheduleIdleCheck()
		}
	}

	/** The app came to the front: bring the node up ahead of the first request. */
	fun onForeground() {
		foreground = true
		main.removeCallbacks(idleCheck)
		if (enabled) start()
	}

	fun onBackground() {
		foreground = false
		lastUse = SystemClock.elapsedRealtime()
		scheduleIdleCheck()
	}

	/** The setting was switched; on → start now if visible, off → stop. */
	fun onEnabledChanged() {
		if (enabled) { if (foreground) start() } else stop()
	}

	private val idleCheck = Runnable {
		val idle = SystemClock.elapsedRealtime() - lastUse
		when {
			proxy == null || foreground -> {}
			inFlight.get() > 0 || idle < IDLE_STOP_MS -> scheduleIdleCheck()
			else -> stop()
		}
	}

	private fun scheduleIdleCheck() {
		main.removeCallbacks(idleCheck)
		if (!foreground) main.postDelayed(idleCheck, IDLE_STOP_MS)
	}

	/** Blocking. Forgets the auth key once the node has used it to register. */
	fun status(): Status {
		if (!loaded || !enabled) return Status.STOPPED.copy(error = startError)
		val st = parseStatus(JSONObject(Tsnode.status()))
		if (st.running && settings.tsAuthKey.isNotEmpty()) {
			settings.tsAuthKey = ""
			Log.i(TAG, "node is registered; auth key forgotten")
		}
		return st
	}

	/** Blocking: logs this phone out of the tailnet; the next start needs a login again. */
	fun logout() {
		if (proxy != null) runCatching { Tsnode.logout() }
		stop()
		if (foreground) start() // back up as logged out, so Settings can offer the login again
	}

	private fun parseStatus(o: JSONObject) = Status(
		state = o.optString("state"),
		ips = o.optJSONArray("ips").strings(),
		authUrl = o.optString("authURL"),
		dnsName = o.optString("dnsName").trimEnd('.'),
		tailnet = o.optString("tailnet"),
		health = o.optJSONArray("health").strings(),
		error = o.optString("error"),
	)

	private fun JSONArray?.strings(): List<String> =
		if (this == null) emptyList() else List(length()) { getString(it) }
}
