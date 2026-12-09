const path = require('path');
const fs = require('fs');
const os = require('os');
const { pathToFileURL } = require('url');

// powershell.exe por caminho absoluto (nunca resolvido pelo PATH/pasta atual)
const POWERSHELL_EXE = path.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

// Log de diagnóstico. Fica em memória até se saber se o app está elevado:
// - não elevado: ~/checkup_app.log (o que estava em memória é gravado primeiro);
// - elevado: só memória (processo elevado não escreve no perfil; memory.md seção 7).
const logFile = path.join(os.homedir(), 'checkup_app.log');
const LOG_MEMORY_MAX = 1000;
const logMemory = [];
let logMode = 'pending'; // pending | file | memory
function appendLogFile(text) {
  try {
    try { if (fs.lstatSync(logFile).isSymbolicLink()) return; } catch (_) {}
    fs.appendFileSync(logFile, text);
  } catch (_) {}
}
function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  if (logMode === 'file') { appendLogFile(line); return; }
  logMemory.push(line);
  while (logMemory.length > LOG_MEMORY_MAX) logMemory.shift();
}
function setLogElevation(elevated) {
  if (logMode !== 'pending') return;
  logMode = elevated === false ? 'file' : 'memory';
  if (logMode === 'file' && logMemory.length) { appendLogFile(logMemory.join('')); logMemory.length = 0; }
}

// 1. Trata casos onde o ambiente/terminal injetou ELECTRON_RUN_AS_NODE=1 (ex: VS Code / IDEs).
//    Só faz diferença em desenvolvimento: no pacote o fuse RunAsNode está desligado (o binário
//    ignora a variável e já sobe como Electron, process.type === 'browser'); aí só limpa a variável
//    para ela não vazar para os processos filhos.
if (process.env.ELECTRON_RUN_AS_NODE && process.type === 'browser') {
  delete process.env.ELECTRON_RUN_AS_NODE;
} else if (process.env.ELECTRON_RUN_AS_NODE) {
  log('Detectado ELECTRON_RUN_AS_NODE=1. Reiniciando processo sem essa flag...');
  const { spawn } = require('child_process');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  let targetBinary = process.execPath;
  let args = process.argv.slice(1);

  try {
    const electron = require('electron');
    if (typeof electron === 'string') {
      targetBinary = electron;
    }
  } catch (_) {}

  const child = spawn(targetBinary, args, {
    stdio: 'ignore',
    env,
    detached: true
  });
  child.unref();
  process.exit(0);
}

// 2. Importação do Electron e captura de erros globais
const electron = require('electron');
const { app, BrowserWindow, ipcMain, shell } = electron;
const coreTrust = require('./src/main/coreTrust');
const operations = require('./src/main/operations');
const { registerIpcHandlers } = require('./src/main/ipc');
const ps = require('./src/main/ps');
const snapshot = require('./src/main/snapshot');
const audit = require('./src/main/audit');
const { TelemetryService } = require('./src/main/telemetry');

process.on('uncaughtException', (err) => {
  log(`Uncaught Exception: ${err && (err.stack || err.message || err)}`);
});

process.on('unhandledRejection', (reason) => {
  log(`Unhandled Rejection: ${reason && (reason.stack || reason.message || reason)}`);
});

log(`Iniciando CheckUP Windows (PID: ${process.pid}, isPackaged: ${app.isPackaged})`);

// 3. Garantir instância única (Single Instance Lock)
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  log('Outra instância já está em execução. Encerrando esta...');
  app.quit();
  process.exit(0);
}

app.on('second-instance', () => {
  log('Segunda instância disparada; trazendo janela existente para frente.');
  const windows = BrowserWindow.getAllWindows();
  if (windows.length > 0) {
    const win = windows[0];
    if (win.isMinimized()) win.restore();
    win.focus();
    win.show();
  }
});

