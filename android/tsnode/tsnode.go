// Package tsnode embeds a Tailscale node (tsnet) in the CookBook Android app.
//
// Ported from TVhome (bazsa124/TVhome, tsnode/), which documents the design in
// docs/tailscale-embedding.md. Keep the two in step when updating Tailscale.
//
// gomobile binds it as the Java class dev.cookbook.go.tsnode.Tsnode. The app
// never sees the tailnet directly: Start opens an HTTP proxy on 127.0.0.1,
// and the app's single OkHttpClient sends everything through it.
package tsnode

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/netip"
	"os"
	"runtime"
	"runtime/debug"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"
	"tailscale.com/version"
)

// memLimit is the Go runtime's soft heap limit (what GOMEMLIMIT would set).
// Plenty for a few JSON calls and photo downloads on a phone.
const memLimit = 96 << 20

func init() {
	debug.SetMemoryLimit(memLimit)
}

type node struct {
	srv   *tsnet.Server
	ln    net.Listener
	proxy *http.Server
	auth  string // Proxy-Authorization value the proxy expects
}

var (
	mu      sync.Mutex
	cur     *node
	verbose atomic.Bool
)

// Version reports the embedded Tailscale and Go versions.
func Version() string {
	return fmt.Sprintf("tailscale %s, %s %s/%s", version.Long(), runtime.Version(), runtime.GOOS, runtime.GOARCH)
}

// SetVerbose turns Tailscale's own (chatty) log lines in logcat on or off.
// Lines meant for the user, such as login URLs, are always logged.
func SetVerbose(on bool) { verbose.Store(on) }

func tsLogf(format string, args ...any) {
	if verbose.Load() {
		log.Printf(format, args...)
	}
}

// Start brings the node up in the background and opens the loopback proxy.
// It returns the proxy's "127.0.0.1:port" without waiting for the node to
// connect; requests through the proxy wait for it instead.
//
// stateDir keeps the node's identity between runs, so authKey is only used
// while the node is logged out. With an empty authKey the node asks for an
// interactive login, and Status reports the URL to open.
//
// Calling Start again while running returns the same address.
func Start(stateDir, hostname, authKey string) (string, error) {
	mu.Lock()
	defer mu.Unlock()
	if cur != nil {
		return cur.ln.Addr().String(), nil
	}
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		return "", err
	}
	srv := &tsnet.Server{
		Dir:      stateDir,
		Hostname: hostname,
		AuthKey:  authKey,
		Logf:     tsLogf,
		UserLogf: log.Printf,
	}
	if err := srv.Start(); err != nil {
		srv.Close()
		return "", err
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		srv.Close()
		return "", err
	}
	secret := make([]byte, 16)
	rand.Read(secret)
	auth := "Basic " + base64.StdEncoding.EncodeToString([]byte("cookbook:"+hex.EncodeToString(secret)))
	n := &node{
		srv:  srv,
		ln:   ln,
		auth: auth,
		proxy: &http.Server{
			Handler:           newProxy(srv, auth),
			ReadHeaderTimeout: 10 * time.Second,
			ErrorLog:          log.New(logfWriter{}, "proxy: ", 0),
		},
	}
	go n.proxy.Serve(ln)
	cur = n
	return ln.Addr().String(), nil
}

// ProxyAuthorization returns the Proxy-Authorization header value the proxy
// requires. It changes with every Start, so other apps on the device can't
// borrow the proxy to reach the tailnet.
func ProxyAuthorization() string {
	mu.Lock()
	defer mu.Unlock()
	if cur == nil {
		return ""
	}
	return cur.auth
}

// Stop closes the proxy and shuts the node down. Its state stays in stateDir.
func Stop() {
	mu.Lock()
	n := cur
	cur = nil
	mu.Unlock()
	if n == nil {
		return
	}
	n.proxy.Close()
	n.srv.Close()
}

// Logout logs the node out of the tailnet and forgets its key, so the next
// Start needs a new auth key or interactive login.
func Logout() error {
	mu.Lock()
	n := cur
	mu.Unlock()
	if n == nil {
		return errors.New("not started")
	}
	lc, err := n.srv.LocalClient()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return lc.Logout(ctx)
}

