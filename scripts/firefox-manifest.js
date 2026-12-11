#!/usr/bin/env node
/**
 * Builds the Firefox manifest from the repo manifest.
 *
 * The repo manifest is the one Chrome and Safari load. Firefox needs two
 * things it does not have, and they are added here, at package time, so the
 * Chrome and Safari packages stay exactly as they are:
 *
 *   1. Firefox does not run extension service workers. It loads the
 *      background as an ordered list of scripts (an event page). The list is
 *      the files background.js imports, in order, then background.js itself.
 *   2. Mozilla requires an add-on ID and a data collection declaration in the
 *      manifest of a Manifest V3 extension.
 *
 * Usage:   node scripts/firefox-manifest.js <dir>
 * Rewrites <dir>/manifest.json in place, reading <dir>/background.js for the
 * import list. Also exported (toFirefoxManifest) for the test suite.
 */
const fs = require('fs');
const path = require('path');
const { importedScripts } = require('./verify-package.js');

// The add-on ID is permanent once the first version is uploaded to
// addons.mozilla.org: updates are matched to the listing by this value.
const FIREFOX_ADDON_ID = 'browser-extension@wordpress.org';

// Firefox 140 is the first version with the data collection declaration, and
// it is an extended support release. It also covers every API in use; the
// newest of those is world: 'MAIN' script injection (Firefox 128), which the
// popup uses to read the REST nonce.
const FIREFOX_MIN_VERSION = '140.0';

// The extension sends nothing to its developers. The popup does load images
// straight from the hosts that serve them, and Mozilla's add-on policy counts
// any data handled outside the add-on or the browser as transmission. The
// policy gives no express exception for a site's own data going back to that
// site, so this list is our reading of it:
//
// - personallyIdentifyingInfo: the signed-in user's avatar. When the site uses
//   Gravatar, the address contains a hash of the account email, which
//   Gravatar uses as a stable account identifier.
// - browsingActivity: a CDN-hosted site icon address can contain the
//   WordPress host name, and opening My Sites can contact saved sites while
//   an unrelated page is active. Each destination receives only its own
//   request. The capture does not show any destination receiving the
//   saved-site list or the address of the unrelated page.
// - websiteContent: Mozilla's definition includes cookies and request
//   information. In Firefox 162 these requests carried the destination
//   host's own cookies, including a saved site's wordpress_logged_in_*
//   cookie on its favicon request.
//
// Test [60] pins this list, so a change here is deliberate.
const FIREFOX_DATA_TYPES = ['personallyIdentifyingInfo', 'browsingActivity', 'websiteContent'];

function toFirefoxManifest(manifest, imports) {
  const worker = manifest.background && manifest.background.service_worker;
  if (!worker) {
    throw new Error('firefox-manifest: the repo manifest has no background.service_worker to convert');
  }
  if (!Array.isArray(imports) || imports.length === 0) {
    throw new Error(`firefox-manifest: no importScripts files were read from ${worker}`);
  }
  return {
    ...manifest,
    background: { scripts: [...imports, worker] },
    browser_specific_settings: {
      ...manifest.browser_specific_settings,
      gecko: {
        id: FIREFOX_ADDON_ID,
        strict_min_version: FIREFOX_MIN_VERSION,
        data_collection_permissions: { required: FIREFOX_DATA_TYPES },
      },
    },
  };
}

if (require.main === module) {
  const dir = process.argv[2];
  if (!dir) {
    console.error('usage: node scripts/firefox-manifest.js <dir>');
    process.exit(1);
  }
  const file = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  const worker = manifest.background && manifest.background.service_worker;
  const firefox = toFirefoxManifest(manifest, worker ? importedScripts(dir, worker) : []);
  fs.writeFileSync(file, JSON.stringify(firefox, null, 2) + '\n');
  console.log(`Firefox background scripts: ${JSON.stringify(firefox.background.scripts)}`);
}

module.exports = { toFirefoxManifest, FIREFOX_ADDON_ID, FIREFOX_MIN_VERSION, FIREFOX_DATA_TYPES };
