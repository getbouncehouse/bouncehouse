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

WebKitGTK keeps a proxy on a context, which is a profile's own, so Linux has the Mac's design. Its network library asks a proxy for a plain HTTP page by a request, where a WKWebView uses CONNECT: with a proxy that took only CONNECT, such a page was blank. Seen in the Flatpak on WebKitGTK 2.54.4, 2026-12: a blocked search engine, typed and redirected to, and a site on the filter's list each gave the blocked page, others opened, and with kid safe off for one of two people the same site opened only for them.

Opening a second pane on a profile sets the proxy on its browsing data again. An event stream and a WebSocket already open in the first pane stayed open, 2026-12.

## One proxy on Windows

WebView2 takes a proxy only as a browser argument, one for each user data folder. A folder for each profile would give each its own, but every installed player's sign-ins are in profiles of the one folder. A webview raises `BasicAuthenticationRequested` when the proxy asks for a password, and the browser then keeps the answer for that profile.

Seen on Windows 11 (10.0.26300) with WebView2 159, 2026-12-28, in a debug build with its own identifier, driven through the DevTools port. Two profiles side by side, one on and one off, opened and blocked the same site, and a live switch moved only its own pane; so did two temporary profiles. YouTube said DNS restrictions were strict, and Google that the network controls SafeSearch. A site that asked for a password was sent none. The only connection with no pass that was not a pane's first was Edge's own, to `config.edge.skype.com`.

With no proxy, a page seen before still opened from the cache; one not seen didn't.
