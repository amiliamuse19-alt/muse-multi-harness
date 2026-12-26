'use strict';

/**
 * Navigation allowlist for the embedded Muse webview.
 *
 * The guest may only navigate (including redirects and popups) to
 * muse.ai and known identity providers used by its sign-in flow.
 * Anything else is blocked in the guest; https links can still be opened
 * in the system browser by the main process. Extend IDP_HOSTS if Muse
 * adds a sign-in provider — do not widen this to "any https".
 */
const IDP_HOSTS = new Set([
  'accounts.google.com',
  'appleid.apple.com',
  'login.microsoftonline.com',
  'login.live.com',
  'www.facebook.com',
  'facebook.com',
  'auth.meta.com',
  'www.meta.com',
  'github.com',
]);

function isAllowedWebviewUrl(value) {
  let url;
  try {
    url = new URL(String(value || ''));
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase();
  if (host === 'muse.ai' || host.endsWith('.muse.ai')) return true;
  return IDP_HOSTS.has(host);
}

module.exports = { IDP_HOSTS, isAllowedWebviewUrl };
