# Bounce House

A split-screen browser for playing together on one computer. Two panes sit side by side, and each gamepad goes to the left pane, the right pane, or both. Both panes start as one browser; a second player, with sign-ins and saves of their own, is one click from either pane.

**Status** — Early. The first build opens two panes on the system webview and routes gamepads between them. Installers from CI are unsigned.

## Run it

```
pnpm install
pnpm dev
```

Each pane opens on a controller check that shows the pads routed to it. Type an address into either pane's bar to load a game, and pick **L**, **Both**, **R** or **Off** for each controller in the toolbar. Hold a controller's left trigger to use it as a mouse in its pane: left stick moves, **A** clicks, right stick scrolls. The arrow button beside it, or clicking both sticks at once, keeps it a mouse.

A page can offer to save in Bounce House. The toolbar then warns that it is not saving, and once a parent allows it the page has `window.bounce`: storage for each player and for the household, kept on this computer. [sdk/README.md](sdk/README.md) describes it to a page's author. A page can also ask a parent to allow each game inside it, with a daily time limit: the retro player in [retro/](retro/) asks for each game file a player adds.

Builds for Windows x64 and macOS (Apple silicon and Intel, macOS 14 or later) come from [CI](.github/workflows/ci.yml). How the code is organized and the rules for changing it are in [AGENTS.md](AGENTS.md).

## License

[FSL-1.1-MIT](LICENSE): source-available, becoming MIT two years after each release.
