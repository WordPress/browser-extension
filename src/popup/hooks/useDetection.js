import { useEffect, useState } from 'react';
import { reconcileProbeBase, probeMatchesTab } from '../lib/adminBase';
import { probePageState } from '../lib/pageProbe';

// Poll the content script for live detection until it answers or a short
// budget elapses. Content scripts inject at document_idle, so a popup opened
// mid-load can beat the content script and get no response. The caller
// reaches here when the cache holds no POSITIVE entry — a genuine first
// visit, or a stale negative recorded before a site's signals were restored
// (#101) — so without this a still-silent content script reads as a
// definitive "Not a WordPress site". ~1.2s ceiling (6 × 200ms); the content
// script normally injects within a few hundred ms and answers authoritatively
// (WordPress or not) as soon as it does.
async function probeLiveDetection(tabId, isCancelled) {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 200));
		if (isCancelled()) return null;
		try {
			const res = await chrome.tabs.sendMessage(tabId, { type: 'GET_LIVE_DETECTION' });
			if (res) return res;
		} catch (_) {
			/* content script still not injected — keep waiting */
		}
	}
	return null;
}

/**
 * Resolves the popup's view state from the active tab:
 *   1. Ask the content script for live detection (freshest context).
 *   2. Always fetch cached entry from the background (it carries host info,
 *      which the content script doesn't have).
 *   3. Reconcile — live takes priority; cached fills in the gaps.
 */
