package console

import (
	"context"
	"crypto/subtle"
	"net"
	"net/url"
	"strings"

	"github.com/cloudwego/hertz/pkg/app"
)

type webAuth struct {
	key string
}

func deny(c *app.RequestContext, msg string) {
	c.AbortWithStatusJSON(401, map[string]string{"error": language(c).Text(msg)})
}

func isLoopbackHost(hostPort string) bool {
	if hostPort == "" {
		return false
	}
	host := hostPort
	if h, _, err := net.SplitHostPort(hostPort); err == nil {
		host = h
	} else {
		host = strings.TrimPrefix(strings.TrimSuffix(hostPort, "]"), "[")
	}
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func isLoopbackOrigin(origin string) bool {
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || u.Host == "" {
		return false
	}
	return isLoopbackHost(u.Host)
}

func localAccess(host, remote, origin string) bool {
	return isLoopbackHost(remote) && isLoopbackHost(host) && isLoopbackOrigin(origin)
}

func (a webAuth) validKey(header string) bool {
	return a.key != "" && subtle.ConstantTimeCompare([]byte(header), []byte("Bearer "+a.key)) == 1
}

func (a webAuth) requireAccess(ctx context.Context, c *app.RequestContext) {
	if string(c.GetHeader("X-StudioWire")) != "1" {
		deny(c, "需要 StudioWire 请求头")
		return
	}
	auth := string(c.GetHeader("Authorization"))
	if a.validKey(auth) {
		c.Next(ctx)
		return
	}
	if auth == "" && localAccess(string(c.Host()), c.RemoteAddr().String(), string(c.GetHeader("Origin"))) {
		c.Next(ctx)
		return
	}
	if auth == "" {
		deny(c, "需要访问密钥")
		return
	}
	deny(c, "访问密钥不正确")
}
