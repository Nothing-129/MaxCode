import legacy from "../../electron/legacy-preferences.json"

// This runs synchronously ahead of appearance, locale, auth and React. The
// desktop main process has already upgraded its private profile at this point.
// Keep only known names, snapshot the key list before mutating Storage, and
// never edit the contents of an attachment, draft or conversation reference.
export const PREFERENCE_UPGRADE_SCRIPT = `
(function () {
  var legacy = ${JSON.stringify(legacy)};
  function upgrade(store) {
    var keys = [];
    for (var i = 0; i < store.length; i++) keys.push(store.key(i));
    keys.forEach(function (key) {
      if (!key || !(legacy.keys.includes(key) ||
          legacy.prefixes.some(function (p) { return key.startsWith(p); }))) return;
      var next = key.replace(/^codeg/, 'maxcode');
      try {
        var value = store.getItem(key);
        if (value === null) return;
        var current = store.getItem(next);
        if (current === null) {
          store.setItem(next, value);
          if (store.getItem(next) !== value) return;
        } else if (current !== value && key !== 'codeg_token') {
          // A retried upgrade must not rehydrate stale state after the user
          // deletes the current key. Retain a conflicting old value separately.
          var backup = 'maxcode:before-upgrade:' + next;
          if (store.getItem(backup) === null) store.setItem(backup, value);
          if (store.getItem(backup) !== value) return;
        }
        if (store.getItem(key) === value) store.removeItem(key);
      } catch (_) { /* Quota or privacy restrictions: retry next launch. */ }
    });
  }
  try { upgrade(localStorage); } catch (_) {}
  try { upgrade(sessionStorage); } catch (_) {}
  try {
    ['locale', 'language_mode'].forEach(function (suffix) {
      var cookies = document.cookie.split(/;\\s*/);
      var old = 'codeg.' + suffix + '=';
      var next = 'maxcode.' + suffix + '=';
      var found = cookies.find(function (c) { return c.startsWith(old); });
      if (!found) return;
      var value = found.slice(old.length);
      if (!/^[a-zA-Z_-]+$/.test(value)) return;
      if (!cookies.some(function (c) { return c.startsWith(next); }))
        document.cookie = next + value + '; Path=/; Max-Age=31536000; SameSite=Lax';
      if (document.cookie.split(/;\\s*/).some(function (c) { return c.startsWith(next); }))
        document.cookie = old + '; Path=/; Max-Age=0; SameSite=Lax';
    });
  } catch (_) {}
})();
`
