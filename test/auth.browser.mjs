import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createSession, SESSION_TTL_SECONDS } from '../lib/session.ts';
import { createFakeGas } from './helpers/fake-gas-auth.mjs';
import { createSoftPasskey } from './helpers/soft-authenticator.mjs';
import { runBrowserChecks } from './statistics-search.browser.mjs';

async function listen(server, host = '127.0.0.1') {
    server.listen(0, host);
    await once(server, 'listening');
    return server.address().port;
}

async function until(condition, message) {
    for (let attempt = 0; attempt < 100; attempt++) {
        if (await condition()) return;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail(message);
}

// Set-Cookie headers of a fetch response: name -> { value, attributes }
function setCookies(response) {
    return new Map(response.headers.getSetCookie().map(line => {
        const [, name, value, attributes] = /^([^=]+)=([^;]*)(.*)$/.exec(line);
        return [name, { value, attributes }];
    }));
}

// The fake GAS over HTTP. The auth actions follow the contract of
// helpers/fake-gas-auth.mjs; lists are empty and writes succeed. Every request
// must carry this run's key, all but the warm-up authKey, and data requests the
// actor.
function createUpstream({ proxyKey, authKey, admin, gas }) {
    const calls = { auth: [], data: [], rejected: [] };
    const isActor = v => v.actorUserId === admin.userId && String(v.actorEpoch) === String(admin.epoch);
    const answer = (method, params, body) => {
        const { action } = params;
        const reject = () => { calls.rejected.push(`${method} ${action}`); return { error: 'Unauthorized' }; };
        if (params.key !== proxyKey) return reject();
        if (method === 'GET' && action === 'version') return gas.upstream(['version']);
        if (params.authKey !== authKey) return reject();
        if (method === 'POST' && String(action).startsWith('auth')) {
            calls.auth.push(action);
            return gas.upstream(['auth', { body }]);
        }
        if (!isActor(params)) return reject();
        calls.data.push(`${method} ${action ?? 'list'} ${params.source}`);
        return method === 'GET' ? [] : { success: true };
    };
    const server = createServer(async (request, response) => {
        let body = '';
        for await (const chunk of request) body += chunk;
        const params = request.method === 'GET'
            ? Object.fromEntries(new URL(request.url, 'http://upstream.invalid').searchParams)
            : JSON.parse(body || '{}');
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify(answer(request.method, params, body)));
    });
    return { server, calls };
}

