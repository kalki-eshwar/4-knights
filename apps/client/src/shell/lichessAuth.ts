// "Sign in with Lichess": the person approves 4Knights on lichess.org in
// their browser and no token is ever made or pasted by hand. It is the
// standard OAuth flow for apps without a secret (PKCE): the app makes up a
// secret for this one sign-in, sends only its fingerprint to lichess.org,
// and proves it knows the secret when it trades the one-time code for a
// token. Lichess needs no registration for this; the app just names itself.
//
// The browser comes back to a small listener on this computer's own address
// (the `oauth_*` commands in the app), so it works the same on every desktop
// and in the browser build used for development.

import { call, inNativeApp, onWebsite } from '../api';
import { comeBackTo, lichessAnswer } from '../web/lichess';

const BASE = 'https://lichess.org';
/** How 4Knights names itself on the page where the person approves it. */
export const CLIENT_ID = '4knights';
/** Play games with the board API, and send and read challenges. */
export const SCOPES = ['board:play', 'challenge:read', 'challenge:write'];

const base64url = (bytes: Uint8Array): string => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/** A secret for this sign-in and its fingerprint (RFC 7636, method S256). */
export async function makePkce(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64url(random(32));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

export const redirectUri = (port: number): string => `http://127.0.0.1:${port}/callback`;

/** The page on lichess.org where the person approves 4Knights. */
export function authorizeUrl(a: { back: string; challenge: string; state: string }): string {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: CLIENT_ID,
    redirect_uri: a.back,
    code_challenge_method: 'S256',
    code_challenge: a.challenge,
    scope: SCOPES.join(' '),
    state: a.state,
  });
  return `${BASE}/oauth?${q}`;
}

/** Opens a page in the person's browser. */
export async function openInBrowser(url: string): Promise<void> {
  if (inNativeApp) {
    const m = await import('@tauri-apps/plugin-opener');
    await m.openUrl(url);
  } else {
    window.open(url, '_blank', 'noopener');
  }
}

/** Trades the one-time code for a token. */
async function exchange(code: string, verifier: string, back: string): Promise<string> {
  let r: Response;
  try {
    r = await fetch(`${BASE}/api/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: back, client_id: CLIENT_ID }),
    });
  } catch {
    throw new Error('Could not reach lichess.org. Check the internet connection.');
  }
  const j = (await r.json().catch(() => ({}))) as { access_token?: string; error_description?: string; error?: string };
  if (!r.ok || !j.access_token) throw new Error(j.error_description || j.error || `Lichess answered ${r.status}.`);
  return j.access_token;
}

/** Gives the permission back to lichess.org (best effort). */
export async function revokeToken(token: string): Promise<void> {
  try {
    await fetch(`${BASE}/api/token`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
  } catch {
    /* signing out here works either way */
  }
}

/** The whole sign-in. Resolves with the token; rejects if cancelled, refused or timed out. */
export async function signInWithLichess(): Promise<string> {
  if (onWebsite) return signInOnWebsite();
  const { port } = await call<{ port: number }>('oauth_begin', {});
  try {
    const { verifier, challenge } = await makePkce();
    const state = base64url(crypto.getRandomValues(new Uint8Array(16)));
    // Waiting starts before the browser opens, so the way back is ready.
    const waiting = call<{ code: string }>('oauth_wait', { state, seconds: 300 });
    waiting.catch(() => undefined);
    await openInBrowser(authorizeUrl({ back: redirectUri(port), challenge, state }));
    const { code } = await waiting;
    return await exchange(code, verifier, redirectUri(port));
  } catch (e) {
    void call('oauth_cancel', {}).catch(() => undefined);
    throw e;
  }
}

let cancelOnWebsite = () => {};

async function signInOnWebsite(): Promise<string> {
  const { verifier, challenge } = await makePkce();
  const state = base64url(crypto.getRandomValues(new Uint8Array(16)));
  const answer = lichessAnswer(state, 300_000);
  cancelOnWebsite = answer.cancel;
  answer.code.catch(() => undefined);
  await openInBrowser(authorizeUrl({ back: comeBackTo(), challenge, state }));
  return exchange(await answer.code, verifier, comeBackTo());
}

/** Ends a sign-in that is waiting for the browser. */
export async function cancelSignIn(): Promise<void> {
  cancelOnWebsite();
  if (!onWebsite) await call('oauth_cancel', {}).catch(() => undefined);
}
