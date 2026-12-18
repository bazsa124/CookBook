package tsnode

import (
	"context"
	"crypto/subtle"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"sync"
	"time"

	"tailscale.com/tsnet"
)

// dialTimeout bounds how long a request waits for the node to come up and
// the connection to open.
const dialTimeout = 30 * time.Second

// proxy is a minimal forward HTTP proxy that dials over the tailnet.
// OkHttp sends http:// requests to a proxy in absolute form and tunnels
// https:// with CONNECT; both are handled. MagicDNS names (e.g. "nash")
// resolve because tsnet's dialer does the lookup.
type proxy struct {
	srv  *tsnet.Server
	auth string
	rp   *httputil.ReverseProxy
}

func newProxy(srv *tsnet.Server, auth string) *proxy {
	p := &proxy{srv: srv, auth: auth}
	p.rp = &httputil.ReverseProxy{
		// The incoming URL is already absolute; send it on as is. The
		// ReverseProxy strips hop-by-hop headers, Proxy-Authorization included.
		Rewrite: func(*httputil.ProxyRequest) {},
		Transport: &http.Transport{
			DialContext:         p.dial,
			DisableCompression:  true, // pass the client's Accept-Encoding through untouched
			MaxIdleConnsPerHost: 4,
			IdleConnTimeout:     90 * time.Second,
		},
		BufferPool: bufPool{},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			tsLogf("proxy: %s %s: %v", r.Method, r.URL, err)
			http.Error(w, "tsnode: "+err.Error(), http.StatusBadGateway)
		},
	}
	return p
}

func (p *proxy) dial(ctx context.Context, network, addr string) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(ctx, dialTimeout)
	defer cancel()
	if err := p.awaitBackend(ctx); err != nil {
		return nil, err
	}
	return p.srv.Dial(ctx, network, addr)
}

// awaitBackend waits out the NoState the backend sits in for a moment after
// Start. tsnet's Dial waits through Starting and NeedsLogin but fails at once
// on NoState ("backend in state NoState"), which broke the first request after
// every start. The backend never returns to NoState once it has left it.
func (p *proxy) awaitBackend(ctx context.Context) error {
	lc, err := p.srv.LocalClient()
	if err != nil {
		return err
	}
	for {
		st, err := lc.StatusWithoutPeers(ctx)
		if err != nil {
			return err
		}
		if st.BackendState != "NoState" {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(50 * time.Millisecond):
		}
	}
}

func (p *proxy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	got := r.Header.Get("Proxy-Authorization")
	if subtle.ConstantTimeCompare([]byte(got), []byte(p.auth)) != 1 {
		w.Header().Set("Proxy-Authenticate", `Basic realm="cookbook"`)
		http.Error(w, "proxy authorization required", http.StatusProxyAuthRequired)
		return
	}
	if r.Method == http.MethodConnect {
		p.tunnel(w, r)
		return
	}
	if !r.URL.IsAbs() {
		http.Error(w, "this is a proxy: send absolute-form requests", http.StatusBadRequest)
		return
	}
	p.rp.ServeHTTP(w, r)
}

// tunnel handles CONNECT by splicing the client to a tailnet connection.
func (p *proxy) tunnel(w http.ResponseWriter, r *http.Request) {
	back, err := p.dial(r.Context(), "tcp", r.Host)
	if err != nil {
		tsLogf("proxy: CONNECT %s: %v", r.Host, err)
		http.Error(w, "tsnode: "+err.Error(), http.StatusBadGateway)
		return
	}
	defer back.Close()
	front, brw, err := http.NewResponseController(w).Hijack()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	defer front.Close()
	if _, err := io.WriteString(front, "HTTP/1.1 200 Connection established\r\n\r\n"); err != nil {
		return
	}
	done := make(chan struct{}, 2)
	go func() {
		// brw may already hold bytes the client sent after the CONNECT line.
		io.Copy(back, brw)
		done <- struct{}{}
	}()
	go func() {
		io.Copy(front, back)
		done <- struct{}{}
	}()
	<-done // either side closing ends the tunnel; the defers close both
}

// bufPool reuses the ReverseProxy's copy buffers instead of allocating
// 32 KB per request, which matters with a tight heap limit.
type bufPool struct{}

var bufs = sync.Pool{New: func() any { return make([]byte, 32<<10) }}

func (bufPool) Get() []byte  { return bufs.Get().([]byte) }
func (bufPool) Put(b []byte) { bufs.Put(b) }
