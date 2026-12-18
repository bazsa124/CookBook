package tsnode

// Fallback for netmon when the app sandbox denies net.Interfaces (netlink is
// blocked for apps on Android 11+ under enforcing SELinux). It only kicks in
// after net.Interfaces fails.
import _ "tailscale.com/feature/androidbin"
