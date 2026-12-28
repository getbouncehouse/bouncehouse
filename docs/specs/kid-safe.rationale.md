# Kid safe: rationale

## The bundle

**Locked search**, seen on macOS 27.3, 2026-12, in the app with four panes on four profiles: Google, Bing and YouTube each say the network forces the setting; Ecosia's settings show only Strict; Brave Search moves to `safe.search.brave.com`. DuckDuckGo says nothing, but a plainly adult search that asks for safe search off gives 10 results from its own server and none from the safe one.

Tried, and blocked instead: Qwant's `safeapi.qwant.com` (an adult search gave as many results as an ordinary one) and Yandex's `familysearch.yandex.ru` (a robot check hid the results).

Google's server holds a valid certificate for all 187 domains in `google.com/supported_domains`, so the domains are matched by shape and not listed.

**The filter**, compared 2026-12-28 on 20 adult sites, one of them gone, and 30 game and school sites. Cloudflare for Families blocked every adult site and no other, in about 50 ms. CleanBrowsing's family filter also blocked every adult site, and Poki, Newgrounds and Game Jolt with them. Neither proxy site tried was blocked by Cloudflare, so web proxies are a list here.

## The proxy

A WKWebView cannot change a request's headers, so the ways left are where a name resolves and where a connection goes. A proxy is the one the system offers per data store, from macOS 14.

An app opened from the Finder may have 256 files open. A connection through the proxy takes two, and one busy page makes dozens.

One proxy per profile, and not two that every profile picks from, so that turning kid safe on or off needs no new webview: rebuilding one loses its history, and WebKit would have to take a new proxy on browsing data already in use.

Opening a second pane on a profile sets the proxy on its browsing data again. An event stream and a WebSocket already open in the first pane stayed open, 2026-12.
