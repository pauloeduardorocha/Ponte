const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { authorize, createDevice } = require('./desktop-oauth.cjs');
const { TranslationBridge } = require('./bridge.cjs');

test('only the matching loopback state completes authorization and exchanges the PKCE verifier', async () => {
  let challenge, redirect;
  const token = 'b'.repeat(64),
    code = 'c'.repeat(64);
  const result = await authorize(
    async (link) => {
      const page = new URL(link);
      assert.equal(page.origin, 'https://www.igrejaponte.com');
      challenge = page.searchParams.get('code_challenge');
      redirect = page.searchParams.get('redirect_uri');
      const callback = new URL(redirect);
      callback.search = new URLSearchParams({ code, state: 'wrong' });
      assert.equal((await fetch(callback)).status, 400);
      callback.searchParams.set('state', page.searchParams.get('state'));
      assert.equal((await fetch(callback)).status, 200);
    },
    async (url, options) => {
      const body = Object.fromEntries(options.body);
      assert.equal(
        new URL(url).pathname,
        '/api/v1/live-translation/oauth/token',
      );
      assert.equal(options.redirect, 'error');
      assert.equal(body.code, code);
      assert.equal(body.redirect_uri, redirect);
      assert.equal(
        createHash('sha256').update(body.code_verifier).digest('base64url'),
        challenge,
      );
      return Response.json({ access_token: token });
    },
  );
  assert.equal(result, token);
});

test('cancelling a pending sign-in closes its callback listener', async () => {
  const controller = new AbortController();
  let callback;
  await assert.rejects(
    authorize(
      async (link) => {
        callback = new URL(link).searchParams.get('redirect_uri');
        controller.abort();
      },
      () => assert.fail('A cancelled sign-in must not exchange a code'),
      controller.signal,
    ),
    { name: 'AbortError' },
  );
  assert.ok(callback);
  await assert.rejects(fetch(callback), TypeError);
});

test('Windows authorization survives reopening and simultaneous clicks share one approval', async (t) => {
  const fs = require('node:fs/promises'),
    path = require('node:path');
  const dir = await fs.mkdtemp(
    path.join(require('node:os').tmpdir(), 'ponte-device-'),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'device.bin'),
    granted = 'a'.repeat(64);
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (value) =>
      Buffer.from(Buffer.from(value).toString('base64')),
    decryptString: (bytes) =>
      Buffer.from(bytes.toString(), 'base64').toString(),
  };
  let approvals = 0;
  const device = createDevice(file, storage, null, async () => {
    approvals++;
    return granted;
  });
  await device.load();
  assert.equal(device.configuration, undefined);
  await Promise.all([device.connect(), device.connect()]);
  assert.equal(approvals, 1);
  assert.ok(!(await fs.readFile(file)).includes(granted));
  const reopened = createDevice(file, storage, null);
  await reopened.load();
  assert.equal(reopened.configuration.token, granted);
  await reopened.invalidate('b'.repeat(64));
  assert.equal(reopened.configuration.token, granted);
  await reopened.invalidate(granted);
  assert.equal(reopened.configuration, undefined);
  const afterRevocation = createDevice(file, storage, null);
  await afterRevocation.load();
  assert.equal(afterRevocation.configuration, undefined);
});

test('each channel connection requests a fresh token and stopping discards a late response', async () => {
  const events = [],
    bridge = new TranslationBridge((m) => events.push(m));
  let calls = 0;
  bridge.connect = (token) => events.push(token);
  const issue = async () => 'auth_tokens/' + ++calls;
  bridge.start(issue);
  await new Promise(setImmediate);
  bridge.start(issue);
  await new Promise(setImmediate);
  bridge.start(issue);
  bridge.stop();
  await new Promise(setImmediate);
  assert.deepEqual(events, ['auth_tokens/1', 'auth_tokens/2']);
});
