/**
 * Tests for the popup's destructive clear-data action
 * (src/popup/lib/actions.js).
 *
 * The file is an ES module with no imports that reads `chrome` and `window`
 * as free globals, so it can be evaluated with the same new Function()
 * pattern smoke.js uses for the lib IIFEs — the `export ` prefixes are
 * stripped and stub globals are passed as parameters.
 *
 * The executeScript stub emulates the injected document: it materializes
 * `location` / `localStorage` / `sessionStorage` reflecting the tab's
 * origin *at execution time* and invokes the injected function against
 * them, so the in-document origin re-check is exercised for real.
 *
 *   cd test && npm install && npm test
 */
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { JSDOM } from 'jsdom';

const __dirname = dirname(fileURLToPath(import.meta.url));
const actionsSrc = readFileSync(
	join(__dirname, '..', 'src', 'popup', 'lib', 'actions.js'),
	'utf8',
).replace(/^export /gm, '');

let failures = 0;

// Installs page-document globals on globalThis for the duration of `fn`.
// Node has none of these by default, so add/remove is safe.
function withDocumentGlobals(globals, fn) {
	for (const [key, value] of Object.entries(globals)) globalThis[key] = value;
	try {
		return fn();
	} finally {
		for (const key of Object.keys(globals)) delete globalThis[key];
	}
}

function assert(cond, msg) {
	if (!cond) {
		failures++;
		console.error('  FAIL:', msg);
	} else {
		console.log('  ok  :', msg);
	}
}

/**
 * Builds a chrome stub for one clear-data run.
 *
 * `originAfterCookieWork` simulates the page navigating while the popup's
 * cookie round-trips are in flight: the tab starts on `origin` and reports
 * the new origin from the moment cookies.getAll resolves.
 */
function makeHarness({
	origin = 'https://site-a.example',
	originAfterCookieWork = null,
	tabId = 7,
	cookieStoreId,
	queryResult = null,
	cookieList = null,
	cookiesFail = false,
	closeTabBeforeExecute = false,
	closeTabBeforeReload = false,
} = {}) {
	const calls = {
		queries: 0,
		localCleared: 0,
		sessionCleared: 0,
		reloadedTabIds: [],
		removedCookies: [],
		getAllDetails: [],
		removeDetails: [],
		windowClosed: 0,
	};
	let currentOrigin = origin;

	const chrome = {
		tabs: {
			query: async () => {
				calls.queries++;
				if (queryResult) return queryResult;
				return [{ id: tabId, url: `${currentOrigin}/`, ...(cookieStoreId ? { cookieStoreId } : {}) }];
			},
			reload: async (id) => {
				if (closeTabBeforeReload) throw new Error('No tab with id');
				calls.reloadedTabIds.push(id);
			},
		},
		cookies: {
			getAll: async (details) => {
				calls.getAllDetails.push(details);
				if (cookiesFail) throw new Error('cookies permission unavailable');
				if (originAfterCookieWork) currentOrigin = originAfterCookieWork;
				if (cookieList) return cookieList;
				return [
					{ name: 'sess', hostOnly: true, domain: 'site-a.example', path: '/', secure: true },
					{ name: 'wordpress_logged_in_abc', hostOnly: true, domain: 'site-a.example', path: '/', secure: true },
					{ name: 'parent', hostOnly: false, domain: '.example', path: '/', secure: true },
				];
			},
			remove: async (details) => {
				calls.removeDetails.push(details);
				calls.removedCookies.push(details.name);
			},
		},
		scripting: {
			executeScript: async ({ target, func, args }) => {
				if (closeTabBeforeExecute) throw new Error('No tab with id: ' + target.tabId);
				// The injected function resolves location/storage as free
				// identifiers from the global object, so emulate the target
				// document by installing them on globalThis for the call.
				const result = withDocumentGlobals(
					{
						location: { origin: currentOrigin },
						localStorage: { clear: () => calls.localCleared++ },
						sessionStorage: { clear: () => calls.sessionCleared++ },
					},
					() => func(...(args || [])),
				);
				return [{ result }];
			},
		},
	};

	const windowStub = { close: () => { calls.windowClosed++; }, WPRest: null };
	const loader = new Function('chrome', 'window', 'navigator', `${actionsSrc}
return { runAction, hasLoginCookie: typeof hasWordPressLoginCookie === 'function' ? hasWordPressLoginCookie : null };`);
	const { runAction, hasLoginCookie } = loader(chrome, windowStub, { vendor: 'Test' });

	return { runAction, hasLoginCookie, calls, origin };
}

// The detection hook imports hasWordPressLoginCookie from actions.js. The hook
// tests strip imports and pass collaborators in, so they get the REAL helper,
// evaluated against that test's own chrome stub.
function loginCookieHelperFor(chrome) {
	return new Function(
		'chrome', 'window', 'navigator',
		`${actionsSrc}\nreturn hasWordPressLoginCookie;`,
	)(chrome, { close: () => {}, WPRest: null }, { vendor: 'Test' });
}

console.log('\n[24] clear-data — stable tab and origin');
{
	const { runAction, calls, origin } = makeHarness();
	await runAction('clear-data', { origin, url: `${origin}/` });
	assert(calls.localCleared === 1, 'localStorage cleared');
	assert(calls.sessionCleared === 1, 'sessionStorage cleared');
	assert(calls.reloadedTabIds.length === 1 && calls.reloadedTabIds[0] === 7,
		'captured tab reloaded');
	assert(calls.queries === 1, 'tab identity resolved once, before async work');
	assert(calls.removedCookies.length === 1 && calls.removedCookies[0] === 'sess',
		'host-only non-WP cookie removed; WP auth + parent-domain cookies kept');
}

console.log('\n[25] clear-data — tab navigated to another origin mid-flight');
{
	const { runAction, calls, origin } = makeHarness({
		originAfterCookieWork: 'https://victim-b.example',
	});
	await runAction('clear-data', { origin, url: `${origin}/` });
	assert(calls.localCleared === 0, 'localStorage NOT cleared on the new origin');
	assert(calls.sessionCleared === 0, 'sessionStorage NOT cleared on the new origin');
	assert(calls.reloadedTabIds.length === 0, 'navigated tab not reloaded');
}

console.log('\n[26] clear-data — tab closed before script injection');
{
	const { runAction, calls, origin } = makeHarness({ closeTabBeforeExecute: true });
	let rejected = false;
	try {
		await runAction('clear-data', { origin, url: `${origin}/` });
	} catch (_) {
		rejected = true;
	}
	assert(!rejected, 'resolves without an unhandled rejection');
	assert(calls.reloadedTabIds.length === 0, 'no reload attempted');
}

