# CODESYS Anywhere artwork

Use [the app icon](app-icon.svg) for the extension and project header. The transparent marks are named for their intended background, [dark](mark-dark.svg) or [light](mark-light.svg). Each SVG has a 1024 px PNG alongside it. The extension ships the 256 px app icon.

[Original teal artwork](archive/teal.svg) and [the original published-size PNG](archive/teal-256.png) are archived for reuse. The [Activity Bar mask](../../packages/vscode-extension/resources/icons/activity-bar.svg) uses the host's foreground color. The live status mark uses the current sync state.

Run `node scripts/render-brand.mjs` from the repository root to export PNGs from the SVGs. Set `CHROME_BIN` to a Chromium executable if needed. The script also updates the packaged extension icon.
