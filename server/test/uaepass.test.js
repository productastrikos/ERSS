/**
 * UAE PASS — the request shapes the guide specifies, and what is done with the answers.
 * No network: fetch is passed in.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  authorizeUrl, exchangeCode, fetchProfile, isVerifiedAccount, logoutUrl, normaliseProfile, settings, UaePassError,
} from '../integrations/uaepass.js';

const CFG = {
  mode: 'staging', baseUrl: '', clientId: '', clientSecret: '', redirectUri: '', postLogoutUri: '',
  scope: 'urn:uae:digitalid:profile:general', acr: 'urn:safelayer:tws:policies:authentication:level:low',
};

describe('uaepass — settings', () => {
  test('staging with no credentials falls back to the published sandbox client', () => {
    const s = settings(CFG);
    assert.equal(s.clientId, 'sandbox_stage');
    assert.equal(s.ready, true);
    assert.equal(s.base, 'https://stg-id.uaepass.ae');
  });

  test('production never falls back to the sandbox client', () => {
    const s = settings({ ...CFG, mode: 'production' });
    assert.equal(s.clientId, '');
    assert.equal(s.ready, false);
    assert.equal(s.base, 'https://id.uaepass.ae');
  });

  test('production with its own credentials is ready', () => {
    assert.equal(settings({ ...CFG, mode: 'production', clientId: 'dcas', clientSecret: 'x' }).ready, true);
  });

  test('demo is not live, and an unknown mode is treated as demo', () => {
    assert.equal(settings({ ...CFG, mode: 'demo' }).live, false);
    assert.equal(settings({ ...CFG, mode: 'nonsense' }).mode, 'demo');
  });
});

describe('uaepass — requests', () => {
  const s = settings(CFG);

  test('the authorize URL carries every parameter the guide lists', () => {
    const u = new URL(authorizeUrl(s, { state: 'abc', redirectUri: 'https://erss.example.com/cb' }));
    assert.equal(`${u.origin}${u.pathname}`, 'https://stg-id.uaepass.ae/idshub/authorize');
    assert.equal(u.searchParams.get('response_type'), 'code');
    assert.equal(u.searchParams.get('client_id'), 'sandbox_stage');
    assert.equal(u.searchParams.get('scope'), CFG.scope);
    assert.equal(u.searchParams.get('state'), 'abc');
    assert.equal(u.searchParams.get('redirect_uri'), 'https://erss.example.com/cb');
    assert.equal(u.searchParams.get('acr_values'), CFG.acr);
    assert.equal(u.searchParams.get('ui_locales'), 'en');
  });

  test('the token request authenticates with HTTP Basic and sends the code', async () => {
    let seen;
    const fake = async (url, init) => { seen = { url, init }; return new Response(JSON.stringify({ access_token: 'T' }), { status: 200 }); };
    const token = await exchangeCode(s, { code: 'C', redirectUri: 'https://x/cb' }, fake);
    assert.equal(token, 'T');
    assert.equal(seen.url, 'https://stg-id.uaepass.ae/idshub/token');
    assert.equal(seen.init.headers.Authorization, `Basic ${Buffer.from('sandbox_stage:sandbox_stage').toString('base64')}`);
    const body = new URLSearchParams(seen.init.body);
    assert.equal(body.get('grant_type'), 'authorization_code');
    assert.equal(body.get('code'), 'C');
    assert.equal(body.get('redirect_uri'), 'https://x/cb');
  });

  test('a rejected code surfaces UAE PASS\'s error code, and nothing else', async () => {
    const fake = async () => new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'secret detail' }), { status: 400 });
    await assert.rejects(exchangeCode(s, { code: 'C', redirectUri: 'x' }, fake), (e) => {
      assert.ok(e instanceof UaePassError);
      assert.equal(e.code, 'invalid_grant');
      assert.ok(!e.message.includes('secret detail'));
      return true;
    });
  });

  test('an unreachable service is its own error, not a crash', async () => {
    const fake = async () => { throw new Error('ECONNREFUSED'); };
    await assert.rejects(exchangeCode(s, { code: 'C', redirectUri: 'x' }, fake), (e) => e.code === 'unreachable');
  });

  test('userinfo sends the bearer token and returns the normalised person', async () => {
    let seen;
    const fake = async (url, init) => {
      seen = { url, init };
      return new Response(JSON.stringify({ uuid: 'U', idn: '784189014978983', userType: 'SOP3', fullnameEN: 'A Person', mobile: '971500000000', email: 'a@b.c', sub: 'UAEPASS/U' }), { status: 200 });
    };
    const p = await fetchProfile(s, 'T', fake);
    assert.equal(seen.init.headers.Authorization, 'Bearer T');
    assert.deepEqual(p, { uuid: 'U', idn: '784189014978983', userType: 'SOP3', name: 'A Person', mobile: '971500000000' });
  });

  test('the logout URL goes to the guide\'s endpoint and comes back to us', () => {
    const u = new URL(logoutUrl(s, 'https://erss.example.com/'));
    assert.equal(u.pathname, '/idshub/logout');
    assert.equal(u.searchParams.get('redirect_uri'), 'https://erss.example.com/');
  });
});

describe('uaepass — profiles', () => {
  test('a profile with no uuid is not an identity', () => {
    assert.equal(normaliseProfile({ fullnameEN: 'X' }), null);
    assert.equal(normaliseProfile(null), null);
  });

  test('a visitor has no Emirates ID, and the name is built from its parts when needed', () => {
    const p = normaliseProfile({ uuid: 'U', firstnameEN: 'Sam', lastnameEN: 'Lee', userType: 'SOP2', unifiedID: '123' });
    assert.equal(p.idn, null);
    assert.equal(p.name, 'Sam Lee');
  });

  test('only SOP2 and SOP3 are verified identities', () => {
    assert.equal(isVerifiedAccount({ userType: 'SOP1' }), false);
    assert.equal(isVerifiedAccount({ userType: 'SOP2' }), true);
    assert.equal(isVerifiedAccount({ userType: 'SOP3' }), true);
    assert.equal(isVerifiedAccount(null), false);
  });
});
