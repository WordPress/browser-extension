---
title: Privacy Policy
permalink: /privacy-policy/
---

# Privacy Policy — WordPress Browser Extension

**Effective date:** December 14, 2026

## Summary

The WordPress Browser Extension detects WordPress sites as you browse and provides shortcuts for signed-in users. The extension has no servers, includes no analytics or telemetry, and transmits no data to the extension's developers. It requests site information from the WordPress site you are viewing, and its popup can load images from other hosts, as described under "What the extension transmits".

## What the extension reads

- **Page content, locally.** To detect whether a site runs WordPress, the extension examines the pages you visit inside your browser (markup signals such as generator tags, body classes, and REST API links). This analysis happens entirely on your device.
- **Sign-in state.** To show the right actions, the extension checks whether a WordPress login cookie is present for the site you are viewing. It reads the presence of the cookie, on your device, to infer signed-in state. The extension does not send cookie contents itself. The browser can attach a destination's own cookies to requests the extension makes, as described under "What the extension transmits".
- **Site information you request.** Features such as the Site Information panel request details (active theme, plugins, current user) from the WordPress site you are viewing, using that site's own REST API. These requests go directly from your browser to that site, and the responses are shown to you and discarded or cached locally.

## What the extension stores

The extension stores these records locally in your browser.

- Your preferences (for example, admin bar visibility choices and feature toggles)
- A per-site detection cache (whether a site was detected as WordPress, and when), pruned automatically after several weeks of not visiting
- Your "My Sites" list: sites where the extension observed you signed in to WordPress, with optional names you assign

The extension's "Clear all extension data" control on its options page deletes all of it, and uninstalling the extension removes it entirely.

## What the extension transmits

Nothing to us. The extension includes no analytics, telemetry, or error reporting. The extension requests site information from the WordPress site you are viewing. It can also check the hosting provider and Random Post support automatically. When Highlight Blocks is on and you are signed in, the extension can automatically ask the site for the content of the post or page you are viewing. It uses that content to label blocks.

The popup can load your avatar and the site's icon from their image hosts. When a site uses Gravatar, the avatar URL contains a hash of your email address. A CDN-hosted icon URL can identify the site. Opening My Sites can request an icon for each saved site, even while you are viewing another page. Depending on the browser and its settings, these requests can include cookies for the destination, including a saved site's WordPress login cookie.

## What the extension does not do

- No data is sold, and none is sent to the extension's developers
- No user accounts exist; the extension has no back end
- No remote code is loaded; all code ships in the extension package

## Permissions, in plain terms

The extension asks for access to the sites you visit so it can detect WordPress and offer shortcuts without you clicking anything first; storage to keep your preferences on your device; cookie access to check sign-in state and to power the optional "clear site data" developer tool; and scripting to read the current page's details when you open the popup. A more technical rationale for each permission is documented in the project repository's [SECURITY.md](https://github.com/WordPress/browser-extension/blob/main/SECURITY.md).

## Changes

Changes to this policy will be published at this URL with an updated effective date, and noted in the extension's release notes.

## Contact

The extension is developed in the open at [github.com/WordPress/browser-extension](https://github.com/WordPress/browser-extension). Questions can be raised via GitHub Issues; security concerns follow the process in [SECURITY.md](https://github.com/WordPress/browser-extension/blob/main/SECURITY.md) (private vulnerability reporting).
