const http = require('node:http');
const { randomBytes, createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const origin = 'https://www.igrejaponte.com';
const apiUrl = origin + '/api/v1';
const requestPath = '/live-translation/oauth/token';

async function authorize(openExternal, request = fetch, signal) {
  signal?.throwIfAborted();
  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(32).toString('base64url');
  const server = http.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const host = '127.0.0.1:' + server.address().port;
  const redirect = 'http://' + host + '/oauth/callback';
  const page = new URL('/translation-app', origin);
  page.search = new URLSearchParams({
    client_id: 'ponte-windows',
    response_type: 'code',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    redirect_uri: redirect,
    state,
  }).toString();
  let timer, cancel;
  try {
    signal?.throwIfAborted();
    const code = await new Promise((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal?.addEventListener('abort', cancel, { once: true });
      timer = setTimeout(
        () => reject(Error('Autorização expirada. Tente conectar novamente.')),
        180000,
      );
      server.on('request', (req, res) => {
        let callback;
        try {
          callback = new URL(req.url, redirect);
        } catch {
          res.writeHead(400).end();
          return;
        }
        if (
          req.method !== 'GET' ||
          req.headers.host !== host ||
          callback.origin !== 'http://' + host ||
          callback.pathname !== '/oauth/callback' ||
          callback.searchParams.get('state') !== state
        ) {
          res.writeHead(400).end();
          return;
        }
        if (callback.searchParams.get('error') === 'access_denied') {
          res
            .writeHead(200, {
              'Content-Type': 'text/plain; charset=utf-8',
              'Cache-Control': 'no-store',
            })
            .end('Autorização cancelada. Pode fechar esta aba.');
          reject(Error('Autorização cancelada.'));
          return;
        }
        const value = callback.searchParams.get('code');
        if (!/^[a-f0-9]{64}$/.test(value || '')) {
          res.writeHead(400).end();
          return;
        }
        res
          .writeHead(200, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
          })
          .end('Pode fechar esta aba e voltar ao Ponte no computador.');
        resolve(value);
      });
      openExternal(page.href).catch(reject);
    });
    const response = await request(apiUrl + requestPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      body: new URLSearchParams({
        client_id: 'ponte-windows',
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        redirect_uri: redirect,
      }),
    });
    if (!response.ok)
      throw Error('A autorização expirou ou foi recusada. Conecte novamente.');
    const { access_token } = await response.json();
    if (!/^[a-f0-9]{64}$/.test(access_token || ''))
      throw Error('Autorização inválida.');
    return access_token;
  } finally {
    signal?.removeEventListener('abort', cancel);
    clearTimeout(timer);
    server.close();
    server.closeIdleConnections();
  }
}

function createDevice(file, storage, openExternal, grant = authorize) {
  let token, pending, removal;
  return {
    async load() {
      if (!storage.isEncryptionAvailable())
        throw Error('Proteção do Windows indisponível.');
      try {
        token = storage.decryptString(await fs.readFile(file));
      } catch {
        token = undefined;
      }
      if (!/^[a-f0-9]{64}$/.test(token || '')) token = undefined;
    },
    get configuration() {
      return token && { token, apiUrl, appOrigin: origin };
    },
    async invalidate(rejectedToken) {
      if (!token || token !== rejectedToken) return;
      token = undefined;
      removal = fs.rm(file, { force: true });
      await removal;
    },
    async connect(_openInPresenter, signal) {
      if (pending) return pending;
      pending = (async () => {
        await removal?.catch(() => {});
        const granted = await grant(openExternal, fetch, signal);
        const temporary = file + '.' + randomUUID();
        try {
          await fs.writeFile(temporary, storage.encryptString(granted), {
            flag: 'wx',
            mode: 0o600,
          });
          await fs.rename(temporary, file);
          token = granted;
        } finally {
          await fs.rm(temporary, { force: true });
        }
      })().finally(() => {
        pending = undefined;
      });
      return pending;
    },
  };
}
module.exports = { createDevice, authorize };