// Passkey login from Node: login/options, then the soft authenticator's signed
// assertion to login/verify
async function nodePasskeyLogin(baseURL, passkey, returnTo) {
    const optionsResponse = await fetch(`${baseURL}/api/auth/login/options`, { method: 'POST' });
    assert.equal(optionsResponse.status, 200);
    const { options } = await optionsResponse.json();
    const challenge = setCookies(optionsResponse).get('kakeibo_webauthn');
    assert.ok(challenge?.value, 'login/options sets the challenge cookie');
    return fetch(`${baseURL}/api/auth/login/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: `kakeibo_webauthn=${challenge.value}` },
        body: JSON.stringify({ response: passkey.assert({ challenge: options.challenge, origin: baseURL }), returnTo }),
    });
}

// The user's flow in Chrome with a CDP virtual authenticator: invite
// registration -> logout -> automatic login. Leaves the page signed in.
async function runPasskeyBrowserChecks(page, baseURL, invite, gas) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('WebAuthn.enable', { enableUI: false });
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
        options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    });
    const runtimeErrors = [];
    page.on('pageerror', error => runtimeErrors.push(error.message));
    let assertions = 0;
    cdp.on('WebAuthn.credentialAsserted', () => { assertions++; });
    const authCookies = async () => (await page.context().cookies()).map(c => c.name).filter(name => ['kakeibo_session', 'kakeibo_active'].includes(name)).sort();

    await page.goto(`${baseURL}/invite#${invite}`);
    await page.getByRole('button', { name: 'パスキーを登録', exact: true }).click();
    await page.getByText('登録しました。', { exact: true }).waitFor();
    assert.equal(page.url(), `${baseURL}/invite`, 'the invite token is removed from the URL');
    const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
    assert.equal(credentials.length, 1, 'the browser holds one new passkey');
    const credentialId = Buffer.from(credentials[0].credentialId, 'base64').toString('base64url');
    assert.ok(gas.state.credentials.has(credentialId), 'GAS stored the browser passkey');
    assert.deepEqual([...gas.state.invites.values()].map(i => i.used), [true], 'the invite is consumed');
    await page.getByRole('button', { name: '家計簿を開く', exact: true }).click();
    await page.waitForURL(`${baseURL}/`);
    assert.deepEqual(await authCookies(), ['kakeibo_active', 'kakeibo_session'], 'registration signs in');

    await page.getByRole('link', { name: '管理', exact: true }).click();
    await page.waitForURL(`${baseURL}/manage`);
    const challengeReady = page.waitForResponse(`${baseURL}/api/auth/login/options`);
    await page.getByRole('button', { name: 'ログアウト', exact: true }).click();
    await page.waitForURL(`${baseURL}/login?loggedOut=1`);
    assert.deepEqual(await authCookies(), [], 'logout deletes both cookies');
    assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('kakeibo_'))), [], 'logout clears the device cache');
    // Challenge and passkey are available, so an automatic login would sign in within this wait
    assert.equal((await challengeReady).status(), 200);
    await page.waitForTimeout(1000);
    assert.equal(page.url(), `${baseURL}/login?loggedOut=1`);
    assert.equal(await page.getByRole('button', { name: '顔認証でログイン', exact: true }).isEnabled(), true);
    assert.equal(assertions, 0, 'no automatic login right after a logout');

    const landing = new URL((await page.goto(`${baseURL}/statistics`)).url());
    assert.equal(landing.pathname, '/login', 'signed out: the screen redirects to the login page');
    assert.equal(landing.searchParams.get('returnTo'), '/statistics');
    await page.waitForURL(`${baseURL}/statistics`);
    await page.getByRole('heading', { name: '統計', exact: true }).waitFor();
    assert.equal(assertions, 1, 'the login page used the passkey by itself');
    assert.deepEqual(await authCookies(), ['kakeibo_active', 'kakeibo_session']);
    await page.getByText('読み込み中…', { exact: true }).waitFor({ state: 'hidden' });
    assert.deepEqual(runtimeErrors, [], 'no browser runtime errors');
    return { removePasskeys: () => cdp.send('WebAuthn.clearCredentials', { authenticatorId }) };
}