type status struct {
	State   string   `json:"state"`
	IPs     []string `json:"ips"`
	AuthURL string   `json:"authURL,omitempty"`
	DNSName string   `json:"dnsName,omitempty"`
	Tailnet string   `json:"tailnet,omitempty"`
	Health  []string `json:"health,omitempty"`
	Error   string   `json:"error,omitempty"`
}

// Status describes the node as JSON:
//
//	{"state":"Running","ips":["100.x.y.z"],"authURL":"","dnsName":"…","tailnet":"…","health":[…]}
//
// state is "Stopped" before Start, otherwise Tailscale's backend state
// (NoState, NeedsLogin, NeedsMachineAuth, Starting, Running, Stopped).
func Status() string {
	mu.Lock()
	n := cur
	mu.Unlock()
	st := status{State: "Stopped", IPs: []string{}}
	if n != nil {
		fillStatus(n.srv, &st)
	}
	b, _ := json.Marshal(st)
	return string(b)
}

func fillStatus(srv *tsnet.Server, st *status) {
	lc, err := srv.LocalClient()
	if err != nil {
		st.Error = err.Error()
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	s, err := lc.StatusWithoutPeers(ctx)
	if err != nil {
		st.Error = err.Error()
		return
	}
	st.State = s.BackendState
	st.AuthURL = s.AuthURL
	st.Health = s.Health
	for _, ip := range s.TailscaleIPs {
		st.IPs = append(st.IPs, ip.String())
	}
	if s.Self != nil {
		st.DNSName = s.Self.DNSName
	}
	if s.CurrentTailnet != nil {
		st.Tailnet = s.CurrentTailnet.Name
	}
}

type pingResult struct {
	IP        string  `json:"ip"`
	LatencyMs float64 `json:"latencyMs"`
	Endpoint  string  `json:"endpoint,omitempty"` // set when the path is direct
	DERP      string  `json:"derp,omitempty"`     // set when relayed through a DERP server
	PeerRelay string  `json:"peerRelay,omitempty"`
}

// Ping sends a disco ping to a peer, given as a Tailscale IP or a machine name
// such as "nash", and reports the path as JSON:
//
//	{"ip":"100.x.y.z","latencyMs":2.1,"endpoint":"192.168.50.103:41641"}
//
// endpoint means a direct path; derp names the relay region otherwise.
func Ping(target string) (string, error) {
	mu.Lock()
	n := cur
	mu.Unlock()
	if n == nil {
		return "", errors.New("not started")
	}
	lc, err := n.srv.LocalClient()
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	ip, err := netip.ParseAddr(target)
	if err != nil {
		if ip, err = lookupPeer(ctx, lc, target); err != nil {
			return "", err
		}
	}
	res, err := lc.Ping(ctx, ip, tailcfg.PingDisco)
	if err != nil {
		return "", err
	}
	if res.Err != "" {
		return "", errors.New(res.Err)
	}
	b, _ := json.Marshal(pingResult{
		IP:        ip.String(),
		LatencyMs: res.LatencySeconds * 1000,
		Endpoint:  res.Endpoint,
		DERP:      res.DERPRegionCode,
		PeerRelay: res.PeerRelay,
	})
	return string(b), nil
}

// lookupPeer finds a peer's first Tailscale IP by host name or MagicDNS name.
func lookupPeer(ctx context.Context, lc *local.Client, name string) (netip.Addr, error) {
	st, err := lc.Status(ctx)
	if err != nil {
		return netip.Addr{}, err
	}
	for _, p := range st.Peer {
		short, _, _ := strings.Cut(p.DNSName, ".")
		if (strings.EqualFold(p.HostName, name) || strings.EqualFold(short, name) ||
			strings.EqualFold(strings.TrimSuffix(p.DNSName, "."), name)) && len(p.TailscaleIPs) > 0 {
			return p.TailscaleIPs[0], nil
		}
	}
	return netip.Addr{}, fmt.Errorf("no peer named %q", name)
}

// logfWriter sends the proxy's http.Server errors to the verbose log.
type logfWriter struct{}

func (logfWriter) Write(p []byte) (int, error) {
	tsLogf("%s", p)
	return len(p), nil
}