export function useDetection() {
	const [state, setState] = useState({ status: 'loading' });

	useEffect(() => {
		let cancelled = false;

		(async () => {
			try {
				const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

				if (!tab || !tab.url || !/^https?:/.test(tab.url)) {
					if (!cancelled) setState({ status: 'unsupported' });
					return;
				}

				const url = new URL(tab.url);
				const origin = url.origin;

				// Live (content script) and cached (background) detection are
				// independent, so fetch them together rather than in series to shave a
				// message round-trip off first paint. Live rejects when the content
				// script is not injected yet; treat that as null.
				const [liveResult, cached] = await Promise.all([
					chrome.tabs.sendMessage(tab.id, { type: 'GET_LIVE_DETECTION' }).catch(() => null),
					chrome.runtime.sendMessage({ type: 'GET_CACHED_DETECTION', origin }),
				]);
				let result = liveResult;

				if (!result && cached && cached.isWordPress) {
					result = {
						url: tab.url,
						origin,
						pathname: url.pathname,
						detection: {
							isWordPress: true,
							confidence: cached.confidence,
							signals: cached.signals,
							context: {},
						},
					};
				}

				// No live answer and no POSITIVE cache: poll briefly for the
				// content script's real answer before concluding. A null cache
				// means a genuine first visit (the background caches every origin
				// it sees), and a negative cache may simply be stale — recorded
				// while a site was hardened, before its signals were restored
				// (#101). Either way a definitive "Not a WordPress site" from a
				// silent content script would be a race or a memory, not a fact;
				// the live answer is authoritative in both directions. A positive
				// cache keeps the fast path: it synthesizes a result above.
				if (!result && (!cached || !cached.isWordPress)) {
					result = await probeLiveDetection(tab.id, () => cancelled);
				}

				if (cancelled) return;

				if (!result || !result.detection.isWordPress) {
					setState({ status: 'not-wordpress', hostname: url.hostname });
					return;
				}

				// Direct DOM probe via chrome.scripting — runs fresh in the page
				// context, bypassing whatever content script happens to be loaded
				// (which may be orphaned post-extension-reload, holding a stale
				// captured detection from before the user logged in). Cheap: one
				// IPC, a few selector lookups. Authoritative for "is the admin bar
				// actually in this DOM right now?" The probe function lives in
				// lib/pageProbe.js: executeScript serializes it, so it must stay
				// self-contained, and the module boundary lets tests drive it
				// against a real DOM.
				// Fail closed: only a probe that ran AND reported the captured
				// tab's own document URL confirms this resolution describes
				// that document. A missing, failed, malformed, or navigated
				// probe leaves it unconfirmed — the popup still renders from
				// captured data, but nothing is pushed to the background and
				// the credentialed fresh fetch is skipped, so two documents
				// can never blend into one claim.
				let probeConfirmed = false;
				try {
					const [out] = await chrome.scripting.executeScript({
						target: { tabId: tab.id },
						func: probePageState,
					});
					const live = out?.result;
					probeConfirmed = !!(live && probeMatchesTab(live.href, tab.url));
					if (probeConfirmed) {
						const lc = result.detection.context;
						// `bodyLoggedIn` reflects WP's `body.logged-in` body class —
						// i.e., the page render came from an authenticated request.
						// Distinct from `isLoggedIn`, which can be true via the
						// cookie API even when the page DOM is logged-out HTML.
						lc.bodyLoggedIn = !!live.bodyLoggedIn;
						// Base recovery and evidence upgrade (#88, #103): a context
						// synthesized from the detection cache has no baseUrl at
						// all — adopt the probe derivation so synthesized admin
						// links keep their subdirectory prefix. A context from an
						// orphaned 1.0.2 content script HAS a baseUrl (the old
						// code always derived a value) but predates the evidence
						// field, which read as "no evidence" and kept admin-only
						// root installs out of My Sites even after the update.
						// reconcileProbeBase upgrades the evidence in place for
						// that shape — only when the tab's own derivation agrees
						// with the stored base; it never replaces a disagreeing
						// base, and never touches a context that already carries
						// evidence.
						const patch = reconcileProbeBase(
							lc.baseUrl || null, lc.baseUrlEvidence,
							origin, url.pathname, !!live.bodyAdmin,
						);
						if (patch) {
							lc.baseUrl = patch.baseUrl;
							lc.baseUrlEvidence = patch.evidence;
						}
						if (live.siteIconUrl) lc.siteIconUrl = live.siteIconUrl;
						if (live.hasAdminBar) {
							lc.hasAdminBar = true;
							lc.isLoggedIn = true;
							if (live.adminBarEditHref) lc.adminBarEditHref = live.adminBarEditHref;
							if (live.adminBarViewHref) lc.adminBarViewHref = live.adminBarViewHref;
							if (live.adminBarLogoutHref) lc.adminBarLogoutHref = live.adminBarLogoutHref;
							if (live.adminBarVisitSiteHref) lc.adminBarVisitSiteHref = live.adminBarVisitSiteHref;
							if (live.userAvatarUrl) lc.userAvatarUrl = live.userAvatarUrl;
							if (live.userDisplayName) lc.userDisplayName = live.userDisplayName;
							if (live.userEditProfileHref) lc.userEditProfileHref = live.userEditProfileHref;
							lc.isSuperAdmin = !!live.isSuperAdmin;
							if (live.postStatus) lc.postStatus = live.postStatus;
							if (live.newContentItems?.length) lc.newContentItems = live.newContentItems;
							if (live.hasQueryMonitor) lc.hasQueryMonitor = true;
							lc.qmOpen = !!live.qmOpen;
						} else if (live.bodyLoggedIn) {
							lc.isLoggedIn = true;
						}
					}
				} catch (_) { /* page disallows scripting (chrome://, etc.) */ }

				// Cookie-API check — for cases where even the live DOM doesn't have
				// the admin bar (BFCache restore, page-cached HTML for a freshly
				// authenticated user). Reads the HttpOnly `wordpress_logged_in_<hash>`
				// cookie that document.cookie can't see.
				let loggedInByCookie = false;
				if (!result.detection.context.isLoggedIn) {
					try {
						const cookies = await chrome.cookies.getAll({ url: tab.url });
						if (cookies.some((c) => /^wordpress_logged_in_/.test(c.name))) {
							result.detection.context.isLoggedIn = true;
							loggedInByCookie = true;
						}
					} catch (_) { /* cookies permission unavailable */ }
				}

				if (cancelled) return;

				// Push the popup's final resolution back to the background so the
				// toolbar icon and cache reflect any login override that DOM-based
				// detection missed (cookie API). Fire-and-forget. Only a
				// probe-confirmed resolution is pushed: a resolution pairs its
				// claims with the captured pathname, and without confirmation the
				// document may not be the one that pathname names — the next
				// popup open (or the page's own content script, whose claims the
				// background checks against browser-attested sender data)
				// resolves it instead.
				if (probeConfirmed) {
					chrome.runtime.sendMessage({
						type: 'POPUP_DETECTION_RESOLVED',
						origin,
						tabId: tab.id,
						isWordPress: true,
						isLoggedIn: !!result.detection.context.isLoggedIn,
						baseUrl: result.detection.context.baseUrl || null,
						// The REST root and baseUrlEvidence are how the background
						// tells a CONFIRMED root install — by REST link (#94) or by a
						// root install's own admin path (#103) — from deriveBase's
						// bare-origin fallback, which looks identical by value. The
						// background re-derives both routes from the REST root and
						// the pathname and requires the result to match the claim;
						// the pathname also lets a base-less login be attributed to
						// the install owning it (#94).
						restApiRoot: result.detection.context.restApiRoot || null,
						baseUrlEvidence: result.detection.context.baseUrlEvidence || null,
						pathname: url.pathname,
						siteIconUrl: result.detection.context.siteIconUrl || null,
					}).catch(() => {});
				}

				// Render now with what we have. The fresh-fetch below can take
				// hundreds of ms (full HTTP fetch + HTML parse) and was previously
				// blocking this render — kicked off in the background instead so
				// the popup appears instantly.
				const host = cached?.host || null;
				// Random Post answers, one per install base on this origin
				// (#129). The view picks the one for the base it links to.
				const randomByBase = cached?.randomByBase || null;
				setState({ status: 'detected', result, host, randomByBase });

				// Body class says logged-out but cookie says logged-in: the page
				// is BFCache-restored or page-cached HTML from a logged-out
				// request. Re-fetch with credentials and merge admin-bar-derived
				// fields (edit href, +New menu, sign-out nonce, etc.) so the
				// popup gets richer over time. We don't overwrite hasAdminBar —
				// the live DOM still lacks the bar. Gated on probe confirmation
				// for the same reason as the push above: unconfirmed, the fresh
				// fetch could describe a different document than the capture.
				if (probeConfirmed && loggedInByCookie && !result.detection.context.hasAdminBar) {
					try {
						const fresh = await Promise.race([
							chrome.tabs.sendMessage(tab.id, { type: 'GET_FRESH_DETECTION' }),
							new Promise((resolve) => setTimeout(() => resolve(null), 2000)),
						]);
						if (cancelled) return;
						const fc = fresh?.detection?.context;
						if (fresh?.detection?.isWordPress && fc && !fc.isLoggedIn) {
							// The credentialed re-fetch came back as logged-out HTML:
							// the cookie that asserted login is stale (expired or
							// invalidated session), and this is what the user actually
							// gets from the site. Downgrade instead of enriching, and
							// re-push the resolution so the cache and toolbar icon
							// correct immediately too (#59). A null/failed fresh fetch
							// never lands here — no downgrade without fresh evidence.
							const lc = result.detection.context;
							lc.isLoggedIn = false;
							chrome.runtime.sendMessage({
								type: 'POPUP_DETECTION_RESOLVED',
								origin,
								tabId: tab.id,
								isWordPress: true,
								isLoggedIn: false,
								baseUrl: lc.baseUrl || null,
								restApiRoot: lc.restApiRoot || null,
								baseUrlEvidence: lc.baseUrlEvidence || null,
								pathname: url.pathname,
								siteIconUrl: lc.siteIconUrl || null,
							}).catch(() => {});
							setState({
								status: 'detected',
								result: {
									...result,
									detection: { ...result.detection, context: { ...lc } },
								},
								host,
								randomByBase,
							});
						} else if (fc) {
							// Merge fresh fields in, then setState a deep-cloned context:
							// a shallow { ...result } reuses detection.context, so
							// ctx-keyed useMemo caches (e.g. the Edit URL) stay stale.
							const lc = result.detection.context;
							if (fc.adminBarEditHref) lc.adminBarEditHref = fc.adminBarEditHref;
							if (fc.adminBarViewHref) lc.adminBarViewHref = fc.adminBarViewHref;
							if (fc.adminBarLogoutHref) lc.adminBarLogoutHref = fc.adminBarLogoutHref;
							if (fc.adminBarVisitSiteHref) lc.adminBarVisitSiteHref = fc.adminBarVisitSiteHref;
							if (fc.userAvatarUrl) lc.userAvatarUrl = fc.userAvatarUrl;
							if (fc.userDisplayName) lc.userDisplayName = fc.userDisplayName;
							if (fc.userEditProfileHref) lc.userEditProfileHref = fc.userEditProfileHref;
							lc.isSuperAdmin = !!fc.isSuperAdmin;
							if (fc.postStatus) lc.postStatus = fc.postStatus;
							if (fc.updateCount != null) lc.updateCount = fc.updateCount;
							if (fc.commentCount != null) lc.commentCount = fc.commentCount;
							if (fc.newContentItems?.length) lc.newContentItems = fc.newContentItems;
							if (fc.hasQueryMonitor) lc.hasQueryMonitor = true;
							setState({
								status: 'detected',
								result: {
									...result,
									detection: { ...result.detection, context: { ...lc } },
								},
								host,
								randomByBase,
							});
						}
					} catch (_) { /* fresh fetch failed; partial state retained */ }
				}
			} catch (err) {
				console.error('WordPress Browser Extension popup error:', err);
				if (!cancelled) setState({ status: 'error' });
			}
		})();

		return () => {
			cancelled = true;
		};
	}, []);

	return state;
}
