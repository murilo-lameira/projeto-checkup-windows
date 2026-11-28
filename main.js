const path = require('path');
const fs = require('fs');
const os = require('os');
const { pathToFileURL } = require('url');

// powershell.exe por caminho absoluto (nunca resolvido pelo PATH/pasta atual)
const POWERSHELL_EXE = path.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

// Log de diagnóstico persistente no diretório do usuário
const logFile = path.join(os.homedir(), 'checkup_app.log');
function log(msg) {
  try {
    fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${msg}\n`);
  } catch (_) {}
}

// 1. Trata casos onde o ambiente/terminal injetou ELECTRON_RUN_AS_NODE=1 (ex: VS Code / IDEs)
if (process.env.ELECTRON_RUN_AS_NODE) {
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
const { app, BrowserWindow, ipcMain } = electron;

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

// Letras de unidades de rede mapeadas (Win32_LogicalDisk DriveType=4), consultadas uma vez.
// Resolve { ok, letters:Set<'X:'> }; ok=false quando a consulta falhou (aí só a unidade do sistema é aceita).
let networkDrivesPromise = null;
function getNetworkDriveLetters() {
  if (networkDrivesPromise) return networkDrivesPromise;
  networkDrivesPromise = new Promise((resolve) => {
    try {
      const { execFile } = require('child_process');
      const ps = "Get-CimInstance -ClassName Win32_LogicalDisk -Filter 'DriveType=4' -ErrorAction Stop | ForEach-Object { $_.DeviceID }";
      execFile(POWERSHELL_EXE, ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 15000 }, (err, stdout) => {
        if (err) return resolve({ ok: false, letters: new Set() });
        const letters = new Set(String(stdout || '').split(/\r?\n/)
          .map(s => s.trim().toUpperCase())
          .filter(s => /^[A-Z]:$/.test(s)));
        resolve({ ok: true, letters });
      });
    } catch (_) {
      resolve({ ok: false, letters: new Set() });
    }
  });
  return networkDrivesPromise;
}

// Executável do relançamento: o .exe portátil original (validado) ou o binário atual
function resolveRelaunchExecutable() {
  const portable = process.env.PORTABLE_EXECUTABLE_FILE;
  if (app.isPackaged && typeof portable === 'string' && portable) {
    try {
      if (path.win32.isAbsolute(portable) && /^[a-zA-Z]:\\/.test(portable) &&
          /\.exe$/i.test(portable) && !/["\r\n\0]/.test(portable) && fs.statSync(portable).isFile()) {
        return portable;
      }
      log(`PORTABLE_EXECUTABLE_FILE inválido ignorado: ${portable}`);
    } catch (_) {
      log(`PORTABLE_EXECUTABLE_FILE inexistente ignorado: ${portable}`);
    }
  }
  return process.execPath;
}

// 4. Handlers IPC com sanitização estrita de entrada (B9-03)
if (ipcMain) {
  // Pré-carrega o cache de unidades de rede sem bloquear a inicialização
  getNetworkDriveLetters();

  ipcMain.removeHandler('get-file-icon');
  ipcMain.handle('get-file-icon', async (event, filePath) => {
    try {
      if (typeof filePath !== 'string' || !filePath.trim()) return null;
      const cleanPath = filePath.trim();
      if (cleanPath.includes('\0')) return null;
      // Recusa caminhos UNC (\\servidor, //servidor, \\?\) e relativos: só aceita "X:\..." ou "X:/..."
      if (cleanPath.startsWith('\\\\') || cleanPath.startsWith('//')) return null;
      if (!/^[a-zA-Z]:[\\/]/.test(cleanPath) || !path.win32.isAbsolute(cleanPath)) return null;
      // Recusa unidades de rede mapeadas (evita autenticação SMB/NTLM disparada por um ícone)
      const drive = cleanPath.slice(0, 2).toUpperCase();
      const net = await getNetworkDriveLetters();
      if (net.ok) {
        if (net.letters.has(drive)) return null;
      } else {
        const sysDrive = String(process.env.SystemDrive || 'C:').toUpperCase();
        if (drive !== sysDrive) return null;
      }
      const root = path.win32.parse(cleanPath).root;
      if (!root) return null;
      try { if (!fs.statSync(root).isDirectory()) return null; } catch (_) { return null; }
      const icon = await app.getFileIcon(cleanPath, { size: 'small' });
      return icon.toDataURL();
    } catch (_) {
      return null;
    }
  });

  ipcMain.removeHandler('relaunch-as-admin');
  ipcMain.handle('relaunch-as-admin', async () => {
    try {
      const { spawn } = require('child_process');
      // O PowerShell trata ' e as aspas tipográficas U+2018..U+201B como aspa simples:
      // dobra cada uma (o par vira um caractere literal) para não fechar a string.
      const psQuote = (s) => `'${String(s).replace(/['‘’‚‛]/g, '$&$&')}'`;
      // Portable do electron-builder: relança o .exe portátil original, não a cópia extraída em %TEMP%
      const exePath = resolveRelaunchExecutable();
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
  });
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
    backgroundColor: '#0d0c0f',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'src', 'preload.js'),
      nodeIntegration: true,
      contextIsolation: false,
      sandbox: false,
      webviewTag: false,
      enableRemoteModule: false
    }
  });

  const htmlPath = path.join(__dirname, 'src', 'index.html');
  const allowedUrl = pathToFileURL(htmlPath).href;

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
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  log('Todas as janelas fechadas. Encerrando app.');
  if (process.platform !== 'darwin') {
    app.quit();
  }
});