package mobile

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httputil"
	"net/url"
	"strings"
	"sync"
	"time"
)

var connectionMu sync.Mutex
var connectionServer *http.Server
var connectionTransport *http.Transport
var connectionSockets = map[net.Conn]bool{}

type connectionSnapshot struct {
	server    *http.Server
	transport *http.Transport
	sockets   map[net.Conn]bool
}

func serverURL(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u == nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, fmt.Errorf("服务器地址无效")
	}
	return u, nil
}

func stopConnectionLocked() *connectionSnapshot {
	previous := &connectionSnapshot{server: connectionServer, transport: connectionTransport, sockets: connectionSockets}
	connectionServer = nil
	connectionTransport = nil
	connectionSockets = map[net.Conn]bool{}
	return previous
}

func closeConnection(previous *connectionSnapshot) {
	if previous == nil {
		return
	}
	if previous.server != nil {
		previous.server.Close()
	}
	if previous.transport != nil {
		previous.transport.CloseIdleConnections()
	}
	connectionMu.Lock()
	sockets := make([]net.Conn, 0, len(previous.sockets))
	for conn := range previous.sockets {
		sockets = append(sockets, conn)
	}
	connectionMu.Unlock()
	for _, conn := range sockets {
		conn.Close()
	}
}

// Each transport has a single immutable origin. Never install a global TLS exception.
func ConfigureServer(raw string, allow bool) (string, error) {
	if raw == "" && !allow {
		connectionMu.Lock()
		previous := stopConnectionLocked()
		connectionMu.Unlock()
		closeConnection(previous)
		return asJSON(map[string]any{"url": ""}), nil
	}
	target, err := serverURL(raw)
	if err != nil {
		return "", err
	}
	if allow && target.Scheme != "https" {
		return "", fmt.Errorf("证书例外仅适用于 HTTPS")
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return "", err
	}
	token := make([]byte, 24)
	if _, err = rand.Read(token); err != nil {
		listener.Close()
		return "", err
	}
	prefix := "/" + hex.EncodeToString(token)
	origin := target.Scheme + "://" + target.Host
	local := "http://" + listener.Addr().String() + prefix
	jar, _ := cookiejar.New(nil)
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	// Safe only because Director binds every request to target and never follows redirects.
	transport.TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12, InsecureSkipVerify: allow}
	transport.ResponseHeaderTimeout = 30 * time.Second
	proxy := &httputil.ReverseProxy{Transport: transport, FlushInterval: -1, ErrorHandler: func(w http.ResponseWriter, r *http.Request, e error) {
		if requestOrigin, _ := r.Context().Value(localOriginKey{}).(string); requestOrigin != "" {
			w.Header().Set("Access-Control-Allow-Origin", requestOrigin)
			w.Header().Set("Access-Control-Allow-Credentials", "true")
		}
		http.Error(w, "服务器连接失败", 502)
	}}
	proxy.Director = func(r *http.Request) {
		r.URL.Scheme = target.Scheme
		r.URL.Host = target.Host
		r.Host = target.Host
		r.URL.Path = strings.TrimPrefix(r.URL.Path, prefix)
		if r.URL.RawPath != "" {
			r.URL.RawPath = strings.TrimPrefix(r.URL.RawPath, prefix)
		}
		r.Header.Del("Cookie")
		for _, cookie := range jar.Cookies(r.URL) {
			r.AddCookie(cookie)
		}
		if r.Header.Get("Origin") != "" {
			r.Header.Set("Origin", origin)
		}
		r.Header.Set("Referer", origin+"/")
		r.Header.Del("X-Forwarded-Host")
		r.Header.Del("X-Forwarded-For")
		r.Header.Set("X-Forwarded-Proto", target.Scheme)
	}
	proxy.ModifyResponse = func(res *http.Response) error {
		cookies := res.Cookies()
		for _, cookie := range cookies {
			if cookie.Name == "zv_piik_site" && cookie.Path == "/signal" {
				cookie.Path = strings.TrimRight(target.Path, "/") + "/signal"
			}
		}
		jar.SetCookies(res.Request.URL, cookies)
		res.Header.Del("Set-Cookie")
		if location := res.Header.Get("Location"); location != "" {
			destination, err := res.Request.URL.Parse(location)
			if err != nil {
				return err
			}
			if target.Scheme == "https" && destination.Scheme == "http" && destination.Host == target.Host {
				return fmt.Errorf("HTTPS 降级重定向已拒绝")
			}
			if destination.Scheme == target.Scheme && destination.Host == target.Host {
				res.Header.Set("Location", local+destination.RequestURI())
			}
		}
		res.Header.Del("Access-Control-Allow-Origin")
		res.Header.Del("Access-Control-Allow-Credentials")
		if requestOrigin, _ := res.Request.Context().Value(localOriginKey{}).(string); requestOrigin != "" {
			res.Header.Set("Access-Control-Allow-Origin", requestOrigin)
			res.Header.Set("Access-Control-Allow-Credentials", "true")
			res.Header.Add("Vary", "Origin")
		}
		res.Header.Set("Access-Control-Expose-Headers", "Content-Range, Accept-Ranges, Content-Length, Content-Type")
		return nil
	}
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requestOrigin := r.Header.Get("Origin")
		if r.Host != listener.Addr().String() || !strings.HasPrefix(r.URL.Path, prefix+"/") || r.URL.IsAbs() || (requestOrigin != "" && requestOrigin != "https://localhost" && requestOrigin != "http://localhost") {
			http.Error(w, "连接通道拒绝请求", 403)
			return
		}
		if requestOrigin != "" {
			w.Header().Set("Access-Control-Allow-Origin", requestOrigin)
			w.Header().Set("Access-Control-Allow-Credentials", "true")
			w.Header().Set("Vary", "Origin")
		}
		if r.Method == http.MethodOptions {
			w.Header().Set("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", r.Header.Get("Access-Control-Request-Headers"))
			w.WriteHeader(204)
			return
		}
		r.Header.Del("X-ZViewer-Local-Origin")
		r = r.WithContext(context.WithValue(r.Context(), localOriginKey{}, requestOrigin))
		// ReverseProxy appends response headers to w; avoid duplicate CORS values.
		w.Header().Del("Access-Control-Allow-Origin")
		w.Header().Del("Access-Control-Allow-Credentials")
		w.Header().Del("Vary")
		proxy.ServeHTTP(w, r)
	})
	server := &http.Server{Handler: handler, ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 30 * time.Second}
	localSockets := map[net.Conn]bool{}
	server.ConnState = func(conn net.Conn, state http.ConnState) {
		connectionMu.Lock()
		defer connectionMu.Unlock()
		if state == http.StateClosed {
			delete(localSockets, conn)
		} else {
			localSockets[conn] = true
		}
	}
	connectionMu.Lock()
	previous := stopConnectionLocked()
	connectionServer = server
	connectionTransport = transport
	connectionSockets = localSockets
	connectionMu.Unlock()
	closeConnection(previous)
	go server.Serve(listener)
	return asJSON(map[string]any{"url": local + strings.TrimRight(target.EscapedPath(), "/"), "origin": origin}), nil
}

