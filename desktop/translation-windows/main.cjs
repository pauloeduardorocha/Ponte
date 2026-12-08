const { app, BrowserWindow, session, dialog, shell, Menu, powerMonitor, ipcMain } = require('electron');
const { createTranslationServer } = require('./server.cjs');
const path = require('node:path');
const { platform } = require('node:process');
const { isPrivateIPv4 } = require('./network-address.cjs');
const { createUpdateChecker } = require('./update-checker.cjs');
const version = require('./package.json').version;
let win, instance;
const checkUpdates = createUpdateChecker({ version, getWindow: () => win, dialog, shell });
app.whenReady().then(async () => {
  const directory = path.join(app.getPath('userData'), 'logs');
  const log = require('./diagnostics.cjs').createDiagnostics(directory);
  log('desktop.start', { version });
  const device = require('./desktop-oauth.cjs').createDevice(path.join(app.getPath('userData'), 'translation-device.bin'), require('electron').safeStorage, url => shell.openExternal(url));
  instance = createTranslationServer({ log, device });
  try {
    await device.load();
    await require('node:fs/promises').rm(path.join(app.getPath('userData'), 'gemini-key.bin'), { force: true });
    const info = await instance.listen();
    const presenterPage = new URL(info.presenterUrl);
    const presenterToken = presenterPage.hash.slice(1);
    presenterPage.hash = '';
    presenterPage.hostname = '127.0.0.1';
    ipcMain.handle('presenter:credential', event => {
      const frame = event.senderFrame;
      if (event.sender !== win?.webContents || !frame || frame.parent !== null || frame.url !== presenterPage.href) {
        log('presenter.credential-denied');
        return null;
      }
      return presenterToken;
    });
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => callback(contents === win?.webContents && permission === 'media'));
    win = new BrowserWindow({ title: 'Ponte · Tradução ao vivo — ' + version, icon: path.join(__dirname, platform === 'win32' ? 'app-icon.ico' : 'app-icon.png'), width: 1280, height: 960, minWidth: 1040, minHeight: 700, webPreferences: { preload: path.join(__dirname, 'presenter-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
    win.webContents.setWindowOpenHandler(({ url }) => {
      try {
        const link = new URL(url);
        const publicPage = link.pathname === '/share' || link.pathname === '/listen/' + instance.room;
        if (link.protocol === 'http:' && isPrivateIPv4(link.hostname) && link.port === String(instance.server.address().port) && publicPage && !link.username && !link.password && !link.search && !link.hash) void shell.openExternal(link.href).catch(() => dialog.showErrorBox('Não foi possível abrir', 'Copie o link de acesso direto ou use o QR code.'));
      } catch { /* untrusted navigation stays blocked */ }
      return { action: 'deny' };
    });
    win.webContents.on('preload-error', () => log('presenter.preload-error'));
    win.webContents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
      if (isMainFrame) log('presenter.load-failed', { code });
    });
    win.webContents.on('will-navigate', event => event.preventDefault());
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: 'Aplicativo', submenu: [
        { label: 'Sign in', click: () => instance.signInDevice() },
        { label: 'Sign out', click: () => void instance.signOutDevice() },
        { type: 'separator' },
        { role: 'quit', label: 'Sair' },
      ] },
      { label: 'Editar', submenu: [{ role: 'undo', label: 'Desfazer' }, { role: 'redo', label: 'Refazer' }, { type: 'separator' }, { role: 'cut', label: 'Recortar' }, { role: 'copy', label: 'Copiar' }, { role: 'paste', label: 'Colar' }, { role: 'selectAll', label: 'Selecionar tudo' }] },
      { label: 'Ajuda', submenu: [
        { label: 'Verificar atualizações…', click: () => void checkUpdates({ manual: true }) },
        { label: 'Abrir pasta de logs', click: async () => { if (await shell.openPath(directory)) dialog.showErrorBox('Logs indisponíveis', 'Não foi possível abrir a pasta de logs.'); } },
        { label: 'Versão ' + version, enabled: false },
      ] },
    ]));
    let closing = false;
    const suspend = () => { log('desktop.suspend'); win.close(); };
    powerMonitor.on('suspend', suspend);
    win.on('close', event => {
      event.preventDefault();
      if (closing) return;
      closing = true;
      powerMonitor.removeListener('suspend', suspend);
      log('desktop.close');
      win.hide();
      instance.close().finally(() => { win.destroy(); app.quit(); });
    });
    await win.loadURL(presenterPage.href);
    void checkUpdates();
  } catch (error) { dialog.showErrorBox('Não foi possível iniciar', error.code === 'EADDRINUSE' ? 'A porta 3210 já está em uso. Feche a outra instância do aplicativo.' : error.message); await instance.close(); app.quit(); }
});
app.on('window-all-closed', () => app.quit());
