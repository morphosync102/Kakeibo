import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import test from 'node:test';
import { createSession, readSession } from '../lib/session.ts';
import { createChallengeToken, newChallenge, readChallengeToken } from '../lib/webauthn-challenge.ts';
import { loadRoute } from './helpers/load-route.mjs';
import { createSoftPasskey } from './helpers/soft-authenticator.mjs';
import { ACTIVE_TTL_SECONDS, isActiveTokenValid } from '../lib/active-session.ts';
import { legacyPasswordSession } from './helpers/legacy-session.mjs';
import { createFakeGas, sha256 } from './helpers/fake-gas-auth.mjs';

// Passkey routes driven by a software authenticator (real ES256 signatures and
// attestation objects; @simplewebauthn/server is not mocked) against an
// in-memory GAS that follows the auth contract. Synthetic values only.
const secret = randomBytes(32).toString('hex');
const password = randomBytes(24).toString('hex');
const DUMMY_KEY = 'dummy-gas-proxy-secret';
const DUMMY_AUTH_KEY = 'dummy-gas-auth-proxy-secret';
const RP_ID = 'kakeibo.example';
const ORIGIN = 'https://kakeibo.example';
// APP_PASSWORD may stay on Vercel (the user keeps it): it must change nothing
const ENV = {
    SESSION_SECRET: secret, APP_PASSWORD: password, GAS_PROXY_SECRET: DUMMY_KEY, GAS_AUTH_PROXY_SECRET: DUMMY_AUTH_KEY,
    NODE_ENV: 'production', WEBAUTHN_RP_ID: RP_ID, WEBAUTHN_ORIGIN: ORIGIN,
};
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

const ADMIN = { userId: 'u_admin_synthetic', displayName: '管理者', role: 'admin', sources: ['main', 'yahoo'], homeSource: 'main', epoch: 2 };
const YUKI = { userId: 'u_member_synthetic', displayName: 'Yuki', role: 'member', sources: ['yuki', 'main'], homeSource: 'yuki', epoch: 0 };
const INVITE = randomBytes(32).toString('base64url');
const b64u = text => Buffer.from(text, 'utf8').toString('base64url');

const world = ({ credentials = [], invites = { [INVITE]: { userId: YUKI.userId } }, users = [ADMIN, YUKI] } = {}) =>
    createFakeGas({ authKey: DUMMY_AUTH_KEY, users, invites, credentials });
const stored = pk => ({ credentialId: pk.id, userId: pk.userId, publicKey: pk.cosePublicKey, counter: pk.counter, transports: ['internal'] });
const sessionOf = (user, amr = 'pk') => createSession(secret, { ...user, amr });

function parseSetCookies(response) {
    const map = new Map();
    for (const line of response.headers.getSetCookie()) {
        const [pair, ...attrs] = line.split(';');
        const index = pair.indexOf('=');
        map.set(pair.slice(0, index).trim(), { value: decodeURIComponent(pair.slice(index + 1)), attrs: attrs.join(';') });
    }
    return map;
}

async function call(path, { body = {}, session, challenge, env = {}, gas, ua, host = 'kakeibo.example' } = {}) {
    const route = await loadRoute(`app/api/auth/${path}/route.ts`, {
        env: { ...ENV, ...env },
        cookie: session,
        cookies: { kakeibo_webauthn: challenge },
        upstream: (gas ?? world()).upstream,
    });
    const request = new Request(`https://${host}/api/auth/${path}`, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json', ...(ua ? { 'user-agent': ua } : {}) },
    });
    const res = await route.POST(request);
    // actions / bodies: the GAS calls made before the answer; deferred*: the
    // ones after it (after(), run here as Vercel runs them)
    const answeredCalls = route.calls.length;
    const pendingAfter = route.afterTasks.length;
    await route.runAfter();
    const posts = calls => calls.filter(([, init]) => init?.body).map(([, init]) => JSON.parse(init.body));
    const cookies = parseSetCookies(res);
    return {
        status: res.status,
        json: await res.json(),
        cookies,
        challengeCookie: cookies.get('kakeibo_webauthn')?.value,
        sessionCookie: cookies.get('kakeibo_session')?.value,
        actions: posts(route.calls.slice(0, answeredCalls)).map(b => b.action),
        bodies: posts(route.calls.slice(0, answeredCalls)),
        deferredActions: posts(route.calls.slice(answeredCalls)).map(b => b.action),
        deferredBodies: posts(route.calls.slice(answeredCalls)),
        gets: route.calls.filter(([, init]) => !init?.body).map(([url]) => String(url)),
        pendingAfter,
        logs: route.logs,
        cacheControl: res.headers.get('cache-control'),
    };
}

const deleted = (result, name = 'kakeibo_webauthn') => {
    const c = result.cookies.get(name);
    return Boolean(c) && c.value === '' && /Max-Age=0/i.test(c.attrs);
};

// ---------------------------------------------------------------- invite registration

