package mobilebridge

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"tailscale.com/tsnet"
	"tailscale.com/types/logger"
)

var tailnetHost = regexp.MustCompile(`^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net$`)

// Connection owns a tailnet node and a loopback CONNECT proxy for one DSH HTTPS origin.
type Connection struct {
	node     *tsnet.Server
	proxy    *http.Server
	address  string
	port     int
	ctx      context.Context
	cancel   context.CancelFunc
	started  chan struct{}
	startErr error
	close    sync.Once
}

type State struct {
	Phase    string
	LoginURL string
}

func Start(stateDir, host string, port int) (*Connection, error) {
	if !tailnetHost.MatchString(host) || port < 1 || port > 65535 {
		return nil, errors.New("invalid DSH tailnet address")
	}
	if err := os.MkdirAll(stateDir, 0700); err != nil {
		return nil, err
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	c := &Connection{
		node:    &tsnet.Server{Dir: stateDir, Hostname: "dsh-mobile", UserLogf: logger.Discard},
		address: net.JoinHostPort(host, strconv.Itoa(port)),
		port:    listener.Addr().(*net.TCPAddr).Port,
		ctx:     ctx,
		cancel:  cancel,
		started: make(chan struct{}),
	}
	c.proxy = &http.Server{
		Handler:           http.HandlerFunc(c.connect),
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       5 * time.Second,
		MaxHeaderBytes:    8 << 10,
		BaseContext:       func(net.Listener) context.Context { return ctx },
	}
	go func() {
		c.startErr = c.node.Start()
		close(c.started)
	}()
	go c.proxy.Serve(listener)
	return c, nil
}

func (c *Connection) ProxyPort() int {
	return c.port
}

func (c *Connection) Status() (*State, error) {
	select {
	case <-c.started:
		if c.startErr != nil {
			return nil, c.startErr
		}
	default:
		return &State{Phase: "Starting"}, nil
	}
	client, err := c.node.LocalClient()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(c.ctx, 3*time.Second)
	defer cancel()
	status, err := client.StatusWithoutPeers(ctx)
	if err != nil {
		return nil, err
	}
	return &State{Phase: status.BackendState, LoginURL: status.AuthURL}, nil
}

func (c *Connection) Close() {
	c.close.Do(func() {
		c.cancel()
		c.proxy.Close()
		<-c.started
		c.node.Close()
	})
}

func (c *Connection) connect(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodConnect {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if !strings.EqualFold(r.RequestURI, c.address) {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	dialCtx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	upstream, err := c.node.Dial(dialCtx, "tcp", c.address)
	cancel()
	if err != nil {
		w.WriteHeader(http.StatusBadGateway)
		return
	}
	defer upstream.Close()

	client, buffered, err := http.NewResponseController(w).Hijack()
	if err != nil {
		return
	}
	defer client.Close()
	stop := context.AfterFunc(c.ctx, func() {
		client.Close()
		upstream.Close()
	})
	defer stop()
	if _, err := buffered.WriteString("HTTP/1.1 200 Connection Established\r\n\r\n"); err != nil {
		return
	}
	if err := buffered.Flush(); err != nil {
		return
	}

	// An HTTPS tunnel forwards opaque TLS records in both directions.
	done := make(chan struct{})
	go func() {
		io.Copy(upstream, buffered)
		upstream.Close()
		close(done)
	}()
	io.Copy(client, upstream)
	client.Close()
	<-done
}
