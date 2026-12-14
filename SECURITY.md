# Security policy

Browser extensions sit in a sensitive position — they run with broad host permissions across every site you visit and have access to cookies on those sites. Vulnerabilities here matter, and we take them seriously.

## Reporting a vulnerability

If you believe you've found a security issue in this extension:

- **Do not open a public GitHub Issue or Discussion.**
- Use GitHub's private vulnerability reporting: **Security → Report a vulnerability** on this repo. This creates an advisory only visible to maintainers.

Please include:

- A description of the issue and its impact (e.g. "feature X exfiltrates Y to Z")
- Reproduction steps or a minimal proof-of-concept
- Browser, operating system, and extension version
- Whether you've shared the report with anyone else

### Response

We aim to acknowledge reports within five business days. After triage we coordinate with the reporter on a disclosure timeline. The default is: fix in private → release patch and store update → publish advisory and credit the reporter (unless they prefer to remain anonymous).

## Scope

**In scope:**

- The shipping Chrome extension: `manifest.json`, `background.js`, `content.js`, `lib/*`, `popup/*`, `src/popup/*`, `dist/*`, `options/*`, and `_locales/*`
- The Safari companion app under `safari/`
- The Firefox package, built from the same runtime files with the manifest that `scripts/firefox-manifest.js` generates
- Build and dependency configuration that produces the distributed bundles: `scripts/*`, `webpack.config.js`, `package.json`, and `package-lock.json`

**Out of scope:**

- Vulnerabilities in third-party WordPress sites the extension interacts with — report those to the site operator
- Issues only reproducible on heavily modified or unmaintained browser builds
- Self-XSS or social-engineering attacks that require the user to paste content into devtools
- Findings against unreleased branches or PR builds (please test against a tagged release)

## Permissions rationale

The extension requests four API permissions plus broad host permissions. Each entry below documents what the permission powers, what it deliberately does not do, and the least-privilege analysis behind keeping it. New permission requests are discussed publicly in an Issue before being added, and the v1.0 release froze this surface.

### `storage`

Persists user preferences (admin bar visibility, feature toggles), a per-site detection cache, and the user-curated My Sites list, all in `chrome.storage.local`. A cache entry becomes eligible for removal after four weeks without a visit; the cleanup runs when the browser starts and when the extension is installed or updated. Nothing is synced (`storage.sync` is unused), and the extension has no server to send it to. The options page offers a full clear.

### `scripting`

Powers two user-gesture flows, both scoped to the active tab: the popup's one-shot page probe (admin bar links, sign-in indicators, site icon) when it opens, and the "clear site data" developer action. Injected functions are declared inline in the extension source; no remote code exists anywhere in the extension. The clear-data injection re-verifies the page's origin inside the target document before touching storage.

### `cookies`

Two uses. Sign-in detection: WordPress marks a logged-in session with an HttpOnly cookie that page scripts cannot see, so the extension checks for the presence of a `wordpress_logged_in_*` cookie via the cookies API. The content script also looks for that cookie name in `document.cookie`, which needs no permission and matches only on installs where the cookie is readable by page scripts. Neither check stores a cookie value, and the extension does not send cookie values anywhere itself. The browser can still attach a site's own cookies to requests the extension makes to that site. Clear site data: the tool removes the current site's host-only cookies while deliberately sparing WordPress auth cookies and parent-domain cookies (which could sign the user out of sibling subdomains).

### `activeTab`

Redundant next to the broad host permissions (Chrome's restricted "on click" site-access mode re-grants host permissions itself and does not depend on `activeTab`), so the packaged Chrome build strips it at packaging time and ships without it as of 0.11.0 ([#61](https://github.com/WordPress/browser-extension/issues/61)). The repository manifest keeps the entry because the Safari build mirrors it and Safari's permission model has a history of surprising behavior under permission narrowing; removing it there is a post-1.0 item on the [roadmap](ROADMAP.md). This is the single divergence between the shipped Chrome manifest and the repository manifest. The Firefox package keeps the repository manifest's permissions. Its generated manifest adds only Firefox keys: a background script list, the add-on ID, a minimum Firefox version, and Mozilla's data collection declaration (`personallyIdentifyingInfo`, `browsingActivity`, `websiteContent`), which covers the popup's image requests described under host permissions.

### Host permissions: `http://*/*`, `https://*/*`

The heart of the permission surface, and the entry that deserves the most scrutiny. The extension's core function is ambient detection: the toolbar icon reflects whether the current site runs WordPress, and whether the user is signed in, for every page as the user browses, with no gesture required. That requires content scripts on all http(s) pages. The pre-paint admin bar hide (a `document_start` script that prevents a flash of admin bar on sites where the user chose to hide it) has the same requirement.

A gesture-scoped alternative (`activeTab` only, no host permissions) was built and evaluated. It removes ambient detection outright: the icon cannot show WordPress state until the user clicks the extension on every page, which inverts the product (the icon exists so users do not have to click), and it broke detection in the Safari companion entirely. Broad host access is the minimum permission that supports the shipped behavior.

What the content scripts do with that access is deliberately narrow: local DOM inspection for WordPress signals, plus page-local DOM changes only for user-enabled admin-bar controls and developer tools such as the Block Inspector and Query Monitor.

Content scripts build each fetch URL from the page's origin or validate it against that origin. The popup's only direct `fetch()` call is a fallback for reading a REST nonce from `wp-admin/profile.php`. It checks the initial URL against the origin the active tab had when nonce resolution began. The browser can follow redirects to other origins. The host check, Random Post check, popup's detection refetch, and nonce fetch check the final URL before using the response.

Some requests follow a user action, such as opening the popup, loading Site Information, or resolving an edit link. Three features can make requests automatically when a page loads on a detected WordPress site:

- **Host badge.** A `HEAD` request for the page reads the response headers when the host cannot be read from the address or the markup. A cached answer becomes eligible for a recheck after 90 days, a missing one after 7 days.
- **Random Post support.** A `HEAD` request to `?random=1` on the install's home address. The answer is cached per install for a week, a failed check can repeat on the next load, and no request is sent while the option is off.
- **Highlight Blocks.** When enabled, this tool can automatically request the raw content of a post or page from the site's REST API (`?context=edit`) to label blocks. This requires a front-end page with a detected sign-in, a post ID, and a REST nonce. For custom post types, the tool first looks up the REST endpoint and requests content only when it finds one.

The popup can also load the signed-in user's avatar and site icons from their image hosts, as the [privacy policy](https://wordpress.github.io/browser-extension/privacy-policy/) describes; the browser can attach that host's cookies to those requests. The extension sends no page content, browsing history, or detection result to its developers; it has no servers and no analytics.

The extension checks the origin of navigation links taken from the page. It also checks the HTTP(S) scheme for Visit Site and View/Preview links, and validates the path for admin, profile, and logout links. Further hardening includes origin re-checks inside injected functions, browser-attested sender origins for cache writes, and a cross-origin history oracle guard on the detection cache lookup (the background worker answers a content script only for its own origin's entry). That guard covers the message path only: `chrome.storage.local` keeps the browser's default access, so the extension's own content scripts can read it directly.