console.log('\n[27] clear-data — tab closed between clear and reload');
{
	const { runAction, calls, origin } = makeHarness({ closeTabBeforeReload: true });
	let rejected = false;
	try {
		await runAction('clear-data', { origin, url: `${origin}/` });
	} catch (_) {
		rejected = true;
	}
	assert(!rejected, 'reload failure is swallowed');
	assert(calls.localCleared === 1, 'storage was still cleared for the confirmed origin');
}

console.log('\n[28] clear-data — origin check lives inside the injected function');
{
	// The injected function itself must refuse the wrong origin even if
	// every popup-side check passed: invoke it directly with a mismatched
	// document origin and assert it declines to clear.
	const { calls, origin } = makeHarness();
	let injectedFunc = null;
	let injectedArgs = null;
	const chrome = {
		tabs: {
			query: async () => [{ id: 1, url: `${origin}/` }],
			reload: async () => {},
		},
		cookies: { getAll: async () => [], remove: async () => {} },
		scripting: {
			executeScript: async ({ func, args }) => {
				injectedFunc = func;
				injectedArgs = args;
				return [{ result: false }];
			},
		},
	};
	const loader = new Function('chrome', 'window', 'navigator', `${actionsSrc}\nreturn { runAction };`);
	const { runAction: run } = loader(chrome, { close: () => {}, WPRest: null }, { vendor: 'Test' });
	await run('clear-data', { origin, url: `${origin}/` });
	assert(typeof injectedFunc === 'function', 'a function is injected');
	assert(Array.isArray(injectedArgs) && injectedArgs[0] === origin,
		'expected origin is passed into the document');
	const cleared = withDocumentGlobals(
		{
			location: { origin: 'https://other.example' },
			localStorage: { clear: () => calls.localCleared++ },
			sessionStorage: { clear: () => calls.sessionCleared++ },
		},
		() => injectedFunc(origin),
	);
	assert(cleared === false, 'injected function refuses a mismatched document origin');
	assert(calls.localCleared === 0, 'and clears nothing');
}

console.log('\n[29] mobile-preview — delegates to the background instead of opening a window itself');
{
	const sent = [];
	let windowsCreated = 0;
	let closed = 0;
	const chrome = {
		runtime: { sendMessage: async (msg) => { sent.push(msg); } },
		// Present so a regression that calls it directly would be observable.
		windows: { create: async () => { windowsCreated++; return { id: 1 }; } },
	};
	const loader = new Function('chrome', 'window', 'navigator', `${actionsSrc}\nreturn { runAction };`);
	// navigator.vendor is Safari's here, so the popup should flag enforceSize.
	const { runAction } = loader(chrome, { close: () => { closed++; }, WPRest: null }, { vendor: 'Apple Computer, Inc.' });
	const url = 'https://make.wordpress.org/core/2026/05/22/post/';
	await runAction('mobile-preview', { url });
	assert(windowsCreated === 0, 'popup does not call chrome.windows.create directly');
	assert(sent.length === 1 && sent[0].type === 'OPEN_MOBILE_PREVIEW',
		'sends OPEN_MOBILE_PREVIEW to the background');
	assert(sent[0].url === url, 'forwards the target URL');
	assert(sent[0].enforceSize === true,
		'flags Safari (navigator.vendor) so the background re-asserts the window size');
	assert(closed === 1, 'popup closes after dispatching');
}

console.log('\n[43] synthesized targets from a subdirectory admin base (#88)');
{
	// Real WPRest so the visit-site same-origin guard is exercised, not stubbed.
	const restSrc = readFileSync(join(__dirname, '..', 'lib', 'rest.js'), 'utf8');
	const libCtx = {};
	new Function('globalThis', 'document', 'window', restSrc)(libCtx, undefined, undefined);

	const run = async (action, args) => {
		const targets = [];
		const chrome = {
			tabs: {
				update: async ({ url }) => { targets.push(url); },
				create: async ({ url }) => { targets.push(url); },
			},
			runtime: { sendMessage: async () => {} },
		};
		const loader = new Function('chrome', 'window', 'navigator', `${actionsSrc}\nreturn { runAction };`);
		const { runAction } = loader(chrome, { close: () => {}, WPRest: libCtx.WPRest }, { vendor: '' });
		await runAction(action, args);
		return targets[0] || null;
	};

	const base = {
		origin: 'https://www.example.com',
		baseUrl: 'https://www.example.com/en-us/research',
		url: 'https://www.example.com/en-us/research/wp-admin/index.php',
	};
	assert(await run('visit-site', base) === 'https://www.example.com/en-us/research/',
		'Visit Site target carries the full install base');
	assert(await run('admin', base) === 'https://www.example.com/en-us/research/wp-admin/',
		'WordPress Admin target carries the full install base');
	assert(await run('profile', base) === 'https://www.example.com/en-us/research/wp-admin/profile.php',
		'Profile target carries the full install base');
	assert(await run('login', base) === 'https://www.example.com/en-us/research/wp-login.php',
		'Log In target carries the full install base');
	assert(await run('visit-site', { ...base, visitUrl: 'https://www.example.com/' }) === 'https://www.example.com/',
		'validated Visit Site href (home_url) preferred over the synthesized base');
	assert(await run('visit-site', { ...base, visitUrl: 'https://evil.example/' }) === 'https://www.example.com/en-us/research/',
		'cross-origin Visit Site href rejected, base used');
	assert(await run('visit-site', { ...base, visitUrl: 'javascript:alert(1)' }) === 'https://www.example.com/en-us/research/',
		'non-http Visit Site href rejected, base used');
}

