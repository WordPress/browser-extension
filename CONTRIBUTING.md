# Contributing to WordPress Browser Extension

Thanks for considering a contribution. This project follows the WordPress project's general code-contribution norms and the [WordPress Code of Conduct](https://make.wordpress.org/handbook/community-code-of-conduct/).

## Reporting bugs

Open a [GitHub Issue](https://github.com/WordPress/browser-extension/issues) with:

- Browser + version (Chrome / Safari / Firefox / Edge)
- Operating system
- Extension version (from `chrome://extensions`, Safari → Settings → Extensions, or `about:addons` in Firefox)
- The URL where it happened, or a representative public WordPress site that reproduces the issue
- Reproduction steps
- Expected behavior vs. observed behavior
- Console errors / screenshots if relevant

For **security issues**, see [`SECURITY.md`](SECURITY.md). Do not open a public issue.

## Design feedback / open questions

For UX questions, "should we…?" discussions, demo recordings, or feature ideas, open a [GitHub Issue](https://github.com/WordPress/browser-extension/issues) with the feature request template. An idea can be filed before it has a concrete acceptance criterion.

## Code contributions

### Setup

```bash
git clone https://github.com/WordPress/browser-extension.git
cd browser-extension
npm ci            # installs the locked dependency tree (package-lock.json)
npm run build     # production bundle → dist/popup.{js,css}
# OR
npm start         # watch mode for development
```

Load the repo into Chrome via `chrome://extensions` → Developer mode → **Load unpacked**, pointing at the repo root (the manifest sits at the top level; the popup bundle is at `dist/popup.{js,css}`).

For Safari development, see [`SAFARI.md`](SAFARI.md).

For Firefox, run `npm run package:firefox`. It writes `release/wordpress-browser-extension-<version>-firefox.zip`. Load that zip in Firefox desktop 140 or later via `about:debugging` → **This Firefox** → **Load Temporary Add-on**. A temporary add-on is removed when Firefox quits. Load the packaged zip, not the repo root: the repository manifest is the one Chrome and Safari load, and `scripts/firefox-manifest.js` adds the Firefox keys at packaging time.

### Testing

```bash
cd test && npm ci && npm test
```

Tests cover the vanilla `lib/*.js` modules plus jsdom-driven lifecycle
coverage for `content.js`, `background.js` storage coordination, and the
popup's destructive actions. Test before opening a PR.

### Architecture notes

- The popup UI is React + [`@wordpress/ui`](https://www.npmjs.com/package/@wordpress/ui), bundled with [`@wordpress/scripts`](https://www.npmjs.com/package/@wordpress/scripts) → `dist/popup.{js,css}`.
- The background service worker (`background.js`), content scripts (`content.js`), `lib/*.js`, and the extension options page (`options/*`) are plain JavaScript — no build step there. Don't introduce a bundler dependency for those without discussion.
- The Safari build re-uses the Chrome runtime via `npm run build:safari`, which rsyncs all shipping files into the Xcode project resources.
- The Firefox package re-uses the same runtime files via `npm run package:firefox`. Only the manifest differs: `scripts/firefox-manifest.js` turns the background into a script list (an event page) and adds the add-on ID, the minimum Firefox version, and the data collection declaration.
- **Generated files are committed.** `dist/popup.{js,css}` and the Safari Resources mirror ship from the repo. After touching popup source or any shipping runtime file, run `npm run build:safari` and commit the regenerated output with the source change. CI rebuilds everything from a clean locked install and fails the PR if the committed output does not match.

### Conventions

- **Permissions**. Every entry in `manifest.json`'s `permissions` and `host_permissions` is an Issue-level discussion before being added. The principle is least privilege; users install browser extensions on the trust that they ask for what they need and nothing more.
- **JS**. ES2020+ syntax; no transpilation needed for non-popup code (Chrome, Safari, and Firefox all support it). Prefer plain modules over framework where possible — React is reserved for popup UI.
- **Comments**. Explain WHY, not WHAT. Inline rationale for non-obvious decisions; don't narrate the obvious.
- **Strings / i18n**. User-facing text is localized via the Chrome i18n API. Don't hardcode display strings: add a key to `_locales/en/messages.json` (with a `description` for translators) and read it with `chrome.i18n.getMessage('key')`, or `__MSG_key__` in `manifest.json`. English is the source/default locale; other locales are optional community contributions that fall back to English per-key, so the UI never breaks when a translation lags or a new string lands. The dev preview shims `getMessage` from the English catalog.

### Pull requests

1. Fork the repo, create a feature branch off `main`.
2. Keep PRs small and focused (one concern per PR).
3. Run the test suite locally and check the popup loads in Chrome with `npm run build` + a Load Unpacked.
4. Open the PR against `main`. Reference any related Issue.

By submitting a contribution you license it under MIT. We don't require a CLA.

## Maintainers

See [`MAINTAINERS.md`](MAINTAINERS.md) for the current set + how to reach them.