export async function runSecurityAndFeatureChecks() {
    // Per-run credentials stay in memory. The app cannot reach the live GAS URL.
    const leftoverPassword = randomBytes(24).toString('hex'); // APP_PASSWORD stays set on Vercel; it must change nothing
    const secret = randomBytes(32).toString('hex');
    const proxyKey = randomBytes(24).toString('hex');
    const authKey = randomBytes(24).toString('hex');
    const invite = randomBytes(32).toString('base64url');
    const admin = { userId: 'u_admin_synthetic', displayName: 'Synthetic admin', role: 'admin', sources: ['main', 'yahoo'], homeSource: 'main', epoch: 0 };
    // The Node checks use this passkey; the browser registers its own by the invite
    const nodePasskey = createSoftPasskey({ rpID: 'localhost', userId: admin.userId });
    const gas = createFakeGas({
        authKey, users: [admin], invites: { [invite]: { userId: admin.userId } },
        credentials: [{ credentialId: nodePasskey.id, userId: admin.userId, publicKey: nodePasskey.cosePublicKey, counter: 0, transports: ['internal'] }],
    });
    const { server: upstream, calls } = createUpstream({ proxyKey, authKey, admin, gas });
    const upstreamPort = await listen(upstream);
    const reserve = createServer();
    const port = await listen(reserve, 'localhost');
    await new Promise(resolve => reserve.close(resolve));
    // localhost, not 127.0.0.1: an IP address cannot be a WebAuthn RP ID
    const baseURL = `http://localhost:${port}`;
    const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', 'localhost', '--port', String(port)], {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        env: {
            ...process.env, APP_PASSWORD: leftoverPassword, SESSION_SECRET: secret,
            GAS_PROXY_SECRET: proxyKey, GAS_AUTH_PROXY_SECRET: authKey, GAS_API_URL: `http://127.0.0.1:${upstreamPort}`,
            WEBAUTHN_RP_ID: 'localhost', WEBAUTHN_ORIGIN: baseURL, NODE_ENV: 'production',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let startupLog = '';
    for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => { startupLog = (startupLog + chunk).slice(-8000); });
    let browser;
    try {
        let ready = false;
        for (let attempt = 0; attempt < 150; attempt++) {
            if (server.exitCode !== null) throw new Error(`Local test server stopped: ${startupLog}`);
            try { ready = (await fetch(`${baseURL}/login`)).ok; } catch { /* Wait for listening. */ }
            if (ready) break;
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        assert.ok(ready, 'local server starts');
        const expired = await createSession(secret, { ...admin, amr: 'pk' }, Date.now() - (SESSION_TTL_SECONDS + 1) * 1000);
        const valid = await createSession(secret, { ...admin, amr: 'pk' });
        const tampered = valid.slice(0, -1) + (valid.endsWith('a') ? 'b' : 'a');
        for (const token of ['', 'authenticated', 'synthetic-test', expired, tampered]) {
            const headers = token ? { Cookie: `kakeibo_session=${token}` } : {};
            for (const path of ['/', '/statistics', '/calendar', '/manage', '/yahoo', '/yahoo/statistics', '/yahoo/calendar', '/yahoo/manage']) {
                const response = await fetch(baseURL + path, { headers, redirect: 'manual' });
                assert.equal(response.status, 307, `rejects invalid session on ${path}`);
                const location = new URL(response.headers.get('location'), baseURL);
                assert.equal(location.origin, baseURL, 'redirects stay on the WebAuthn origin');
                assert.equal(location.pathname, '/login');
                // not "locked": that would mean the session itself was accepted
                assert.equal(location.searchParams.get('reason'), 'session');
            }
            for (const method of ['GET', 'POST']) {
                const response = await fetch(`${baseURL}/api/expenses?source=yahoo`, {
                    method, headers, ...(method === 'POST' ? { body: '{}' } : {}), redirect: 'manual',
                });
                assert.equal(response.status, 401, `${method} rejects invalid session`);
                assert.deepEqual(await response.json(), { error: 'Unauthorized' });
            }
        }
        assert.deepEqual(calls, { auth: [], data: [], rejected: [] }, 'invalid requests never reach upstream');

        // The removed password login: 404 without a cookie, even for the leftover APP_PASSWORD
        for (const password of [leftoverPassword, randomBytes(16).toString('hex')]) {
            const removed = await fetch(`${baseURL}/api/auth/verify`, { method: 'POST', body: JSON.stringify({ password }) });
            assert.equal(removed.status, 404);
            assert.equal(removed.headers.get('set-cookie'), null);
        }
        assert.deepEqual(calls, { auth: [], data: [], rejected: [] }, 'the removed password login never reaches upstream');

        // Wrong passkeys: one GAS does not know, and the registered id signed by another key
        const unknown = createSoftPasskey({ rpID: 'localhost', userId: admin.userId });
        const forged = { assert: options => ({ ...unknown.assert(options), id: nodePasskey.id, rawId: nodePasskey.id }) };
        for (const passkey of [unknown, forged]) {
            const refused = await nodePasskeyLogin(baseURL, passkey);
            assert.equal(refused.status, 401);
            assert.deepEqual(await refused.json(), { error: 'VerificationFailed' });
            assert.deepEqual([...setCookies(refused).keys()], ['kakeibo_webauthn'], 'a refused login issues no session');
        }

        const login = await nodePasskeyLogin(baseURL, nodePasskey, '/statistics');
        assert.equal(login.status, 200);
        assert.deepEqual(await login.json(), { success: true, userId: admin.userId, redirectTo: '/statistics' });
        const issued = setCookies(login);
        for (const name of ['kakeibo_session', 'kakeibo_active']) {
            assert.ok(issued.get(name)?.value, `login issues ${name}`);
            assert.match(issued.get(name).attributes, /HttpOnly/);
            assert.match(issued.get(name).attributes, /Secure/);
            assert.match(issued.get(name).attributes, /SameSite=strict/i);
        }
        assert.match(issued.get('kakeibo_session').attributes, /Max-Age=2592000/);
        // authRecordCredentialUse runs after the answer
        await until(() => calls.auth.length >= 4, 'the passkey use is recorded');
        assert.deepEqual(calls, { auth: ['authGetCredential', 'authGetCredential', 'authGetCredential', 'authRecordCredentialUse'], data: [], rejected: [] });

        // App lock: the session cookie alone opens nothing
        const sessionOnly = `kakeibo_session=${issued.get('kakeibo_session').value}`;
        const locked = await fetch(`${baseURL}/statistics`, { headers: { Cookie: sessionOnly }, redirect: 'manual' });
        assert.equal(locked.status, 307);
        assert.equal(new URL(locked.headers.get('location'), baseURL).searchParams.get('reason'), 'locked');
        const lockedApi = await fetch(`${baseURL}/api/expenses?source=main`, { headers: { Cookie: sessionOnly } });
        assert.equal(lockedApi.status, 401);
        assert.deepEqual(await lockedApi.json(), { error: 'Locked' });

        const cookie = `${sessionOnly}; kakeibo_active=${issued.get('kakeibo_active').value}`;
        assert.equal((await fetch(`${baseURL}/statistics`, { headers: { Cookie: cookie }, redirect: 'manual' })).status, 200);
        // run: a query of its own, because the list cache (5 minutes, on disk in .next) outlives a run
        assert.equal((await fetch(`${baseURL}/api/expenses?source=main&run=${randomBytes(8).toString('hex')}`, { headers: { Cookie: cookie } })).status, 200);
        assert.equal((await fetch(`${baseURL}/api/expenses`, { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify({ action: 'addTransaction', source: 'main' }) })).status, 200);
        assert.deepEqual(calls.data, ['GET list main', 'POST addTransaction main'], 'authenticated requests reach only the local fake upstream');
        assert.deepEqual(calls.rejected, [], 'no upstream call lacks its secrets or (data) the actor');
        console.log('PASS security: 40 page redirects, 10 API rejections, zero unauthorized upstream calls, password login 404, wrong passkeys refused, real passkey login, app lock and signed-cookie API access');

        const { chromium } = await import('playwright');
        browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome' });
        const page = await browser.newPage();
        const { removePasskeys } = await runPasskeyBrowserChecks(page, baseURL, invite, gas);
        console.log('PASS browser passkey: invite registration, logout, automatic login with returnTo');
        const before = calls.data.length;
        console.log(await runBrowserChecks(page, baseURL, { removePasskeys }));
        assert.equal(calls.data.length, before, 'the feature checks use intercepted data only');
        assert.deepEqual(calls.rejected, []);
    } catch (error) {
        console.error(`Local test server log (tail):\n${startupLog}`);
        throw error;
    } finally {
        await browser?.close();
        if (server.exitCode === null) {
            const stopped = once(server, 'exit');
            server.kill('SIGTERM');
            await stopped;
        }
        upstream.closeAllConnections();
        await new Promise(resolve => upstream.close(resolve));
    }
}

if (process.argv.includes('--run')) await runSecurityAndFeatureChecks();