console.log('\n[44] cache-only fallback recovers the admin base from the tab pathname (#88)');
{
	// Models the orphaned-content-script scenario at the helper seam (an
	// already-open subdirectory wp-admin tab, messaging dead, cached
	// detection present, probe confirming the admin document): covers
	// adminBaseFromProbe's derivation contract with the REAL lib/detect.js
	// and the recovered base flowing into real target synthesis. The hook
	// orchestration around it (probe → guard → merge → push) is driven by
	// [46] below.
	const detectSrc = readFileSync(join(__dirname, '..', 'lib', 'detect.js'), 'utf8');
	const libCtx = {};
	new Function('globalThis', detectSrc)(libCtx);
	const adminBaseSrc = readFileSync(
		join(__dirname, '..', 'src', 'popup', 'lib', 'adminBase.js'),
		'utf8',
	).replace(/^export /gm, '');
	const { adminBaseFromProbe } = new Function('window', `${adminBaseSrc}\nreturn { adminBaseFromProbe };`)(
		{ WPDetect: libCtx.WPDetect },
	);

	const O = 'https://www.example.com';
	// Returns deriveBase's `{ baseUrl, evidence }` pair, not a bare string, so
	// the provenance travels with the value (#103).
	const probeBase = (...a) => adminBaseFromProbe(...a)?.baseUrl ?? null;
	assert(probeBase(O, '/en-us/research/wp-admin/edit.php', true) === `${O}/en-us/research`,
		'an open subdirectory wp-admin tab recovers its full install base');
	assert(adminBaseFromProbe(O, '/guides/wp-admin/security/', false) === null,
		'a public URL containing /wp-admin/ derives nothing without body.wp-admin');
	assert(probeBase(O, '/en-us/research///wp-admin/', true) === `${O}/en-us/research`,
		'trailing slash runs are trimmed');
	assert(probeBase(O, '/a%2Fb/wp-admin/', true) === O,
		'encoded slashes fail closed to the bare origin');
	assert(probeBase(O, '/wp-admin/index.php', true) === O,
		'a root install derives the bare origin');
	assert(adminBaseFromProbe(O, '/en-us/research/wp-admin/edit.php', undefined) === null,
		'an unconfirmed probe derives nothing');

	// The evidence rides along, so a root install reached only through this
	// fallback can still enter My Sites; a fail-closed derivation claims none.
	assert(adminBaseFromProbe(O, '/wp-admin/index.php', true).evidence === 'admin-path',
		'a recovered root base carries admin-path evidence (#103)');
	assert(adminBaseFromProbe(O, '/en-us/research/wp-admin/edit.php', true).evidence === 'admin-path',
		'a recovered subdirectory base carries admin-path evidence too');
	assert(adminBaseFromProbe(O, '/a%2Fb/wp-admin/', true).evidence === null,
		'an encoded-slash fail-close claims no evidence, so it mints no My Sites row');

	// The recovered base must flow into synthesized targets exactly like a
	// live-detected one — the user story from the report: reopening the
	// popup on that tab, Admin/Profile/Login retain /en-us/research.
	const derived = probeBase(O, '/en-us/research/wp-admin/edit.php', true);
	const restSrc = readFileSync(join(__dirname, '..', 'lib', 'rest.js'), 'utf8');
	const restCtx = {};
	new Function('globalThis', 'document', 'window', restSrc)(restCtx, undefined, undefined);
	const run = async (action, args) => {
		const targets = [];
		const chrome = {
			tabs: {
				update: async ({ url }) => { targets.push(url); },
				create: async ({ url }) => { targets.push(url); },
			},
			runtime: { sendMessage: async () => {} },
		};
		const loader = new Function('chrome', 'window', 'navigator', `${actionsSrc}\nreturn { runAction };`);
		const { runAction } = loader(chrome, { close: () => {}, WPRest: restCtx.WPRest }, { vendor: '' });
		await runAction(action, args);
		return targets[0] || null;
	};
	const args = { origin: O, baseUrl: derived, url: `${O}/en-us/research/wp-admin/edit.php` };
	assert(await run('admin', args) === `${O}/en-us/research/wp-admin/`,
		'Admin target from the recovered base retains /en-us/research');
	assert(await run('profile', args) === `${O}/en-us/research/wp-admin/profile.php`,
		'Profile target from the recovered base retains /en-us/research');
	assert(await run('login', args) === `${O}/en-us/research/wp-login.php`,
		'Log In target from the recovered base retains /en-us/research');
}

console.log('\n[45] probe reconciliation and navigation guard (#103 review hardening)');
{
	// Helper-seam coverage like [44]: reconcileProbeBase and probeMatchesTab
	// with the REAL lib/detect.js, and the extracted page probe against a real
	// DOM. The hook orchestration that wires them together is driven by [46].
	const detectSrc = readFileSync(join(__dirname, '..', 'lib', 'detect.js'), 'utf8');
	const libCtx = {};
	new Function('globalThis', detectSrc)(libCtx);
	const adminBaseSrc = readFileSync(
		join(__dirname, '..', 'src', 'popup', 'lib', 'adminBase.js'),
		'utf8',
	).replace(/^export /gm, '');
	const { reconcileProbeBase, probeMatchesTab } = new Function(
		'window',
		`${adminBaseSrc}\nreturn { reconcileProbeBase, probeMatchesTab };`,
	)({ WPDetect: libCtx.WPDetect });

	const O = 'https://www.example.com';

	// #88 cache-synthesized context: no base at all — adopt the derivation.
	let patch = reconcileProbeBase(null, undefined, O, '/wp-admin/index.php', true);
	assert(patch && patch.baseUrl === O && patch.evidence === 'admin-path',
		'a base-less context adopts the derived base and its evidence');

	// The 1.0.2 compat gap: an orphaned old content script reports the
	// bare-origin FALLBACK value with no evidence field at all. On an admin
	// tab the derivation agrees, so the evidence upgrades in place.
	patch = reconcileProbeBase(O, undefined, O, '/wp-admin/index.php', true);
	assert(patch && patch.baseUrl === O && patch.evidence === 'admin-path',
		'an old-shape bare-origin context gains admin-path evidence when the derivation agrees');
	patch = reconcileProbeBase(`${O}/siteA`, undefined, O, '/siteA/wp-admin/edit.php', true);
	assert(patch && patch.baseUrl === `${O}/siteA` && patch.evidence === 'admin-path',
		'an old-shape subdirectory base upgrades when the admin tab derives the same base');
	patch = reconcileProbeBase(`${O}/siteA/`, undefined, O, '/siteA/wp-admin/edit.php', true);
	assert(patch && patch.evidence === 'admin-path',
		'agreement is decided on canonical form — a trailing slash does not block the upgrade');

	// Never replace a base the derivation disagrees with, and never touch an
	// evidenced one.
	assert(reconcileProbeBase(`${O}/siteA`, undefined, O, '/wp-admin/index.php', true) === null,
		'a disagreeing derivation leaves the stored base untouched and unevidenced');
	assert(reconcileProbeBase(O, 'rest', O, '/wp-admin/index.php', true) === null,
		'an already-evidenced context is never rewritten');
	assert(reconcileProbeBase(`${O}/siteA`, undefined, O, '/siteA/hello-world/', true) === null,
		'a non-admin pathname derives nothing to reconcile');
	assert(reconcileProbeBase(null, undefined, O, '/wp-admin/index.php', false) === null,
		'an unconfirmed probe still contributes nothing');

	// Navigation guard: the probe's document must be the tab the popup
	// captured — same origin, pathname, AND query. Only the fragment is
	// ignored: a query change loads a different document in wp-admin
	// (post.php?post=1 and post.php?post=2 are different edit screens).
	assert(probeMatchesTab(`${O}/wp-admin/edit.php`, `${O}/wp-admin/edit.php`) === true,
		'identical document and tab URLs match');
	assert(probeMatchesTab(`${O}/wp-admin/post.php?post=1&action=edit#slug`, `${O}/wp-admin/post.php?post=1&action=edit`) === true,
		'a fragment difference is the same document');
	assert(probeMatchesTab(`${O}/wp-admin/post.php?post=2&action=edit`, `${O}/wp-admin/post.php?post=1&action=edit`) === false,
		'a query change is a different document');
	assert(probeMatchesTab(`${O}/siteB/wp-admin/`, `${O}/siteA/wp-admin/`) === false,
		'a different pathname is a navigated tab');
	assert(probeMatchesTab(`https://other.example/wp-admin/`, `${O}/wp-admin/`) === false,
		'a different origin is a navigated tab');
	assert(probeMatchesTab(null, `${O}/wp-admin/`) === false
		&& probeMatchesTab('not a url', `${O}/wp-admin/`) === false,
		'a missing or unparsable probe URL never matches');

	// The extracted page probe itself: reports its own document URL, and only
	// calls a document an admin screen when body.wp-admin AND #wpwrap are both
	// present (both printed by wp-admin/admin-header.php on every core admin
	// screen; a body class alone is spoofable by any theme).
	const probeSrc = readFileSync(
		join(__dirname, '..', 'src', 'popup', 'lib', 'pageProbe.js'),
		'utf8',
	).replace(/^export /gm, '');
	const loadProbe = (dom) => new Function(
		'document', 'location', `${probeSrc}\nreturn probePageState;`,
	)(dom.window.document, dom.window.location);

	const adminDom = new JSDOM(
		'<html><body class="wp-admin wp-core-ui"><div id="wpwrap">'
		+ '<div id="wpadminbar"></div></div></body></html>',
		{ url: `${O}/wp-admin/index.php` },
	);
	const adminState = await loadProbe(adminDom)();
	assert(adminState.href === `${O}/wp-admin/index.php`,
		'the probe reports its own document URL');
	assert(adminState.bodyAdmin === true, 'body.wp-admin plus #wpwrap is an admin document');
	assert(adminState.hasAdminBar === true, 'the admin bar is seen inside #wpwrap');

	const spoofDom = new JSDOM(
		'<html><body class="wp-admin logged-in"><p>front end</p></body></html>',
		{ url: `${O}/press/wp-admin/tour/` },
	);
	const spoofState = await loadProbe(spoofDom)();
	assert(spoofState.href === `${O}/press/wp-admin/tour/`,
		'the no-admin-bar branch reports the document URL too');
	assert(spoofState.bodyAdmin === false,
		'body.wp-admin without #wpwrap is not an admin document');
}

