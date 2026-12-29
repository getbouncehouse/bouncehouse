# Changelog

What changed in each release of the Bounce House app, in the words of the people who use it. The format is based on [Keep a Changelog](https://keepachangelog.com/). How a release is made is in [release.md](docs/specs/release.md).

## [Unreleased]

## [0.2.0] - 2026-12-28

- Kid safe keeps adult sites out, on every screen and with nothing to set up. It is on for everyone, and this version has no way to turn it off.
  - Google, Bing, DuckDuckGo, Brave Search, Ecosia and YouTube always use their strict search. Search engines that can't be locked don't open.
  - Every other site is checked with Cloudflare's family filter before it opens. Cloudflare is sent the site's name, never the page's address or who is playing. A network that blocks Cloudflare's filter also blocks new sites from opening.
  - It can't catch everything: new or little-known sites, adult posts on sites for everyone, and chat with strangers can get through.
- On Windows, opening the app while it is already open shows the open window instead of starting a second copy.
- The app has a new icon: the bounce house castle.

## [0.1.0] - 2026-12-28

The first release, for Windows and for Macs with macOS 14 or later.

- Play together on one computer: split the window into one to four screens, each its own browser.
- Send each controller to one screen or to all of them, or turn it off.
- Use a controller as a mouse: hold the left trigger, or click both sticks to keep it one.
- Give each player their own sign-ins and saved progress.
- Choose which pages may save progress on this computer, and set daily time limits for the games that ask.
- Get told when a new version is out. It installs only if you ask for it.
