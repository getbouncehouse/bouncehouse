# Kid safe

> - Owns **kid safe**: the bundle of protections it is, who has it, how each platform applies it, and what happens when it fails. The code a parent sees is `docs/specs/startup.md` -> "Degraded start".

## The bundle

Kid safe is one switch for a person. On, all of these hold; off, none do.

| Protection | What it does |
|---|---|
| Locked search | Google, Bing, DuckDuckGo, Brave Search, Ecosia and YouTube connect to the server each runs for networks that force safe search, YouTube's at its strict level |
| Blocked search | A search engine with no such server, or none seen to work, doesn't open |
| Blocked web proxies | A site that opens any other site inside itself doesn't open |
| Family filter | Every other site is checked with Cloudflare for Families before it opens; an adult or harmful one doesn't |

- **Never turn one protection on or off by itself**, and never let a platform apply some of them and call it kid safe.
- **Must decide with `bounce_kidsafe::decide` on every platform**, so that a site opens on all of them or on none.
- **Must lock every host a site answers searches on**, including one that does not redirect to `www.`, as `ipv4.google.com` and `www2.bing.com` do not.
- **Never lock a site before seeing its results change in a pane** (rationale).
- **Must open nothing the filter has not answered for.** What it last said of a site stands while it can't be reached, so on a network that blocks Cloudflare's resolvers no new site opens.
- **Must send the filter a site's name and nothing else**: never the page's address, the person, or anything that names the household.
- **Never ask the filter about this computer, or a name the home's network gives by a usual ending** (`HOME` in `rules.rs`): they open. A home that names its devices some other way has those names sent.
- **Must still look a site's address up as the system does**, so a filter on the home's network counts too.
- **Never promise it finds everything.** It misses new and obscure sites, adult posts on sites for everyone, what strangers say, and a site opened by its IP address.

Source of truth: `decide` in `crates/bounce-kidsafe/src/lib.rs`; `rule` in `crates/bounce-kidsafe/src/rules.rs`; `Filter` in `crates/bounce-kidsafe/src/filter.rs`.

## Whose it is

- **Must have kid safe on for everyone until it is turned off for that person**, with no account.
- **Never turn it off for a kid**: the store refuses, and a person who becomes a kid has it whatever was stored.
- **Must apply a change at once in every pane the person is in**: its open connections end and its pages load again. Other people's panes are not touched.
- **Must let only the toolbar change it**, by the `set_kid_safe` command. No screen offers it yet, and nothing checks that a grown-up asked (**kid-safe-next**).

Source of truth: `Store::set_kid_safe` in `crates/bounce-store/src/lib.rs`; `set_kid_safe` in `app/src-tauri/src/lib.rs`.

## Platforms

| Platform | Kid safe |
|---|---|
| macOS | A proxy for each profile ("The proxy") |
| Linux | The same as macOS |
| Windows | One proxy that every profile signs in to ("One proxy on Windows") |

## The proxy

The app runs an HTTP CONNECT proxy on a loopback port, on macOS and Linux one for each profile a pane has been on, and every pane's webview is built to use it, whether kid safe is on or off. The page's encryption runs through it untouched.

- **Must build every pane's webview on macOS and Linux with its profile's proxy**, on a temporary profile too: WebKit keeps it on the browsing data, which panes on one profile share.
- **Never decrypt a page's connection, and never log a host a pane asks for.**
- **Must fail closed**: with no proxy, a pane connects to no site, whether kid safe is on or off. It never connects around it, except on Windows to this computer.
- **Must listen on loopback only, and answer nothing but CONNECT and a proxy's plain HTTP request**, which Windows and Linux send for a page with no encryption, so a page that fetches the port gets an error.
- **Must pass on one plain HTTP request for each connection, and end it at a second**, which may be for another host.
- **Must raise the limit on open files at start** on macOS and Linux (rationale).
- **Must show `app/blocked.html` in a pane that was opening a blocked site itself**, with the reason, whether it was typed, linked or redirected to; going back returns to the page before. A blocked part of a page is only left out.
- **Must try the site, not that page, when the pane is reloaded or opened again**: it may not be blocked for the person now there.

### One proxy on Windows

WebView2 takes a proxy for the app's whole browser process, not for a profile (rationale). So each profile has a **pass**, made anew each run, and the proxy knows a connection's profile by it.

- **Must give every webview of the app the same proxy address**, the toolbar's and the panel's too: WebView2 opens none whose browser arguments differ from an open one's.
- **Must open nothing for a connection with no pass.**
- **Never give the pass to a site that asks for a password**: a webview answers only the proxy's realm, which is random and which no page is told.
- **Must name a temporary profile's browsing data after its profile**: InPrivate webviews that share a name share a pass.

Source of truth: `serve` and `serve_shared` in `crates/bounce-kidsafe/src/proxy.rs`; `Proxies` in `app/src-tauri/src/kidsafe.rs`; `sign_in` in `app/src-tauri/src/native.rs`; `open_pane` and `show_blocked` in `app/src-tauri/src/lib.rs`.

## Future

**Scope: kid-safe-next** — near-term, in order:

1. **Pages kept from before.** One the browser has cached opens with no connection, so also after kid safe is turned on: clear the cache then.
2. **A setting for a grown-up**, behind the parent gate **storage-next** brings.
3. **iOS and Android**, with their apps. A WKWebView on iOS takes a proxy as a Mac's does; Android's proxy is for the whole app, so it needs another way to tell profiles apart.