// ProbeServer has no jar, Authorization or redirect following. It never changes
// the active reverse-proxy channel.
func ProbeServer(raw string) (string, error) {
	return probeServer(raw, false)
}

// ProbeServerWithPolicy is the isolated probe used before installing a new
// channel. The TLS exception is scoped to this request only.
func ProbeServerWithPolicy(raw string, allow bool) (string, error) {
	return probeServer(raw, allow)
}

func responseHeaders(header http.Header) map[string]string {
	result := map[string]string{}
	for name, values := range header {
		lower := strings.ToLower(name)
		if lower == "set-cookie" || lower == "set-cookie2" {
			continue
		}
		result[name] = strings.Join(values, ", ")
	}
	return result
}

// RequestServer performs one short-lived request against the original server
// origin. It deliberately does not touch the active reverse-proxy channel, its
// cookies, or its sockets. Authentication callers pass bearer credentials in
// the request headers or body and receive only the bounded response body.
func RequestServer(base, path string, allow bool, method, headersJSON, body string) (string, error) {
	target, err := serverURL(base)
	if err != nil {
		return "", err
	}
	if path == "" {
		path = "/"
	}
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	target.Path = strings.TrimRight(target.Path, "/") + path
	if method == "" {
		method = http.MethodGet
	}
	requestCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(requestCtx, method, target.String(), strings.NewReader(body))
	if err != nil {
		return "", err
	}
	var headers map[string]string
	if headersJSON != "" {
		if err := json.Unmarshal([]byte(headersJSON), &headers); err != nil {
			return "", fmt.Errorf("请求头无效")
		}
	}
	for name, value := range headers {
		switch strings.ToLower(name) {
		case "cookie", "host", "content-length", "connection":
			continue
		}
		request.Header.Set(name, value)
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	transport.TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12, InsecureSkipVerify: allow}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
	response, err := client.Do(request)
	if err != nil {
		return "", err
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, 1024*1024))
	if err != nil {
		return "", err
	}
	return asJSON(map[string]any{
		"status":  response.StatusCode,
		"body":    string(data),
		"headers": responseHeaders(response.Header),
	}), nil
}
func probeServer(raw string, allow bool) (string, error) {
	target, err := serverURL(raw)
	if err != nil {
		return "", err
	}
	target.Path = strings.TrimRight(target.Path, "/") + "/api/auth/public-settings"
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	request, _ := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	transport.TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12, InsecureSkipVerify: allow}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := client.Do(request)
	if err != nil {
		code := "network"
		var unknown x509.UnknownAuthorityError
		var invalid x509.CertificateInvalidError
		var hostname x509.HostnameError
		var record tls.RecordHeaderError
		var op *net.OpError
		switch {
		case errors.As(err, &unknown):
			code = "certificate_untrusted"
		case errors.As(err, &hostname):
			code = "certificate_hostname"
		case errors.As(err, &invalid):
			code = "certificate_invalid"
		case errors.As(err, &record) || strings.Contains(err.Error(), "HTTP response to HTTPS client"):
			code = "tls_unavailable"
		case errors.As(err, &op) && strings.Contains(strings.ToLower(op.Error()), "refused"):
			code = "port_unavailable"
		case errors.Is(err, context.DeadlineExceeded):
			code = "timeout"
		}
		// Some HTTP servers close/reset a TLS ClientHello instead of replying
		// with an HTTP record. Confirm their public HTTP API before classifying
		// that ambiguous network failure as an unavailable TLS endpoint.
		if !allow && target.Scheme == "https" && (code == "network" || code == "timeout") {
			plain := *target
			plain.Scheme = "http"
			plain.Path = strings.TrimRight(strings.TrimSuffix(plain.Path, "/api/auth/public-settings"), "/")
			if result, probeErr := ProbeServer(plain.String()); probeErr == nil {
				var evidence struct {
					OK bool `json:"ok"`
				}
				if json.Unmarshal([]byte(result), &evidence) == nil && evidence.OK {
					code = "tls_unavailable"
				}
			}
		}
		return asJSON(map[string]any{"ok": false, "code": code}), nil
	}
	defer response.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(response.Body, 65536))
	var payload struct {
		Success  bool `json:"success"`
		Settings *struct {
			RoomCreationMode string `json:"roomCreationMode"`
			RegistrationMode string `json:"registrationMode"`
		} `json:"settings"`
	}
	err = json.Unmarshal(body, &payload)
	return asJSON(map[string]any{"ok": response.StatusCode == 200 && err == nil && payload.Success && payload.Settings != nil && (payload.Settings.RoomCreationMode != "" || payload.Settings.RegistrationMode != ""), "code": "response", "status": response.StatusCode}), nil
}

type localOriginKey struct{}
