/**
 * Options page tests (options/options.html + options/options.js).
 *
 * Loads the real markup under jsdom and runs the real script against a
 * stubbed `chrome`, following the smoke.js new Function() pattern. Focus: the
 * Random Post setting (#129), the one option that is on by default, so its
 * load, mirror, and reset paths differ from the default-off toggles.
 *
 *   cd test && npm install && npm test
 */
const { JSDOM } = require('jsdom');
const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const html = read('options', 'options.html');
const optionsSrc = read('options', 'options.js');

const PREFS_KEY = 'wp_preferences_v1';

let failures = 0;
function assert(cond, msg) {
  if (!cond) { failures++; console.error('  FAIL:', msg); }
  else       {             console.log ('  ok  :', msg); }
}

const settle = () => new Promise((r) => setTimeout(r, 20));

/** Opens the options page over `stored` (the whole local store). */
async function openOptions(stored = {}) {
  const dom = new JSDOM(html, { url: 'chrome-extension://abcdefgh/options/options.html' });
  const win = dom.window;
  win.confirm = () => true;
  const store = structuredClone(stored);
  const sent = [];
  const directWrites = [];
  const changed = [];
  let cleared = 0;
  const chromeStub = {
    i18n: { getMessage: () => '' },
    runtime: { sendMessage: async (msg) => { sent.push(msg); } },
    storage: {
      local: {
        get: async (key) => (key in store ? { [key]: structuredClone(store[key]) } : {}),
        set: async (obj) => { directWrites.push(obj); },
        clear: async () => { cleared++; for (const k of Object.keys(store)) delete store[k]; },
      },
      onChanged: { addListener: (fn) => changed.push(fn) },
    },
  };
  new Function('document', 'window', 'chrome', 'setTimeout', optionsSrc)(
    win.document, win, chromeStub, () => 0,
  );
  await settle();
  const el = (id) => win.document.getElementById(id);
  const toggle = (id, checked) => {
    el(id).checked = checked;
    el(id).dispatchEvent(new win.Event('change'));
  };
  const emitPrefs = (globalPrefs) => {
    for (const fn of changed) fn({ [PREFS_KEY]: { newValue: { _global: globalPrefs } } }, 'local');
  };
  return { el, toggle, emitPrefs, sent, directWrites, cleared: () => cleared };
}

(async () => {
  console.log('\n[56] options page: Random Post is on by default and saves through the background (#129)');

  // Nothing stored: Random Post on, the default-off options off.
  let page = await openOptions();
  assert(page.el('randomPostEnabled').checked === true, 'nothing stored: Random Post is on');
  assert(page.el('adminBarHiddenDefault').checked === false && page.el('siteInfoEnabled').checked === false,
    'nothing stored: the default-off options stay off');

  // Other global prefs stored, this one never touched: still on.
  page = await openOptions({ [PREFS_KEY]: { _global: { adminBarHidden: true } } });
  assert(page.el('randomPostEnabled').checked === true && page.el('adminBarHiddenDefault').checked === true,
    'setting never touched: Random Post is on, other stored options load');

  // A stored false is the only state that turns it off.
  page = await openOptions({ [PREFS_KEY]: { _global: { randomPostEnabled: false } } });
  assert(page.el('randomPostEnabled').checked === false, 'stored false: Random Post is off');

  // Turning it back on, then off, goes through the background's serialized
  // writer. The page never writes the shared preferences object itself.
  page.toggle('randomPostEnabled', true);
  page.toggle('randomPostEnabled', false);
  await settle();
  const msgs = page.sent.filter((m) => m.key === 'randomPostEnabled');
  assert(msgs.length === 2 && msgs.every((m) => m.type === 'MUTATE_PREF' && m.ns === '_global'),
    'each change sends MUTATE_PREF in the global namespace');
  assert(msgs[0].value === true && msgs[1].value === false, 'the message carries the new value');
  assert(page.directWrites.length === 0, 'no direct chrome.storage.local.set from the page');

  // A change made in another tab is mirrored, default-on included. This
  // starts from a page that shows the option on, so the "off" assertion can
  // only pass if the listener applied the incoming false.
  page = await openOptions();
  assert(page.el('randomPostEnabled').checked === true, 'before the change elsewhere: Random Post is on');
  page.emitPrefs({ randomPostEnabled: false });
  assert(page.el('randomPostEnabled').checked === false, 'change elsewhere to off: mirrored');
  page.emitPrefs({ siteInfoEnabled: true });
  assert(page.el('randomPostEnabled').checked === true, 'change elsewhere with the key absent: back to on');

  // "Clear all data" returns every option to its default: Random Post on.
  page = await openOptions({ [PREFS_KEY]: { _global: { randomPostEnabled: false, siteInfoEnabled: true } } });
  page.el('resetData').click();
  await settle();
  assert(page.cleared() === 1, 'reset clears the local store');
  assert(page.el('randomPostEnabled').checked === true, 'after reset: Random Post back on');
  assert(page.el('siteInfoEnabled').checked === false, 'after reset: default-off options back off');

  console.log(`\n${failures === 0 ? 'Options page tests passed.' : failures + ' failure(s).'}`);
  process.exit(failures === 0 ? 0 : 1);
})();