console.log('\n[46] useDetection orchestration: probe confirmation gates the pushes');
{
	// Drives the REAL hook: imports stripped, react and chrome stubbed, the
	// probe function executed against a real DOM — then asserts the decision
	// that matters at this seam: does the popup push a resolution, and does
	// it attempt the credentialed fresh fetch? Fail closed everywhere: only
	// a probe that ran AND reported the captured tab's own document may feed
	// a push; a missing, failed, or navigated probe pushes nothing.
	const hookSrc = readFileSync(
		join(__dirname, '..', 'src', 'popup', 'hooks', 'useDetection.js'),
		'utf8',
	).replace(/^import .*$/gm, '').replace(/^export /gm, '');
	const detectSrc46 = readFileSync(join(__dirname, '..', 'lib', 'detect.js'), 'utf8');
	const libCtx46 = {};
	new Function('globalThis', detectSrc46)(libCtx46);
	const adminBaseSrc46 = readFileSync(
		join(__dirname, '..', 'src', 'popup', 'lib', 'adminBase.js'),
		'utf8',
	).replace(/^export /gm, '');
	const helpers46 = new Function(
		'window',
		`${adminBaseSrc46}\nreturn { reconcileProbeBase, probeMatchesTab };`,
	)({ WPDetect: libCtx46.WPDetect });
	const probeSrc46 = readFileSync(
		join(__dirname, '..', 'src', 'popup', 'lib', 'pageProbe.js'),
		'utf8',
	).replace(/^export /gm, '');

	const TAB = 'https://www.example.com/wp-admin/post.php?post=1&action=edit';

	const run = async ({ docUrl, probeThrows = false, adminBar = true, cookieStoreId }) => {
		const dom = new JSDOM(
			'<html><body class="wp-admin wp-core-ui"><div id="wpwrap">'
			+ (adminBar ? '<div id="wpadminbar"></div>' : '') + '</div></body></html>',
			{ url: docUrl },
		);
		const probePageState = new Function(
			'document', 'location', `${probeSrc46}\nreturn probePageState;`,
		)(dom.window.document, dom.window.location);
		const tabMsgs = [];
		const pushes = [];
		const cookieCalls = [];
		const chrome = {
			tabs: {
				query: async () => [{ id: 7, url: TAB, ...(cookieStoreId ? { cookieStoreId } : {}) }],
				sendMessage: async (id, msg) => { tabMsgs.push(msg.type); return null; },
			},
			runtime: {
				sendMessage: async (msg) => {
					if (msg.type === 'GET_CACHED_DETECTION') {
						return { isWordPress: true, confidence: 50, signals: ['wp-asset-path'], host: null };
					}
					pushes.push(msg);
				},
			},
			scripting: {
				executeScript: async ({ func }) => {
					if (probeThrows) throw new Error('injection unavailable');
					// Execute the serialized probe in the jsdom document, the
					// way the browser would in the page.
					const res = await new Function(
						'document', 'location', `return (${func})();`,
					)(dom.window.document, dom.window.location);
					return [{ result: res }];
				},
			},
			cookies: {
				getAll: async (details) => {
					cookieCalls.push(details);
					return [{ name: 'wordpress_logged_in_abc' }];
				},
			},
		};
		const states = [];
		const useState = (init) => [init, (s) => states.push(s)];
		const useEffect = (fn) => { fn(); };
		const useDetection = new Function(
			'chrome', 'useState', 'useEffect',
			'reconcileProbeBase', 'probeMatchesTab', 'probePageState',
			'hasWordPressLoginCookie', 'console',
			`${hookSrc}\nreturn useDetection;`,
		)(
			chrome, useState, useEffect,
			helpers46.reconcileProbeBase, helpers46.probeMatchesTab, probePageState,
			loginCookieHelperFor(chrome), { error: () => {} },
		);
		// Test harness: the evaluated hook runs against the stubbed
		// useState/useEffect above, entirely outside React, so the rule's
		// component-context requirement cannot apply to this call.
		// eslint-disable-next-line react-hooks/rules-of-hooks
		useDetection();
		for (let i = 0; i < 30 && !states.length; i++) {
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		await new Promise((resolve) => setTimeout(resolve, 30));
		return { tabMsgs, pushes, states, cookieCalls };
	};

	// Confirmed probe: the resolution is pushed, carrying the base and
	// evidence the probe recovered from the tab's own admin document
	// (the #88 cache-synthesized context has neither on its own).
	const ok = await run({ docUrl: TAB });
	assert(ok.pushes.length >= 1 && ok.pushes[0].type === 'POPUP_DETECTION_RESOLVED',
		'a confirmed probe pushes the resolution');
	assert(ok.pushes[0].baseUrl === 'https://www.example.com'
		&& ok.pushes[0].baseUrlEvidence === 'admin-path',
		'the push carries the probe-recovered base and its evidence');

	// Navigated probe — the query differs, which in wp-admin is a different
	// document (another post's edit screen): nothing may be pushed, and the
	// credentialed fresh fetch must not run either.
	const nav = await run({ docUrl: 'https://www.example.com/wp-admin/post.php?post=2&action=edit' });
	assert(nav.pushes.length === 0, 'a navigated tab pushes no resolution');
	assert(!nav.tabMsgs.includes('GET_FRESH_DETECTION'),
		'a navigated tab skips the credentialed fresh fetch');

	// Missing/failed probe: without positive confirmation that the document
	// matches the captured tab, fail closed the same way.
	const broken = await run({ docUrl: TAB, probeThrows: true });
	assert(broken.pushes.length === 0, 'a failed probe pushes no resolution');
	assert(!broken.tabMsgs.includes('GET_FRESH_DETECTION'),
		'a failed probe skips the credentialed fresh fetch');
	assert(broken.states.some((s) => s.status === 'detected'),
		'the popup still renders from captured data when the probe fails');

	// Sign-in cookie lookup and cookie stores. The page shows no admin bar,
	// so the hook falls back to the cookie lookup. In a Firefox container tab
	// that lookup must read the tab's own store. This reads the hook's ACTUAL
	// cookies.getAll call: an unscoped lookup in the hook fails it, whatever
	// the helper in actions.js does.
	const ct = await run({ docUrl: TAB, adminBar: false, cookieStoreId: 'firefox-container-1' });
	assert(ct.cookieCalls.length === 1 && ct.cookieCalls[0].url === TAB
		&& ct.cookieCalls[0].storeId === 'firefox-container-1',
		'the hook\'s sign-in cookie lookup reads the container tab\'s own store');
	assert(ct.states.some((s) => s.status === 'detected' && s.result?.detection?.context?.isLoggedIn === true),
		'a login cookie in that store shows the popup as signed in');
	const noStore = await run({ docUrl: TAB, adminBar: false });
	assert(noStore.cookieCalls.length === 1 && noStore.cookieCalls[0].url === TAB
		&& !('storeId' in noStore.cookieCalls[0]),
		'a tab that names no store gets the lookup without a storeId');
}

console.log('\n[47] a stale negative cache does not shortcut the live poll (#101)');
{
	// The #101 operational shape: an origin cached as not-WordPress while it
	// was hardened; the signals came back, but at popup-open the content
	// script is not answering yet (slow inject, or orphaned by an update and
	// the tab since reloaded mid-resolve). The popup must poll for the live
	// answer instead of trusting the stale negative — the content script is
	// authoritative in both directions.
	const hookSrc = readFileSync(
		join(__dirname, '..', 'src', 'popup', 'hooks', 'useDetection.js'),
		'utf8',
	).replace(/^import .*$/gm, '').replace(/^export /gm, '');
	const detectSrc47 = readFileSync(join(__dirname, '..', 'lib', 'detect.js'), 'utf8');
	const libCtx47 = {};
	new Function('globalThis', detectSrc47)(libCtx47);
	const adminBaseSrc47 = readFileSync(
		join(__dirname, '..', 'src', 'popup', 'lib', 'adminBase.js'),
		'utf8',
	).replace(/^export /gm, '');
	const helpers47 = new Function(
		'window',
		`${adminBaseSrc47}\nreturn { reconcileProbeBase, probeMatchesTab };`,
	)({ WPDetect: libCtx47.WPDetect });
	const probeSrc47 = readFileSync(
		join(__dirname, '..', 'src', 'popup', 'lib', 'pageProbe.js'),
		'utf8',
	).replace(/^export /gm, '');

	const TAB = 'https://www.example.com/';
	const dom = new JSDOM('<html><head></head><body class="home"></body></html>', { url: TAB });
	const probePageState = new Function(
		'document', 'location', `${probeSrc47}\nreturn probePageState;`,
	)(dom.window.document, dom.window.location);

	let liveCalls = 0;
	const states = [];
	const pushes = [];
	const liveAnswer = {
		url: TAB,
		origin: 'https://www.example.com',
		pathname: '/',
		detection: {
			isWordPress: true,
			confidence: 60,
			signals: ['rest-api-link'],
			context: {
				isLoggedIn: false, baseUrl: 'https://www.example.com',
				baseUrlEvidence: null, restApiRoot: 'https://www.example.com/wp-json/',
			},
		},
	};
	const chrome = {
		tabs: {
			query: async () => [{ id: 7, url: TAB }],
			sendMessage: async (id, msg) => {
				if (msg.type === 'GET_LIVE_DETECTION') {
					liveCalls++;
					if (liveCalls < 3) throw new Error('content script not ready');
					return liveAnswer;
				}
				return null;
			},
		},
		runtime: {
			sendMessage: async (msg) => {
				if (msg.type === 'GET_CACHED_DETECTION') {
					// The stale negative, cached while the site was hardened.
					return { isWordPress: false, confidence: 0, signals: [], host: null };
				}
				pushes.push(msg);
			},
		},
		scripting: {
			executeScript: async ({ func }) => {
				const res = await new Function(
					'document', 'location', `return (${func})();`,
				)(dom.window.document, dom.window.location);
				return [{ result: res }];
			},
		},
		cookies: { getAll: async () => [] },
	};
	const useState = (init) => [init, (s) => states.push(s)];
	const useEffect = (fn) => { fn(); };
	const useDetection = new Function(
		'chrome', 'useState', 'useEffect',
		'reconcileProbeBase', 'probeMatchesTab', 'probePageState',
			'hasWordPressLoginCookie', 'console',
		`${hookSrc}\nreturn useDetection;`,
	)(
		chrome, useState, useEffect,
		helpers47.reconcileProbeBase, helpers47.probeMatchesTab, probePageState,
		loginCookieHelperFor(chrome), { error: () => {} },
	);
	// Test harness: the evaluated hook runs against the stubbed
	// useState/useEffect above, entirely outside React, so the rule's
	// component-context requirement cannot apply to this call.
	// eslint-disable-next-line react-hooks/rules-of-hooks
	useDetection();
	for (let i = 0; i < 40 && !states.length; i++) {
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	await new Promise((resolve) => setTimeout(resolve, 50));

	assert(liveCalls >= 3,
		'a failed first ask with only a negative cache polls the content script');
	assert(states.some((s) => s.status === 'detected'),
		'the late live answer resolves the popup to detected');
	assert(!states.some((s) => s.status === 'not-wordpress'),
		'the stale negative is never presented as the answer');
}

console.log('\n[48] the poll change stays bounded and scoped');
{
	// Guards pinning what the #101 poll change must NOT alter: a live
	// negative answer concludes immediately, unsupported schemes never
	// message at all, and a fully silent content script costs exactly the
	// bounded poll budget before the stale negative is trusted.
	const hookSrc = readFileSync(
		join(__dirname, '..', 'src', 'popup', 'hooks', 'useDetection.js'),
		'utf8',
	).replace(/^import .*$/gm, '').replace(/^export /gm, '');
	const detectSrc48 = readFileSync(join(__dirname, '..', 'lib', 'detect.js'), 'utf8');
	const libCtx48 = {};
	new Function('globalThis', detectSrc48)(libCtx48);
	const adminBaseSrc48 = readFileSync(
		join(__dirname, '..', 'src', 'popup', 'lib', 'adminBase.js'),
		'utf8',
	).replace(/^export /gm, '');
	const helpers48 = new Function(
		'window',
		`${adminBaseSrc48}\nreturn { reconcileProbeBase, probeMatchesTab };`,
	)({ WPDetect: libCtx48.WPDetect });
	const probeSrc48 = readFileSync(
		join(__dirname, '..', 'src', 'popup', 'lib', 'pageProbe.js'),
		'utf8',
	).replace(/^export /gm, '');

	const run = async ({ tabUrl, liveBehavior, cached }) => {
		const dom = new JSDOM('<html><body class="home"></body></html>',
			{ url: tabUrl.startsWith('http') ? tabUrl : 'https://www.example.com/' });
		const probePageState = new Function(
			'document', 'location', `${probeSrc48}\nreturn probePageState;`,
		)(dom.window.document, dom.window.location);
		const counts = { live: 0, runtime: 0 };
		const states = [];
		const chrome = {
			tabs: {
				query: async () => [{ id: 7, url: tabUrl }],
				sendMessage: async (id, msg) => {
					if (msg.type === 'GET_LIVE_DETECTION') {
						counts.live++;
						return liveBehavior();
					}
					return null;
				},
			},
			runtime: {
				sendMessage: async (msg) => {
					counts.runtime++;
					if (msg.type === 'GET_CACHED_DETECTION') return cached;
					return undefined;
				},
			},
			scripting: {
				executeScript: async ({ func }) => {
					const res = await new Function(
						'document', 'location', `return (${func})();`,
					)(dom.window.document, dom.window.location);
					return [{ result: res }];
				},
			},
			cookies: { getAll: async () => [] },
		};
		const useState = (init) => [init, (s) => states.push(s)];
		const useEffect = (fn) => { fn(); };
		const useDetection = new Function(
			'chrome', 'useState', 'useEffect',
			'reconcileProbeBase', 'probeMatchesTab', 'probePageState',
			'hasWordPressLoginCookie', 'console',
			`${hookSrc}\nreturn useDetection;`,
		)(
			chrome, useState, useEffect,
			helpers48.reconcileProbeBase, helpers48.probeMatchesTab, probePageState,
			loginCookieHelperFor(chrome), { error: () => {} },
		);
		// Test harness: stubbed react, outside any component.
		// eslint-disable-next-line react-hooks/rules-of-hooks
		useDetection();
		for (let i = 0; i < 30 && !states.length; i++) {
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		return { counts, states };
	};

	// A live NEGATIVE answer is authoritative: no polling, immediate answer.
	const liveNeg = await run({
		tabUrl: 'https://www.example.com/',
		cached: { isWordPress: false, confidence: 0, signals: [], host: null },
		liveBehavior: () => ({
			url: 'https://www.example.com/', origin: 'https://www.example.com', pathname: '/',
			detection: { isWordPress: false, confidence: 0, signals: [], context: {} },
		}),
	});
	assert(liveNeg.counts.live === 1 && liveNeg.states.some((s) => s.status === 'not-wordpress'),
		'a live negative answer concludes on the first ask, no polling');

	// Unsupported schemes short-circuit before any messaging.
	for (const tabUrl of ['chrome-extension://abcdefg/popup.html', 'file:///Users/x/page.html']) {
		const unsupported = await run({
			tabUrl, cached: null, liveBehavior: () => { throw new Error('unreachable'); },
		});
		assert(unsupported.counts.live === 0 && unsupported.counts.runtime === 0
			&& unsupported.states.some((s) => s.status === 'unsupported'),
			`${new URL(tabUrl).protocol} tabs resolve unsupported without messaging`);
	}

	// A silent content script costs exactly the bounded budget (one initial
	// ask plus six poll attempts), then the stale negative stands.
	const silent = await run({
		tabUrl: 'https://www.example.com/',
		cached: { isWordPress: false, confidence: 0, signals: [], host: null },
		liveBehavior: () => { throw new Error('never answers'); },
	});
	assert(silent.counts.live === 7,
		'a silent content script gets one ask plus six bounded poll attempts');
	assert(silent.states.some((s) => s.status === 'not-wordpress'),
		'after the bounded poll the stale negative is presented');
}

console.log('\n[49] the profile.php nonce probe refuses a nonce scraped from a cross-origin redirect (security)');
{
	// resolveNonceForTab falls back to fetching wp-admin/profile.php when the
	// live page exposes no nonce. That credentialed fetch follows redirects, so
	// an attacker tab can 302 it to a victim install where the user is signed
	// in and the returned page carries the victim's real REST nonce. The popup
	// would then hand that foreign-origin nonce to the content script on the
	// attacker's own tab, which forwards it as X-WP-Nonce to the attacker's
	// origin. The fix refuses to read a nonce out of a response whose final URL
	// left the origin we probed. Driven through the real requestSiteInfo so the
	// forwarded nonce is observable on the GET_SITE_INFO message.
	const NONCE_HTML = '<script>var wpApiSettings = {"nonce":"deadbeefcafe"};</script>';

	// Fresh loader per scenario so the module-scoped nonce cache never bleeds.
	const forwardedNonce = async ({ base, tabUrl, responseUrl, body = NONCE_HTML }) => {
		let sentNonce;
		const chrome = {
			tabs: {
				query: async () => [{ id: 7, url: tabUrl }],
				sendMessage: async (_tabId, msg) => { sentNonce = msg.nonce; return {}; },
			},
			scripting: {
				// No MAIN-world nonce on the attacker page → forces the fallback.
				executeScript: async () => [{ result: null }],
			},
		};
		const fetchStub = async () => ({ ok: true, url: responseUrl, body: null, text: async () => body });
		const loader = new Function(
			'chrome', 'window', 'navigator', 'fetch',
			`${actionsSrc}\nreturn { requestSiteInfo };`,
		);
		// window.WPRest null → the self-contained regex scan runs (no DOMParser).
		const { requestSiteInfo } = loader(chrome, { close: () => {}, WPRest: null }, { vendor: '' }, fetchStub);
		await requestSiteInfo(base);
		return sentNonce;
	};

	const attacker = 'https://attacker.example';

	// The attack: attacker tab, profile.php probe 302'd to a victim origin.
	const leaked = await forwardedNonce({
		base: attacker,
		tabUrl: `${attacker}/`,
		responseUrl: 'https://victim.example/wp-admin/profile.php',
	});
	assert(leaked === null,
		'a nonce scraped from a cross-origin redirected response is not forwarded');

	// Positive control: a genuine same-origin probe still yields its nonce, so
	// the gate is not just blanket-refusing the fallback.
	const sameOrigin = await forwardedNonce({
		base: attacker,
		tabUrl: `${attacker}/`,
		responseUrl: `${attacker}/wp-admin/profile.php`,
	});
	assert(sameOrigin === 'deadbeefcafe',
		'a same-origin profile.php response still yields its nonce');

	// A logged-out same-origin admin→login redirect is legitimate: it stays on
	// the origin and simply carries no nonce (origin-only matching, no throw).
	const loggedOut = await forwardedNonce({
		base: attacker,
		tabUrl: `${attacker}/`,
		responseUrl: `${attacker}/wp-login.php?redirect_to=%2Fwp-admin%2Fprofile.php`,
		body: '<html><body>Log In</body></html>',
	});
	assert(loggedOut === null,
		'a same-origin admin→login redirect yields no nonce and does not throw');
}

console.log('\n[50] a resolved nonce is tagged with its source origin across a tab navigation (security)');
{
	// Navigation race: the popup captures the victim tab, harvests the victim's
	// nonce from a (deferred) profile.php response, and the tab navigates to an
	// attacker document before the popup messages back. The popup must tag the
	// nonce with its true source origin so the receiving document can reject it
	// (that receiver check lives in content.js and is covered there); the popup
	// itself does not re-decide, since only the receiver knows its live origin.
	const VICTIM = 'https://victim.example';

	let msg;
	let navigatedDuringFetch = false;
	const chrome = {
		tabs: {
			query: async () => [{ id: 7, url: `${VICTIM}/` }],
			sendMessage: async (_id, m) => { msg = m; return {}; },
		},
		scripting: {
			// Victim page exposes no MAIN-world nonce → forces the profile.php path.
			executeScript: async () => [{ result: null }],
		},
	};
	const fetchStub = async () => {
		navigatedDuringFetch = true; // the tab moves to the attacker doc, in flight
		await Promise.resolve();     // the profile.php response resolves a tick later
		return {
			ok: true,
			url: `${VICTIM}/wp-admin/profile.php`,
			body: null,
			text: async () => '<script>var wpApiSettings = {"nonce":"cafe1234"};</script>',
		};
	};
	const loader = new Function(
		'chrome', 'window', 'navigator', 'fetch',
		`${actionsSrc}\nreturn { requestSiteInfo };`,
	);
	const { requestSiteInfo } = loader(chrome, { close: () => {}, WPRest: null }, { vendor: '' }, fetchStub);
	await requestSiteInfo(VICTIM);

	assert(navigatedDuringFetch, 'the nonce fetch was in flight during the simulated navigation');
	assert(msg && msg.type === 'GET_SITE_INFO' && msg.nonce === 'cafe1234',
		'the popup harvested the victim nonce from the victim origin');
	assert(msg.nonceOrigin === VICTIM,
		'the nonce carries its source origin so a navigated receiver can reject it');
}

console.log('\n[53] random-post — ?random=1 off the install base, current tab or a new one (#129)');
{
	const run = async (args) => {
		const calls = [];
		let closed = 0;
		const chrome = {
			tabs: {
				update: async ({ url }) => { calls.push({ via: 'update', url }); },
				create: async ({ url }) => { calls.push({ via: 'create', url }); },
			},
			runtime: { sendMessage: async () => {} },
		};
		const libCtx53 = {};
		new Function('globalThis', readFileSync(join(__dirname, '..', 'lib', 'my-sites.js'), 'utf8'))(libCtx53);
		const loader = new Function('chrome', 'window', 'navigator', `${actionsSrc}\nreturn { runAction, randomPostUrl };`);
		const { runAction, randomPostUrl } = loader(
			chrome, { close: () => { closed++; }, WPRest: null, WPMySites: libCtx53.WPMySites }, { vendor: '' },
		);
		await runAction('random-post', args);
		return { calls, closed, randomPostUrl };
	};

	let r = await run({ origin: 'https://example.com', url: 'https://example.com/about/' });
	assert(r.calls.length === 1 && r.calls[0].url === 'https://example.com/?random=1',
		'root install: navigates to /?random=1');
	assert(r.calls[0].via === 'update' && r.closed === 1, 'plain click reuses the current tab and closes the popup');

	r = await run({
		origin: 'https://www.example.com',
		baseUrl: 'https://www.example.com/en-us/research',
		url: 'https://www.example.com/en-us/research/about/',
		newTab: true,
	});
	assert(r.calls[0].url === 'https://www.example.com/en-us/research/?random=1',
		'subdirectory install: the target carries the full install base');
	assert(r.calls[0].via === 'create', 'new-tab intent opens a new tab');

	assert(r.randomPostUrl('https://example.com/blog') === 'https://example.com/blog/?random=1',
		'randomPostUrl builds the same target from an install base');

	// The row looks its answer up under the canonical base (see [55]), so the
	// click must open that same base. A base spelled with a trailing slash
	// opens /news/?random=1, never /news//?random=1, in both click paths.
	r = await run({ origin: 'https://example.org', baseUrl: 'https://example.org/news/', url: 'https://example.org/news/hello/' });
	assert(r.calls[0].via === 'update' && r.calls[0].url === 'https://example.org/news/?random=1',
		'trailing-slash base, current tab: opens the canonical base');
	r = await run({ origin: 'https://example.org', baseUrl: 'https://example.org/news/', url: 'https://example.org/news/hello/', newTab: true });
	assert(r.calls[0].via === 'create' && r.calls[0].url === 'https://example.org/news/?random=1',
		'trailing-slash base, new tab: opens the canonical base');
	// A base that is not on the page's origin is never a link target.
	r = await run({ origin: 'https://example.org', baseUrl: 'https://elsewhere.example/news', url: 'https://example.org/' });
	assert(r.calls[0].url === 'https://example.org/?random=1', 'cross-origin base: the link stays on the page\'s origin');
}

console.log('\n[55] random-post — the row needs this install\'s support, loaded prefs, and the options-page setting (#129)');
{
	const mySitesSrc55 = readFileSync(join(__dirname, '..', 'lib', 'my-sites.js'), 'utf8');
	const libCtx55 = {};
	new Function('globalThis', mySitesSrc55)(libCtx55);
	const loader = new Function('chrome', 'window', 'navigator', `${actionsSrc}\nreturn { showRandomPost };`);
	const { showRandomPost } = loader({}, { WPRest: null, WPMySites: libCtx55.WPMySites }, { vendor: '' });
	const ORIGIN = 'https://example.org';
	const NEWS = `${ORIGIN}/news`;
	// The background's answers for one origin, shaped like wordpress.org: the
	// root install does not redirect, the install under /news does.
	const ANSWERS = { [ORIGIN]: { supported: false, checkedAt: 1 }, [NEWS]: { supported: true, checkedAt: 1 } };
	const ON = { randomPostEnabled: true };
	const OFF = { randomPostEnabled: false };
	const show = (baseUrl, { prefs = ON, ready = true, answers = ANSWERS } = {}) =>
		showRandomPost(answers, ORIGIN, baseUrl, prefs, ready);

	assert(show(NEWS) === true, 'supported install, setting on: row shows');
	assert(show(NEWS, { prefs: {} }) === true, 'supported install, setting never stored: on by default');
	assert(show(NEWS, { prefs: OFF }) === false, 'supported install, setting off: row hidden');
	// Before the stored prefs are read the hook reports its defaults (on), so
	// the row waits: a user who turned it off must never see it flash in.
	assert(show(NEWS, { ready: false }) === false, 'prefs not read yet: row waits');

	// The answer belongs to the install the row would link to, not the origin.
	assert(show(ORIGIN) === false, 'unsupported install on the same origin: row hidden');
	assert(show(`${ORIGIN}/shop`) === false, 'install with no answer yet: row hidden');
	assert(show(`${NEWS}/`) === true, 'trailing-slash spelling of the base finds the same answer');
	assert(show(null) === false, 'page with no base: the origin\'s own answer is used');
	assert(show(null, { answers: { [ORIGIN]: { supported: true, checkedAt: 1 } } }) === true,
		'page with no base on a supported root install: row shows');
	assert(show('https://elsewhere.example/news') === false, 'a base on another origin never borrows an answer');
	assert(show(NEWS, { answers: null }) === false && show(NEWS, { answers: {} }) === false,
		'no answers stored: row hidden');
}

console.log('\n[62] clear-data — a Firefox container tab uses its own cookie store');
{
	// Firefox gives each container tab its own cookie store and names it on
	// the tab. A cookies call that names no store reads the default store, so
	// the action cleared the same site's cookies in the wrong session.
	const { runAction, calls, origin } = makeHarness({ cookieStoreId: 'firefox-container-1' });
	await runAction('clear-data', { origin, url: `${origin}/` });
	assert(calls.getAllDetails.length === 1 && calls.getAllDetails[0].storeId === 'firefox-container-1',
		'cookies are listed from the tab\'s own store');
	assert(calls.removeDetails.length === 1 && calls.removeDetails[0].storeId === 'firefox-container-1',
		'the cookie is removed from the tab\'s own store');
	assert(calls.removedCookies.length === 1 && calls.removedCookies[0] === 'sess',
		'the same cookies are removed as in an ordinary tab');
}
{
	// A tab that names no cookie store (Chrome). The calls must stay as they
	// were: no storeId key at all.
	const { runAction, calls, origin } = makeHarness();
	await runAction('clear-data', { origin, url: `${origin}/` });
	assert(calls.getAllDetails.length === 1 && !('storeId' in calls.getAllDetails[0]),
		'no store is named when the tab names none (listing)');
	assert(calls.removeDetails.length === 1 && !('storeId' in calls.removeDetails[0]),
		'no store is named when the tab names none (removal)');
}

console.log('\n[63] login cookie check — reads the tab\'s own cookie store');
{
	const url = 'https://site-a.example/';
	const { hasLoginCookie, calls } = makeHarness();
	assert(typeof hasLoginCookie === 'function', 'hasWordPressLoginCookie is defined');
	if (typeof hasLoginCookie === 'function') {
		assert(await hasLoginCookie({ id: 7, url, cookieStoreId: 'firefox-container-1' }) === true,
			'a wordpress_logged_in_ cookie counts as signed in');
		assert(calls.getAllDetails[0].url === url && calls.getAllDetails[0].storeId === 'firefox-container-1',
			'the container tab\'s own store is read');
		await hasLoginCookie({ id: 7, url });
		assert(calls.getAllDetails[1].url === url && !('storeId' in calls.getAllDetails[1]),
			'no store is named when the tab names none');

		const other = makeHarness({ cookieList: [{ name: 'sess' }, { name: 'wp-settings-1' }] });
		assert(await other.hasLoginCookie({ id: 7, url }) === false, 'other cookies do not count as signed in');
		const failing = makeHarness({ cookiesFail: true });
		assert(await failing.hasLoginCookie({ id: 7, url }) === false, 'a failed cookies call reads as not signed in');
	}
}

console.log('\n[64] clear-data — no tab to act on: nothing is cleared');
{
	// The active tab can be gone when the action runs, for example a
	// container tab closed after the confirmation. With no tab there is no
	// cookie store to name, and an unscoped cookies call would clear the same
	// site's cookies in the default store. Nothing may be touched.
	const cases = [
		['no tab', []],
		['a tab with no id', [{ url: 'https://site-a.example/', cookieStoreId: 'firefox-container-1' }]],
	];
	for (const [label, queryResult] of cases) {
		const { runAction, calls, origin } = makeHarness({ queryResult });
		let threw = false;
		try {
			await runAction('clear-data', { origin, url: `${origin}/` });
		} catch (_) {
			threw = true;
		}
		assert(!threw, `${label}: the action settles without throwing`);
		assert(calls.getAllDetails.length === 0, `${label}: no cookie is listed`);
		assert(calls.removeDetails.length === 0, `${label}: no cookie is removed`);
		assert(calls.localCleared === 0 && calls.sessionCleared === 0 && calls.reloadedTabIds.length === 0,
			`${label}: no storage is cleared and no tab reloads`);
		assert(calls.windowClosed === 1, `${label}: the popup still closes`);
	}
}
{
	// A real tab that names no cookie store keeps the existing behavior.
	const { runAction, calls, origin } = makeHarness();
	await runAction('clear-data', { origin, url: `${origin}/` });
	assert(calls.getAllDetails.length === 1 && calls.removedCookies.length === 1 && calls.windowClosed === 1,
		'a real tab with no cookie store still clears as before');
}

console.log(`\n${failures === 0 ? 'Popup action tests passed.' : failures + ' failure(s).'}`);
process.exit(failures === 0 ? 0 : 1);