// Relança o binário atual elevado. Na versão portátil (PORTABLE_EXECUTABLE_FILE) é recusado: o app
// roda extraído em %TEMP%\checkup-windows, pasta gravável pelo usuário (o canal IPC já recusa antes,
// com a orientação para usar o instalador; ver PORTABLE_RELAUNCH_HINT em src/main/ipc.js).
async function relaunchAsAdmin() {
  if (process.env.PORTABLE_EXECUTABLE_FILE) return { ok: false, portable: true, error: 'Relançamento indisponível na versão portátil.' };
  try {
    const { spawn } = require('child_process');
    // O PowerShell trata ' e as aspas tipográficas U+2018..U+201B como aspa simples:
    // dobra cada uma (o par vira um caractere literal) para não fechar a string.
    const psQuote = (s) => `'${String(s).replace(/['‘’‚‛]/g, '$&$&')}'`;
    const exePath = process.execPath;
    // Em dev, o argumento é a pasta do app (pode conter espaço, ex.: "Projeto CheckUP"):
    // envolvemos em aspas duplas dentro da string PowerShell de aspas simples.
    // Barras invertidas finais são dobradas para não escaparem a aspa de fechamento (CommandLineToArgvW).
    if (!app.isPackaged && /["\r\n\0]/.test(__dirname)) {
      return { ok: false, error: 'Caminho do aplicativo inválido para relançamento.' };
    }
    const argLine = app.isPackaged ? '' : `"${__dirname.replace(/(\\+)$/, '$1$1')}"`;
    const psCmd = [
      "$ErrorActionPreference = 'Stop'",
      'try {',
      argLine
        ? `  Start-Process -FilePath ${psQuote(exePath)} -ArgumentList ${psQuote(argLine)} -Verb RunAs | Out-Null`
        : `  Start-Process -FilePath ${psQuote(exePath)} -Verb RunAs | Out-Null`,
      '  exit 0',
      '} catch {',
      '  $e = $_.Exception',
      '  if ($e.NativeErrorCode -eq 1223) { exit 1223 }',
      '  if ($e.InnerException -and $e.InnerException.NativeErrorCode -eq 1223) { exit 1223 }',
      '  exit 1',
      '}'
    ].join('\n');
    const encoded = Buffer.from(psCmd, 'utf16le').toString('base64');

    // Libera o lock de instância única antes, para a instância elevada não se encerrar ao subir
    app.releaseSingleInstanceLock();

    const code = await new Promise((resolve) => {
      const child = spawn(POWERSHELL_EXE, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], {
        windowsHide: true,
        stdio: 'ignore'
      });
      child.on('error', () => resolve(-1));
      child.on('exit', (c) => resolve(c));
    });

    if (code === 0) {
      setTimeout(() => app.quit(), 300);
      return { ok: true };
    }
    // Elevação não aconteceu: recupera o lock para manter a instância única
    app.requestSingleInstanceLock();
    return { ok: false, error: code === 1223 ? 'Elevação cancelada pelo usuário.' : 'Não foi possível relançar como Administrador.' };
  } catch (err) {
    try { app.requestSingleInstanceLock(); } catch (_) {}
    return { ok: false, error: err.message };
  }
}

// 4. Handlers IPC: um canal por operação, whitelist, validação estrita e checagem do remetente
//    (src/main/ipc.js). Nenhum canal aceita comando arbitrário.
const htmlPath = path.join(__dirname, 'src', 'index.html');
const allowedUrl = pathToFileURL(htmlPath).href;
let mainWindow = null;
coreTrust.init(app);
operations.init({ app, shell });
// Snapshot consolidado: identidade (elevado/SID) vem do mesmo PowerShell das demais seções
snapshot.init();
audit.init({ isAppElevated: ps.isAppElevated });
// Destino do log: arquivo no perfil só se o app NÃO estiver elevado (erro = trata como elevado)
ps.isAppElevated().then((el) => setLogElevation(el === true), () => setLogElevation(true));
const telemetry = new TelemetryService({ log });
if (ipcMain) {
  const channels = registerIpcHandlers({
    app,
    getAllowedUrl: () => allowedUrl,
    getMainWindow: () => mainWindow,
    relaunchAsAdmin,
    log
  });
  log(`Canais IPC registrados: ${channels.length}`);
}

// 5. Reloader apenas em desenvolvimento
if (!app.isPackaged) {
  try {
    require('electron-reloader')(module, {
      ignore: [/relatorios/, /historico/, /core/]
    });
  } catch (_) {}
}

// 6. Criação e exibição da Janela Principal
function createWindow() {
  log('Criando BrowserWindow...');
  const iconPath = path.join(__dirname, 'src', 'assets', 'icons', 'exame.png');

  const win = new BrowserWindow({
    width: 1100,
    height: 700,
    minWidth: 760,
    minHeight: 560,
    backgroundColor: '#0d0c0f',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'src', 'preload.js'),
      // Renderer isolado: sem Node, sandbox do Chromium e contexto separado do preload.
      // Toda operação de sistema passa por window.checkupAPI (src/preload.js) -> ipcMain (src/main/ipc.js).
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      spellcheck: false
    }
  });

  mainWindow = win;
  // Telemetria: um PowerShell persistente, pausado com a janela oculta/minimizada
  telemetry.attach(win);
  win.on('closed', () => { if (mainWindow === win) mainWindow = null; });

  // Blindagem de WebContents: só a URL exata do index.html do app; nada de popups (B9-03)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const blockForeignNavigation = (event, targetUrl) => {
    if (targetUrl !== allowedUrl) {
      log(`Bloqueada tentativa de navegação: ${targetUrl}`);
      event.preventDefault();
    }
  };
  win.webContents.on('will-navigate', blockForeignNavigation);
  win.webContents.on('will-redirect', blockForeignNavigation);
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());

  win.once('ready-to-show', () => {
    log('Evento ready-to-show emitido. Exibindo janela...');
    win.show();
  });

  // Fallback de segurança: se ready-to-show demorar mais de 1.5s, força a exibição da janela
  setTimeout(() => {
    if (win && !win.isDestroyed() && !win.isVisible()) {
      log('Fallback timeout atingido. Forçando exibição da janela...');
      win.show();
    }
  }, 1500);

  win.loadFile(htmlPath).catch((err) => {
    log(`Erro ao carregar index.html (${htmlPath}): ${err.message}`);
  });

  win.setMenuBarVisibility(false);
}

app.whenReady().then(() => {
  log('app.whenReady() concluído com sucesso.');
  // UM PowerShell para tudo que a abertura e a aba Otimização consultam (cache com TTL)
  snapshot.prefetch(['identity', 'security', 'disk', 'battery', 'processes', 'startup', 'wasted']);
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', () => telemetry.stop());

app.on('window-all-closed', () => {
  log('Todas as janelas fechadas. Encerrando app.');
  if (process.platform !== 'darwin') {
    app.quit();
  }
});