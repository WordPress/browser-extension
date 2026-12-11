#!/usr/bin/env bash
#
# Builds an installable Firefox extension zip from the runtime files.
# Output: release/wordpress-browser-extension-<version>-firefox.zip
#
# To try it: about:debugging → This Firefox → Load Temporary Add-on →
# select the zip. A temporary add-on is removed when Firefox quits.
#
# Mirrors the file list from scripts/package-chrome.sh. The one difference is
# the manifest, which scripts/firefox-manifest.js rewrites for Firefox.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$ROOT/release"
mkdir -p "$DIST"
cd "$ROOT"

VERSION=$(node -p "require('./package.json').version")
STAGE="$DIST/.stage-firefox"
ZIP="$DIST/wordpress-browser-extension-$VERSION-firefox.zip"

# Always rebuild so the zip reflects current source.
echo "Building popup bundle..."
npm run build > /dev/null

rm -rf "$STAGE"
mkdir -p "$STAGE/lib" "$STAGE/popup" "$STAGE/options" "$STAGE/dist" "$STAGE/icons"

cp manifest.json    "$STAGE/"
cp background.js    "$STAGE/"
cp content.js       "$STAGE/"

# Firefox manifest: the background becomes an ordered script list, and the
# Mozilla settings (add-on ID, minimum version, data collection declaration)
# are added. The repo manifest keeps none of this, so the Chrome and Safari
# packages are unaffected. Permissions are left as the repo manifest has them.
node "$ROOT/scripts/firefox-manifest.js" "$STAGE"

# i18n catalogs: the manifest's __MSG_*__ fields (default_locale) and every
# i18n.getMessage() call resolve against these.
cp -R _locales "$STAGE/_locales"

cp lib/early.js            "$STAGE/lib/"
cp lib/detect.js           "$STAGE/lib/"
cp lib/rest.js             "$STAGE/lib/"
cp lib/host.js             "$STAGE/lib/"
cp lib/block-inspector.js  "$STAGE/lib/"
cp lib/my-sites.js         "$STAGE/lib/"

cp popup/popup.html "$STAGE/popup/"

cp options/options.html "$STAGE/options/"
cp options/options.css  "$STAGE/options/"
cp options/options.js   "$STAGE/options/"

cp dist/popup.css "$STAGE/dist/"
cp dist/popup.js  "$STAGE/dist/"

cp icons/*.png "$STAGE/icons/"

# Integrity gate: every file the manifest, popup, and background reference
# must be present in the stage. Fails the build (set -e) if anything is missing.
node "$ROOT/scripts/verify-package.js" "$STAGE"

rm -f "$ZIP"
( cd "$STAGE" && zip -rq "$ZIP" . )
rm -rf "$STAGE"

echo "Built: $ZIP ($(du -h "$ZIP" | cut -f1))"
