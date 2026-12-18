#!/bin/sh
# Builds ../app/libs/tsnode.aar: the embedded Tailscale node, arm64-v8a only (every current phone).
#
# Needs Go (GOTOOLCHAIN=auto fetches the version go.mod asks for), gomobile
# (go install golang.org/x/mobile/cmd/gomobile@latest golang.org/x/mobile/cmd/gobind@latest),
# a JDK, and the Android SDK with NDK $NDK_VERSION.
# Runs in Git Bash on Windows as well as on Linux/macOS.
set -eu
cd "$(dirname "$0")"

NDK_VERSION=27.3.13750724

if [ -z "${ANDROID_HOME:-}" ]; then
	if [ -n "${LOCALAPPDATA:-}" ]; then
		ANDROID_HOME="$LOCALAPPDATA/Android/Sdk"
	else
		ANDROID_HOME="$HOME/Android/Sdk"
	fi
fi
export ANDROID_HOME
export ANDROID_NDK_HOME="${ANDROID_NDK_HOME:-$ANDROID_HOME/ndk/$NDK_VERSION}"
if [ ! -d "$ANDROID_NDK_HOME" ]; then
	echo "NDK not found at $ANDROID_NDK_HOME (install it: android sdk install ndk/$NDK_VERSION)" >&2
	exit 1
fi

# Keep only what tsnet needs plus MagicDNS, direct (NAT-traversed) UDP paths,
# health messages, the on-disk netmap cache, baked-in CA roots and the Android
# netmon fallback. Everything else (SSH, Taildrop, log upload, …) is left out.
TAGS=$(go run tailscale.com/cmd/featuretags --min --tsnet \
	--add=dns,nattraversal,udptransport,health,cachenetmap,bakedroots,androidbin)

# gomobile builds carry no Go build info, so Tailscale would report its version
# to the control server as "x.y.z-ERR-BuildInfo". Stamp the real one.
TS_VERSION=$(go list -m -f '{{.Version}}' tailscale.com | sed 's/^v//')
STAMP="-X tailscale.com/version.longStamp=$TS_VERSION-cookbook -X tailscale.com/version.shortStamp=$TS_VERSION"

mkdir -p ../app/libs
gomobile bind \
	-target=android/arm64 \
	-androidapi 29 \
	-javapkg dev.cookbook.go \
	-tags "$TAGS" \
	-trimpath \
	-ldflags "-s -w $STAMP" \
	-o ../app/libs/tsnode.aar \
	.
rm -f ../app/libs/tsnode-sources.jar
ls -l ../app/libs/tsnode.aar