test('invite registration: options from authPeekInvite (hash only), then a verified passkey, a consumed invite and a pk session', async () => {
    const existing = createSoftPasskey({ rpID: RP_ID, userId: YUKI.userId });
    const gas = world({ credentials: [stored(existing)] });
    const opt = await call('register/options', { body: { token: INVITE }, gas });
    assert.equal(opt.status, 200);
    assert.equal(opt.cacheControl, 'no-store');
    assert.equal(opt.json.displayName, 'Yuki');
    const options = opt.json.options;
    assert.equal(options.rp.id, RP_ID);
    assert.equal(options.user.id, b64u(YUKI.userId), 'user.id (userHandle) is the userId');
    assert.deepEqual(options.authenticatorSelection, { residentKey: 'required', requireResidentKey: true, userVerification: 'required' });
    assert.equal(options.attestation, 'none');
    assert.deepEqual(options.pubKeyCredParams.map(p => p.alg), [-7, -257]);
    assert.deepEqual(options.excludeCredentials.map(c => c.id), [existing.id], 'no second registration of the same device');
    // the GAS call carries the hash, never the token
    assert.deepEqual(opt.bodies, [{ action: 'authPeekInvite', tokenHash: sha256(INVITE), key: DUMMY_KEY, authKey: DUMMY_AUTH_KEY }]);
    assert.ok(!JSON.stringify(opt.bodies).includes(INVITE));
    // the challenge cookie: register purpose, bound to the invite
    const cookie = opt.cookies.get('kakeibo_webauthn');
    for (const attr of [/HttpOnly/i, /Secure/i, /SameSite=strict/i, /Path=\/api\/auth(;|$)/i, /Max-Age=300/i]) assert.match(cookie.attrs, attr);
    assert.deepEqual(await readChallengeToken(cookie.value, secret, { purposes: ['register'], binding: sha256(INVITE) }), { purpose: 'register', challenge: options.challenge, binding: sha256(INVITE) });

    const pk = createSoftPasskey({ rpID: RP_ID, userId: YUKI.userId });
    const response = pk.register({ challenge: options.challenge, origin: ORIGIN });
    const ver = await call('register/verify', { body: { token: INVITE, response }, challenge: cookie.value, gas, ua: IPHONE_UA });
    assert.equal(ver.status, 200);
    assert.deepEqual(ver.json, { success: true, userId: YUKI.userId, redirectTo: '/yuki' });
    assert.ok(deleted(ver), 'the challenge cookie is deleted');
    assert.deepEqual(await readSession(ver.sessionCookie, ENV), { userId: YUKI.userId, epoch: 0, sources: ['yuki', 'main'], homeSource: 'yuki', amr: 'pk' });
    assert.deepEqual(ver.bodies, [{
        action: 'authConsumeInviteAndAddCredential', tokenHash: sha256(INVITE), challengeHash: sha256(options.challenge),
        credential: { credentialId: pk.id, publicKey: pk.cosePublicKey, counter: 0, transports: ['internal', 'hybrid'], deviceType: 'multiDevice', backedUp: true, label: 'iPhone' },
        key: DUMMY_KEY, authKey: DUMMY_AUTH_KEY,
    }]);
    assert.equal(gas.state.invites.get(sha256(INVITE)).used, true);
    // unlocked from the start: the app lock's active cookie for this session
    const active = ver.cookies.get('kakeibo_active');
    assert.ok(await isActiveTokenValid(active.value, secret, { userId: YUKI.userId, epoch: 0 }));
    for (const attr of [/HttpOnly/i, /Secure/i, /SameSite=strict/i, /Path=\//i, new RegExp(`Max-Age=${ACTIVE_TTL_SECONDS}`)]) assert.match(active.attrs, attr);

    // the same invite again: consumed (one-time), no session
    const again = await call('register/verify', { body: { token: INVITE, response }, challenge: cookie.value, gas });
    assert.equal(again.status, 410);
    assert.equal(again.json.error, 'InviteInvalid');
    assert.equal(again.sessionCookie, undefined);
    assert.equal(again.cookies.get('kakeibo_active'), undefined);
});

test('register/verify rejects a missing, foreign, expired or wrong-purpose challenge and bad responses before GAS', async () => {
    const gas = world();
    const opt = await call('register/options', { body: { token: INVITE }, gas });
    const challenge = opt.json.options.challenge;
    const pk = createSoftPasskey({ rpID: RP_ID, userId: YUKI.userId });
    const good = pk.register({ challenge, origin: ORIGIN });
    const otherInvite = await createChallengeToken(secret, { purpose: 'register', challenge, binding: sha256('another-synthetic-invite-token-000000') });
    const expired = await createChallengeToken(secret, { purpose: 'register', challenge, binding: sha256(INVITE) }, Date.now() - 301_000);
    const loginPurpose = await createChallengeToken(secret, { purpose: 'login', challenge, binding: '-' });
    for (const [label, cookie, expected] of [
        ['no cookie', undefined, 'ChallengeInvalid'], ['other invite', otherInvite, 'ChallengeInvalid'],
        ['expired', expired, 'ChallengeInvalid'], ['login purpose', loginPurpose, 'ChallengeInvalid'], ['garbage', 'x', 'ChallengeInvalid'],
    ]) {
        const res = await call('register/verify', { body: { token: INVITE, response: good }, challenge: cookie, gas });
        assert.equal(res.status, 400, label);
        assert.equal(res.json.error, expected, label);
        assert.deepEqual(res.actions, [], label);
        assert.equal(res.sessionCookie, undefined, label);
        if (cookie !== undefined) assert.ok(deleted(res), label);
    }
    for (const [label, response] of [
        ['wrong origin', pk.register({ challenge, origin: 'https://evil.example' })],
        ['wrong rpID', pk.register({ challenge, origin: ORIGIN, rpIdOverride: 'evil.example' })],
        ['no user verification', pk.register({ challenge, origin: ORIGIN, uv: false })],
        ['other challenge', pk.register({ challenge: newChallenge(), origin: ORIGIN })],
        ['assertion type', pk.register({ challenge, origin: ORIGIN, type: 'webauthn.get' })],
    ]) {
        const res = await call('register/verify', { body: { token: INVITE, response }, challenge: opt.challengeCookie, gas });
        assert.equal(res.status, 400, label);
        assert.equal(res.json.error, 'VerificationFailed', label);
        assert.deepEqual(res.actions, [], label);
        assert.ok(deleted(res), label);
    }
    for (const body of [{ token: INVITE }, { token: INVITE, response: { id: 'x' } }, { response: good }, { token: 'bad.token', response: good }]) {
        const res = await call('register/verify', { body, challenge: opt.challengeCookie, gas });
        assert.ok(res.status === 400 || res.status === 410, JSON.stringify(body));
        assert.deepEqual(res.actions, []);
    }
    assert.equal(gas.state.invites.get(sha256(INVITE)).used, false, 'nothing consumed');
});

test('register/options: invalid invites, GAS failures and the Host header', async () => {
    const unknown = await call('register/options', { body: { token: randomBytes(32).toString('base64url') } });
    assert.equal(unknown.status, 410);
    assert.equal(unknown.challengeCookie, undefined);
    const malformed = await call('register/options', { body: { token: 'short' } });
    assert.equal(malformed.status, 410);
    assert.deepEqual(malformed.actions, []);
    const gas = world();
    gas.state.override.authPeekInvite = new Error(`down ${DUMMY_KEY} ${DUMMY_AUTH_KEY}`);
    const down = await call('register/options', { body: { token: INVITE }, gas });
    assert.equal(down.status, 503);
    assert.deepEqual(down.json, { error: 'Service Unavailable' });
    for (const s of [DUMMY_KEY, DUMMY_AUTH_KEY, INVITE]) assert.ok(down.logs.every(line => !line.includes(s)));
    // RP ID from WEBAUTHN_RP_ID even when the request names another host
    const evilHost = await call('register/options', { body: { token: INVITE }, host: 'evil.example' });
    assert.equal(evilHost.json.options.rp.id, RP_ID);
});

test('every passkey route fails closed (503, no GAS, no cookie) without WEBAUTHN_RP_ID / WEBAUTHN_ORIGIN / SESSION_SECRET', async () => {
    const session = await sessionOf(ADMIN);
    for (const env of [{ WEBAUTHN_RP_ID: undefined }, { WEBAUTHN_ORIGIN: undefined }, { WEBAUTHN_ORIGIN: 'http://kakeibo.example' }, { SESSION_SECRET: undefined }]) {
        for (const path of ['register/options', 'register/verify', 'login/options', 'login/verify', 'passkeys/add/options', 'passkeys/add/reauth', 'passkeys/add/verify']) {
            const res = await call(path, { body: { token: INVITE, password }, session, env });
            assert.equal(res.status, 503, `${path} ${JSON.stringify(env)}`);
            assert.deepEqual(res.actions, [], path);
            assert.equal(res.sessionCookie === undefined || res.sessionCookie === '', true, path);
            assert.ok(res.challengeCookie === undefined || res.challengeCookie === '', path);
        }
    }
});

// ---------------------------------------------------------------- login

async function loginOptions(gas) {
    const opt = await call('login/options', { gas });
    return { opt, challenge: opt.json.options.challenge, cookie: opt.challengeCookie };
}

test('passkey login: no GAS for options, then authGetCredential (+ challenge) -> verify -> pk session; the use record after the answer', async () => {
    const pk = createSoftPasskey({ rpID: RP_ID, userId: ADMIN.userId, counter: 5, synced: false });
    const gas = world({ credentials: [stored(pk)] });
    const { opt, challenge, cookie } = await loginOptions(gas);
    assert.equal(opt.status, 200);
    assert.deepEqual(opt.actions, [], 'options need no GAS round trip before the answer');
    assert.equal(opt.json.options.rpId, RP_ID);
    assert.equal(opt.json.options.userVerification, 'required');
    assert.ok(!opt.json.options.allowCredentials || opt.json.options.allowCredentials.length === 0, 'discoverable: no allowCredentials');
    assert.match(opt.cookies.get('kakeibo_webauthn').attrs, /Path=\/api\/auth/i);

    const response = pk.assert({ challenge, origin: ORIGIN, step: 1 });
    const ver = await call('login/verify', { body: { response, returnTo: '/yahoo/calendar' }, challenge: cookie, gas });
    assert.equal(ver.status, 200);
    assert.deepEqual(ver.json, { success: true, userId: ADMIN.userId, redirectTo: '/yahoo/calendar' });
    assert.ok(deleted(ver));
    assert.deepEqual(await readSession(ver.sessionCookie, ENV), { userId: ADMIN.userId, epoch: 2, sources: ['main', 'yahoo'], homeSource: 'main', amr: 'pk' });
    assert.match(ver.cookies.get('kakeibo_session').attrs, /HttpOnly/i);
    const strip = b => ({ ...b, key: undefined, authKey: undefined });
    assert.deepEqual(ver.bodies.map(strip), [
        { action: 'authGetCredential', credentialId: pk.id, challengeHash: sha256(challenge), key: undefined, authKey: undefined },
    ], 'one GAS round trip before the answer');
    assert.deepEqual(ver.deferredBodies.map(strip), [
        { action: 'authRecordCredentialUse', credentialId: pk.id, counter: 6, key: undefined, authKey: undefined },
    ], 'lastUsedAt / counter after the answer, without the (already spent) challenge');
    assert.ok([...ver.bodies, ...ver.deferredBodies].every(b => b.authKey === DUMMY_AUTH_KEY && b.key === DUMMY_KEY));
    assert.ok(gas.state.challenges.has(sha256(challenge)));
    assert.equal(gas.state.credentials.get(pk.id).counter, 6);
    // the login also unlocks the app lock (active cookie bound to this session's user and epoch)
    assert.ok(await isActiveTokenValid(ver.cookies.get('kakeibo_active').value, secret, { userId: ADMIN.userId, epoch: 2 }));
    assert.equal(await isActiveTokenValid(ver.cookies.get('kakeibo_active').value, secret, { userId: ADMIN.userId, epoch: 3 }), false);
});

test('login/options wakes GAS after its answer (GET ?action=version with key, never authKey), at most once a minute per instance', async () => {
    const gas = world();
    const route = await loadRoute('app/api/auth/login/options/route.ts', { env: ENV, upstream: gas.upstream });
    const res = await route.POST();
    assert.equal(res.status, 200);
    assert.equal(route.calls.length, 0, 'nothing before the answer');
    assert.equal(route.afterTasks.length, 1, 'the warm-up is scheduled after the answer');
    await route.runAfter();
    // the route's warm-up is shared by the process (earlier tests may have used
    // this minute's request); whatever it sent is a version GET with key only
    for (const [url, init] of route.calls) {
        assert.equal(init?.body, undefined);
        assert.equal(new URL(String(url)).searchParams.get('action'), 'version');
        assert.ok(!String(url).includes(DUMMY_AUTH_KEY));
    }
    const { createGasWarmUp } = await import('../lib/gas-auth.ts');
    const urls = [];
    const fetchImpl = async url => { urls.push(String(url)); return new Response('{"build":"x"}'); };
    const warm = createGasWarmUp(60_000);
    const env = { GAS_API_URL: 'http://localhost/synthetic-upstream', GAS_PROXY_SECRET: DUMMY_KEY, GAS_AUTH_PROXY_SECRET: DUMMY_AUTH_KEY };
    assert.equal(await warm({ env, fetchImpl, now: 1_000_000 }), true);
    assert.equal(await warm({ env, fetchImpl, now: 1_030_000 }), false, 'throttled');
    assert.equal(await warm({ env, fetchImpl, now: 1_060_000 }), true);
    assert.equal(urls.length, 2);
    const url = new URL(urls[0]);
    assert.equal(url.searchParams.get('action'), 'version');
    assert.equal(url.searchParams.get('key'), DUMMY_KEY);
    assert.ok(!urls[0].includes(DUMMY_AUTH_KEY), 'the auth secret never travels in a URL');
    // no URL: nothing; a transport error is swallowed
    assert.equal(await createGasWarmUp()({ env: {}, fetchImpl }), false);
    assert.equal(await createGasWarmUp()({ env, fetchImpl: async () => { throw new Error('down'); } }), true);
    // no key: GAS would refuse it, so nothing is sent
    const before = urls.length;
    assert.equal(await createGasWarmUp()({ env: { ...env, GAS_PROXY_SECRET: undefined }, fetchImpl }), false);
    assert.equal(urls.length, before);
});

test('GAS auth calls fail closed (NotConfigured, no request) without GAS_PROXY_SECRET or GAS_AUTH_PROXY_SECRET', async () => {
    const { callGasAuth, isGasAuthConfigured } = await import('../lib/gas-auth.ts');
    const full = { GAS_API_URL: 'http://localhost/synthetic-upstream', GAS_PROXY_SECRET: DUMMY_KEY, GAS_AUTH_PROXY_SECRET: DUMMY_AUTH_KEY };
    assert.equal(isGasAuthConfigured(full), true);
    let calls = 0;
    const fetchImpl = async () => { calls += 1; return new Response('{"success":true}'); };
    for (const missing of ['GAS_API_URL', 'GAS_PROXY_SECRET', 'GAS_AUTH_PROXY_SECRET']) {
        const env = { ...full, [missing]: undefined };
        assert.equal(isGasAuthConfigured(env), false, missing);
        assert.deepEqual(await callGasAuth('authListCredentials', {}, { env, fetchImpl }), { ok: false, error: 'NotConfigured' }, missing);
    }
    assert.equal(calls, 0);
});

test('a GAS build before challengeHash: the old blocking use record with challengeHash; replay refused', async () => {
    const pk = createSoftPasskey({ rpID: RP_ID, userId: YUKI.userId });
    const gas = world({ credentials: [stored(pk)] });
    gas.state.legacyGetCredential = true;
    const { challenge, cookie } = await loginOptions(gas);
    const response = pk.assert({ challenge, origin: ORIGIN });
    const first = await call('login/verify', { body: { response }, challenge: cookie, gas });
    assert.equal(first.status, 200);
    assert.deepEqual(first.actions, ['authGetCredential', 'authRecordCredentialUse']);
    assert.equal(first.bodies[1].challengeHash, sha256(challenge));
    assert.deepEqual(first.deferredActions, []);
    const replay = await call('login/verify', { body: { response }, challenge: cookie, gas });
    assert.equal(replay.status, 400);
    assert.equal(replay.json.error, 'ChallengeInvalid');
    assert.equal(replay.sessionCookie, undefined);
});

test('a busy GAS lock (challengeBusy): one round trip before the answer, the challenge recorded after it; a later replay is refused', async () => {
    const pk = createSoftPasskey({ rpID: RP_ID, userId: YUKI.userId });
    const gas = world({ credentials: [stored(pk)] });
    gas.state.busyLock = true;
    const { challenge, cookie } = await loginOptions(gas);
    const response = pk.assert({ challenge, origin: ORIGIN });
    const first = await call('login/verify', { body: { response }, challenge: cookie, gas });
    assert.equal(first.status, 200);
    assert.deepEqual(first.actions, ['authGetCredential']);
    assert.deepEqual(first.deferredBodies.map(b => [b.action, b.challengeHash]), [['authRecordCredentialUse', sha256(challenge)]]);
    gas.state.busyLock = false;
    const replay = await call('login/verify', { body: { response }, challenge: cookie, gas });
    assert.equal(replay.status, 400);
    assert.equal(replay.json.error, 'ChallengeInvalid');
});

test('a failed deferred use record (Busy) only logs; the login already answered', async () => {
    const pk = createSoftPasskey({ rpID: RP_ID, userId: YUKI.userId });
    const gas = world({ credentials: [stored(pk)] });
    gas.state.override.authRecordCredentialUse = { error: 'Busy' };
    const { challenge, cookie } = await loginOptions(gas);
    const res = await call('login/verify', { body: { response: pk.assert({ challenge, origin: ORIGIN }) }, challenge: cookie, gas });
    assert.equal(res.status, 200);
    assert.ok(res.sessionCookie);
    assert.deepEqual(res.deferredActions, ['authRecordCredentialUse']);
    assert.ok(res.logs.some(line => line.includes('authRecordCredentialUse failed (Busy)')));
    assert.ok(res.logs.every(line => !line.includes(challenge)));
});

test('a used challenge is refused (ChallengeReused): replaying the same assertion and cookie gives no session', async () => {
    const pk = createSoftPasskey({ rpID: RP_ID, userId: YUKI.userId }); // synced: counter stays 0
    const gas = world({ credentials: [stored(pk)] });
    const { challenge, cookie } = await loginOptions(gas);
    const response = pk.assert({ challenge, origin: ORIGIN });
    const first = await call('login/verify', { body: { response }, challenge: cookie, gas });
    assert.equal(first.status, 200);
    assert.equal(first.json.redirectTo, '/yuki');
    const replay = await call('login/verify', { body: { response }, challenge: cookie, gas });
    assert.equal(replay.status, 400);
    assert.equal(replay.json.error, 'ChallengeInvalid');
    assert.equal(replay.sessionCookie, undefined);
    assert.equal(replay.cookies.get('kakeibo_active'), undefined, 'a refused login does not unlock');
    assert.ok(deleted(replay));
});

test('a counter that does not increase is refused (cloned authenticator) and not recorded', async () => {
    const pk = createSoftPasskey({ rpID: RP_ID, userId: ADMIN.userId, counter: 10, synced: false });
    const gas = world({ credentials: [stored(pk)] });
    for (const counterOverride of [3, 10]) {
        const { challenge, cookie } = await loginOptions(gas);
        const res = await call('login/verify', { body: { response: pk.assert({ challenge, origin: ORIGIN, counterOverride }) }, challenge: cookie, gas });
        assert.equal(res.status, 401, String(counterOverride));
        assert.equal(res.json.error, 'VerificationFailed');
        assert.equal(res.sessionCookie, undefined);
        assert.deepEqual(res.actions, ['authGetCredential']);
    }
    assert.equal(gas.state.credentials.get(pk.id).counter, 10);
});

test('the userHandle must name the passkey owner (no login as someone else with my passkey)', async () => {
    const yukiPk = createSoftPasskey({ rpID: RP_ID, userId: YUKI.userId });
    const gas = world({ credentials: [stored(yukiPk)] });
    for (const [label, userHandle, actions] of [
        ['handle of another user', ADMIN.userId, ['authGetCredential']],
        ['no handle', null, []],
        ['not a userId', 'not a user id!', []],
    ]) {
        const { challenge, cookie } = await loginOptions(gas);
        const res = await call('login/verify', { body: { response: yukiPk.assert({ challenge, origin: ORIGIN, userHandle }) }, challenge: cookie, gas });
        assert.equal(res.status, 401, label);
        assert.equal(res.json.error, 'VerificationFailed', label);
        assert.equal(res.sessionCookie, undefined, label);
        assert.deepEqual(res.actions, actions, label);
    }
});

test('login refuses revoked passkeys, foreign keys, wrong origin / rpID and missing user verification', async () => {
    const pk = createSoftPasskey({ rpID: RP_ID, userId: ADMIN.userId });
    const attacker = createSoftPasskey({ rpID: RP_ID, userId: ADMIN.userId });
    attacker.id = pk.id; // claims the victim's credential id, signs with its own key
    const gas = world({ credentials: [stored(pk)] });
    for (const [label, make] of [
        ['foreign key', c => attacker.assert({ challenge: c, origin: ORIGIN })],
        ['wrong origin', c => pk.assert({ challenge: c, origin: 'https://evil.example' })],
        ['wrong rpID', c => pk.assert({ challenge: c, origin: ORIGIN, rpIdOverride: 'evil.example' })],
        ['no user verification', c => pk.assert({ challenge: c, origin: ORIGIN, uv: false })],
        ['other challenge', () => pk.assert({ challenge: newChallenge(), origin: ORIGIN })],
        ['registration type', c => pk.assert({ challenge: c, origin: ORIGIN, type: 'webauthn.create' })],
    ]) {
        const { challenge, cookie } = await loginOptions(gas);
        const res = await call('login/verify', { body: { response: make(challenge) }, challenge: cookie, gas });
        assert.equal(res.status, 401, label);
        assert.equal(res.sessionCookie, undefined, label);
        assert.deepEqual(res.actions, ['authGetCredential'], label);
    }
    gas.state.credentials.get(pk.id).revoked = true;
    const { challenge, cookie } = await loginOptions(gas);
    const revoked = await call('login/verify', { body: { response: pk.assert({ challenge, origin: ORIGIN }) }, challenge: cookie, gas });
    assert.equal(revoked.status, 401);
    assert.equal(revoked.json.error, 'VerificationFailed');
});

test('login refuses missing, expired and other-purpose challenges without calling GAS', async () => {
    const pk = createSoftPasskey({ rpID: RP_ID, userId: ADMIN.userId });
    const gas = world({ credentials: [stored(pk)] });
    const challenge = newChallenge();
    const response = pk.assert({ challenge, origin: ORIGIN });
    for (const [label, cookie] of [
        ['none', undefined],
        ['expired', await createChallengeToken(secret, { purpose: 'login', challenge, binding: '-' }, Date.now() - 301_000)],
        ['reauth purpose', await createChallengeToken(secret, { purpose: 'reauth', challenge, binding: ADMIN.userId })],
        ['add purpose', await createChallengeToken(secret, { purpose: 'add', challenge, binding: ADMIN.userId })],
        ['register purpose', await createChallengeToken(secret, { purpose: 'register', challenge, binding: sha256(INVITE) })],
        ['session token', await sessionOf(ADMIN)],
    ]) {
        const res = await call('login/verify', { body: { response }, challenge: cookie, gas });
        assert.equal(res.status, 400, label);
        assert.equal(res.json.error, 'ChallengeInvalid', label);
        assert.deepEqual(res.actions, [], label);
        assert.equal(res.sessionCookie, undefined, label);
    }
});

test('a failed use record (Busy) does not fail the login; returnTo is validated against the sources', async () => {
    const pk = createSoftPasskey({ rpID: RP_ID, userId: YUKI.userId });
    const gas = world({ credentials: [stored(pk)] });
    gas.state.legacyGetCredential = true; // the blocking record (old GAS build)
    for (const [returnTo, expected] of [['/yahoo', '/yuki'], ['//evil.example', '/yuki'], ['/calendar', '/calendar'], ['/settings/passkeys', '/settings/passkeys']]) {
        gas.state.override.authRecordCredentialUse = { error: 'Busy' };
        const { challenge, cookie } = await loginOptions(gas);
        const res = await call('login/verify', { body: { response: pk.assert({ challenge, origin: ORIGIN }), returnTo }, challenge: cookie, gas });
        assert.equal(res.status, 200, returnTo);
        assert.equal(res.json.redirectTo, expected, returnTo);
        assert.ok(res.logs.some(line => line.includes('authRecordCredentialUse failed (Busy)')));
        assert.ok(res.logs.every(line => !line.includes(challenge)));
    }
});

// ---------------------------------------------------------------- adding a passkey

async function reauthFlow({ gas, session, pk, user }) {
    const opt = await call('passkeys/add/options', { session, gas });
    assert.equal(opt.status, 200);
    assert.equal(opt.json.mode, 'reauth');
    const reauth = await call('passkeys/add/reauth', {
        body: { response: pk.assert({ challenge: opt.json.options.challenge, origin: ORIGIN, userHandle: user.userId }) },
        session, challenge: opt.challengeCookie, gas,
    });
    return { opt, reauth };
}

test('adding a passkey: re-authentication with an existing passkey, then a NEW challenge for the registration (purpose add)', async () => {
    const pk1 = createSoftPasskey({ rpID: RP_ID, userId: YUKI.userId });
    const gas = world({ credentials: [stored(pk1)] });
    const session = await sessionOf(YUKI);
    const { opt, reauth } = await reauthFlow({ gas, session, pk: pk1, user: YUKI });
    assert.deepEqual(opt.json.options.allowCredentials.map(c => c.id), [pk1.id], 'only the user\'s own passkeys');
    assert.equal(opt.json.options.userVerification, 'required');
    assert.ok(await readChallengeToken(opt.challengeCookie, secret, { purposes: ['reauth'], binding: YUKI.userId }));
    assert.deepEqual(opt.bodies, [{ action: 'authListCredentials', actorUserId: YUKI.userId, actorEpoch: 0, key: DUMMY_KEY, authKey: DUMMY_AUTH_KEY }]);

    assert.equal(reauth.status, 200);
    assert.deepEqual(reauth.actions, ['authGetCredential', 'authListCredentials']);
    assert.deepEqual(reauth.deferredActions, ['authRecordCredentialUse']);
    const regOptions = reauth.json.options;
    assert.notEqual(regOptions.challenge, opt.json.options.challenge, 'a new challenge');
    assert.equal(regOptions.user.id, b64u(YUKI.userId));
    assert.equal(regOptions.user.name, 'Yuki');
    assert.deepEqual(regOptions.excludeCredentials.map(c => c.id), [pk1.id]);
    assert.deepEqual(await readChallengeToken(reauth.challengeCookie, secret, { purposes: ['add'], binding: YUKI.userId }), { purpose: 'add', challenge: regOptions.challenge, binding: YUKI.userId });

    const pk2 = createSoftPasskey({ rpID: RP_ID, userId: YUKI.userId });
    const ver = await call('passkeys/add/verify', { body: { response: pk2.register({ challenge: regOptions.challenge, origin: ORIGIN }) }, session, challenge: reauth.challengeCookie, gas });
    assert.equal(ver.status, 200);
    assert.deepEqual(ver.json, { success: true, credentialCount: 2 });
    assert.ok(deleted(ver));
    const add = ver.bodies[0];
    assert.equal(add.action, 'authAddCredential');
    assert.equal(add.actorUserId, YUKI.userId);
    assert.equal(add.actorEpoch, 0);
    assert.equal(add.challengeHash, sha256(regOptions.challenge));
    assert.equal(add.bootstrap, undefined);
    assert.equal(add.credential.credentialId, pk2.id);
    assert.equal(gas.state.credentials.get(pk2.id).userId, YUKI.userId);
    assert.equal((await readSession(ver.sessionCookie, ENV)).amr, 'pk');
});

test('a password session of the migration period can no longer re-authenticate to upgrade itself (401, cookie deleted)', async () => {
    const pk1 = createSoftPasskey({ rpID: RP_ID, userId: ADMIN.userId });
    const gas = world({ credentials: [stored(pk1)] });
    const session = legacyPasswordSession(secret, ADMIN);
    const opt = await call('passkeys/add/options', { session, gas });
    assert.equal(opt.status, 401);
    assert.equal(opt.json.error, 'Unauthorized');
    assert.ok(deleted(opt, 'kakeibo_session'));
    assert.deepEqual(opt.actions, []);
});

test('re-authentication with another user\'s passkey is refused, even with a valid signature', async () => {
    const adminPk = createSoftPasskey({ rpID: RP_ID, userId: ADMIN.userId });
    const yukiPk = createSoftPasskey({ rpID: RP_ID, userId: YUKI.userId });
    const gas = world({ credentials: [stored(adminPk), stored(yukiPk)] });
    const session = await sessionOf(YUKI);
    for (const [label, userHandle, actions] of [['admin handle', ADMIN.userId, []], ['forged handle', YUKI.userId, ['authGetCredential']]]) {
        const opt = await call('passkeys/add/options', { session, gas });
        const res = await call('passkeys/add/reauth', {
            body: { response: adminPk.assert({ challenge: opt.json.options.challenge, origin: ORIGIN, userHandle }) },
            session, challenge: opt.challengeCookie, gas,
        });
        assert.equal(res.status, 401, label);
        assert.equal(res.json.error, 'VerificationFailed', label);
        assert.deepEqual(res.actions, actions, label);
        assert.ok(deleted(res), label);
        assert.equal(res.json.options, undefined);
    }
});

test('no passkey is added without the re-authentication challenge (reauth / login / foreign / expired cookies)', async () => {
    const pk1 = createSoftPasskey({ rpID: RP_ID, userId: YUKI.userId });
    const gas = world({ credentials: [stored(pk1)] });
    const session = await sessionOf(YUKI);
    const opt = await call('passkeys/add/options', { session, gas });
    const reauthChallenge = opt.json.options.challenge;
    const pk2 = createSoftPasskey({ rpID: RP_ID, userId: YUKI.userId });
    const signedOverReauth = pk2.register({ challenge: reauthChallenge, origin: ORIGIN });
    for (const [label, cookie] of [
        ['no cookie', undefined],
        ['the reauth cookie itself', opt.challengeCookie],
        ['login cookie', await createChallengeToken(secret, { purpose: 'login', challenge: reauthChallenge, binding: '-' })],
        ['add cookie of another user', await createChallengeToken(secret, { purpose: 'add', challenge: reauthChallenge, binding: ADMIN.userId })],
        ['expired add cookie', await createChallengeToken(secret, { purpose: 'add', challenge: reauthChallenge, binding: YUKI.userId }, Date.now() - 301_000)],
    ]) {
        const res = await call('passkeys/add/verify', { body: { response: signedOverReauth }, session, challenge: cookie, gas });
        assert.equal(res.status, 400, label);
        assert.equal(res.json.error, 'ChallengeInvalid', label);
        assert.deepEqual(res.actions, [], label);
    }
    // a valid add cookie, but the registration was made for another challenge
    const { reauth } = await reauthFlow({ gas, session, pk: pk1, user: YUKI });
    const res = await call('passkeys/add/verify', { body: { response: signedOverReauth }, session, challenge: reauth.challengeCookie, gas });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'VerificationFailed');
    assert.deepEqual(res.actions, []);
    assert.equal(gas.state.credentials.has(pk2.id), false);
});

test('the passkey add routes need a valid session (401, no GAS)', async () => {
    for (const path of ['passkeys/add/options', 'passkeys/add/reauth', 'passkeys/add/verify']) {
        for (const session of [undefined, 'forged', legacyPasswordSession(secret, ADMIN)]) {
            const res = await call(path, { body: { password }, session });
            assert.equal(res.status, 401, `${path} ${String(session).slice(0, 8)}`);
            assert.deepEqual(res.actions, [], path);
        }
    }
});

test('a revoked session (GAS SessionRevoked) gets 401 and its cookie deleted', async () => {
    const pk1 = createSoftPasskey({ rpID: RP_ID, userId: YUKI.userId });
    const gas = world({ credentials: [stored(pk1)] });
    const stale = await sessionOf({ ...YUKI, epoch: 7 });
    const res = await call('passkeys/add/options', { session: stale, gas });
    assert.equal(res.status, 401);
    assert.equal(res.json.error, 'Unauthorized');
    assert.ok(deleted(res, 'kakeibo_session'));
});

// ---------------------------------------------------------------- no password bootstrap (U6)

// A purpose=bootstrap challenge cookie as the removed route signed it (same
// derived key and format), to check nothing accepts it any more
function legacyBootstrapCookie(challenge, binding) {
    const issued = Math.floor(Date.now() / 1000);
    const payload = ['wa1', 'bootstrap', issued, issued + 300, challenge, binding].join('.');
    const key = createHmac('sha256', Buffer.from(secret, 'hex')).update('kakeibo/webauthn-challenge/v1').digest();
    return `${payload}.${createHmac('sha256', key).update(payload).digest('hex')}`;
}

test('no passkey, no add: options answer 403 NotAllowed (no password mode), whatever APP_PASSWORD is', async () => {
    for (const env of [{}, { APP_PASSWORD: undefined }]) {
        const gas = world();
        const opt = await call('passkeys/add/options', { session: await sessionOf(ADMIN), gas, env });
        assert.equal(opt.status, 403);
        assert.deepEqual(opt.json, { error: 'NotAllowed' });
        assert.equal(opt.challengeCookie, undefined);
        assert.deepEqual(opt.actions, ['authListCredentials']);
    }
});

test('an old bootstrap challenge cookie is refused everywhere (ChallengeInvalid, no GAS, never bootstrap: true)', async () => {
    const gas = world();
    const session = await sessionOf(ADMIN);
    const challenge = newChallenge();
    const cookie = legacyBootstrapCookie(challenge, ADMIN.userId);
    assert.equal(await readChallengeToken(cookie, secret, { purposes: ['add', 'reauth'], binding: ADMIN.userId }), null);
    const adminPk = createSoftPasskey({ rpID: RP_ID, userId: ADMIN.userId });
    const ver = await call('passkeys/add/verify', { body: { response: adminPk.register({ challenge, origin: ORIGIN }) }, session, challenge: cookie, gas });
    assert.equal(ver.status, 400);
    assert.equal(ver.json.error, 'ChallengeInvalid');
    assert.deepEqual(ver.actions, []);
    assert.ok(deleted(ver));
    const reauth = await call('passkeys/add/reauth', { body: { response: adminPk.assert({ challenge, origin: ORIGIN }) }, session, challenge: cookie, gas });
    assert.equal(reauth.status, 400);
    assert.equal(reauth.json.error, 'ChallengeInvalid');
    assert.equal(gas.state.credentials.size, 0);
    assert.ok(gas.state.bodies.every(b => b.bootstrap === undefined));
});

test('responses and logs never carry challenges, tokens, passwords or GAS secrets', async () => {
    const pk = createSoftPasskey({ rpID: RP_ID, userId: ADMIN.userId });
    const gas = world({ credentials: [stored(pk)] });
    const secrets = [DUMMY_KEY, DUMMY_AUTH_KEY, password, INVITE, secret];
    const results = [];
    // a transport error that echoes the GAS secrets (they are redacted)
    for (const action of ['authGetCredential', 'authPeekInvite', 'authListCredentials']) gas.state.override[action] = new Error(`boom ${DUMMY_KEY} ${DUMMY_AUTH_KEY}`);
    const { challenge, cookie } = await loginOptions(gas);
    results.push(await call('login/verify', { body: { response: pk.assert({ challenge, origin: ORIGIN }) }, challenge: cookie, gas }));
    results.push(await call('register/options', { body: { token: INVITE }, gas }));
    results.push(await call('passkeys/add/options', { body: { password }, session: await sessionOf(ADMIN), gas }));
    for (const res of results) {
        assert.equal(res.status, 503);
        assert.deepEqual(res.json, { error: 'Service Unavailable' });
        for (const s of [...secrets, challenge]) {
            assert.ok(res.logs.every(line => !line.includes(s)), res.logs.join(' | '));
        }
    }
});
