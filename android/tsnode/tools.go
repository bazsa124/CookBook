//go:build tools

// Keeps gomobile's bind package in go.mod: gomobile bind needs it there.
package tsnode

import _ "golang.org/x/mobile/bind"
