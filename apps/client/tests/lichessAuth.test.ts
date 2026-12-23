// The parts of "Sign in with Lichess" that can be checked without a browser.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { CLIENT_ID, authorizeUrl, makePkce, redirectUri } from '../src/shell/lichessAuth';

describe('lichess sign-in', () => {
  test('the secret and its fingerprint match the standard example (RFC 7636)', async () => {
    // The RFC's own example: this verifier has this challenge.
    const bytes = Uint8Array.from([116, 24, 223, 180, 151, 153, 224, 37, 79, 250, 96, 125, 216, 173, 187, 186, 22, 212, 37, 77, 105, 214, 191, 240, 91, 88, 5, 88, 83, 132, 141, 121]);
    const { verifier, challenge } = await makePkce(() => bytes);
    assert.equal(verifier, 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk');
    assert.equal(challenge, 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });

  test('the secrets differ each time and use only url-safe letters', async () => {
    const a = await makePkce();
    const b = await makePkce();
    assert.notEqual(a.verifier, b.verifier);
    assert.ok(/^[A-Za-z0-9_-]{43}$/.test(a.verifier));
    assert.ok(/^[A-Za-z0-9_-]{43}$/.test(a.challenge));
  });

  test('the page to approve names the app, the way back and what is asked for', () => {
    const u = new URL(authorizeUrl({ back: redirectUri(4242), challenge: 'abc', state: 'xyz' }));
    assert.equal(u.origin + u.pathname, 'https://lichess.org/oauth');
    assert.equal(u.searchParams.get('response_type'), 'code');
    assert.equal(u.searchParams.get('client_id'), CLIENT_ID);
    assert.equal(u.searchParams.get('redirect_uri'), redirectUri(4242));
    assert.equal(redirectUri(4242), 'http://127.0.0.1:4242/callback');
    assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(u.searchParams.get('code_challenge'), 'abc');
    assert.equal(u.searchParams.get('state'), 'xyz');
    assert.equal(u.searchParams.get('scope'), 'board:play challenge:read challenge:write');
  });
});
