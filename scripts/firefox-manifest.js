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
        // The extension sends nothing to its developers or to any third
        // party. Requests go only to the site in the active tab.
        data_collection_permissions: { required: ['none'] },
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

module.exports = { toFirefoxManifest, FIREFOX_ADDON_ID, FIREFOX_MIN_VERSION };
