'use strict';
// =====================================================================
// CheckUP Windows - Execução de PowerShell no processo principal
// Toda construção de comando PowerShell, elevação (UAC) e leitura de arquivos de status
// mora aqui. O renderer (sandbox + contextIsolation) nunca monta comando nenhum.
// =====================================================================
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const SYSTEM_ROOT_DIR = /^[a-zA-Z]:\\[^"\r\n\0]*$/.test(String(process.env.SystemRoot || ''))
  ? process.env.SystemRoot
  : (process.env.windir && /^[a-zA-Z]:\\[^"\r\n\0]*$/.test(process.env.windir) ? process.env.windir : 'C:\\Windows');
const SYSTEM32_DIR = path.win32.join(SYSTEM_ROOT_DIR, 'System32');
// powershell.exe por caminho absoluto (nunca resolvido pelo PATH/pasta atual)
const POWERSHELL_EXE = path.win32.join(SYSTEM32_DIR, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const SCHTASKS_EXE = path.win32.join(SYSTEM32_DIR, 'schtasks.exe');
const TASKLIST_EXE = path.win32.join(SYSTEM32_DIR, 'tasklist.exe');
const TASKKILL_EXE = path.win32.join(SYSTEM32_DIR, 'taskkill.exe');

// Limite prático da linha de comando do CreateProcess (32767) com folga. A linha do processo
// elevado vai para o launcher por variável de ambiente (não é codificada duas vezes).
const MAX_ELEVATED_CMDLINE = 30000;
const ELEVATED_ARGS_ENV = 'CHECKUP_ELEVATED_ARGLINE';

const ELEVATED_STATUS_DIR_RE = /^checkup-[0-9a-f]{32}$/;
// Só SIDs de conta local/domínio (S-1-5-21-...): nunca grupos como Everyone ou Users
const USER_SID_RE = /^S-1-5-21(-\d{1,10}){4}$/;

// O PowerShell aceita ' e as aspas tipográficas U+2018..U+201B como aspa simples:
// cada uma é dobrada (o par vira um caractere literal dentro da string).
function psSingleQuote(value) {
  return `'${String(value).replace(/['\u2018\u2019\u201A\u201B]/g, '$&$&')}'`;
}

// Aspas duplas para um argumento de linha de comando (regras do CommandLineToArgvW)
function cmdArgQuote(value) {
  const s = String(value);
  if (s.includes('"') || /[\r\n\0]/.test(s)) throw new Error('Argumento inválido para linha de comando.');
  return `"${s.replace(/(\\+)$/, '$1$1')}"`;
}

function encodePs(script) {
  return Buffer.from(String(script), 'utf16le').toString('base64');
}

// Resolve { err, stdout, stderr, code } (nunca rejeita). code = exit code numérico ou null.
function runExecFile(file, args, options = {}) {
  return new Promise((resolve) => {
    try {
      execFile(file, args, { windowsHide: true, maxBuffer: 1024 * 1024 * 10, ...options }, (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : null) : 0;
        const timedOut = !!(err && err.killed && err.code == null);
        resolve({ err: err || null, stdout: stdout || '', stderr: stderr || '', code, timedOut });
      });
    } catch (err) {
      resolve({ err, stdout: '', stderr: '', code: null, timedOut: false });
    }
  });
}

// Script PowerShell (sem elevação) via -EncodedCommand: imune a reinterpretação pelo cmd.exe
function runPowerShellEncoded(script, options = {}) {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodePs(script)];
  return runExecFile(POWERSHELL_EXE, args, { maxBuffer: options.maxBuffer || (1024 * 1024 * 10), timeout: options.timeout || 0 });
}

// Executa um .ps1 com o token atual (sem -Verb RunAs). Resolve { code, timedOut, error }.
async function runUnelevatedFile(scriptPath, extraArgs, { timeout = 0 } = {}) {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath].concat(extraArgs);
  const r = await runExecFile(POWERSHELL_EXE, args, { timeout, maxBuffer: 1024 * 1024 * 5 });
  return { code: r.err ? r.code : 0, timedOut: r.timedOut, error: r.err };
}

// Launcher NÃO elevado: lê a linha de comando do processo elevado da variável de ambiente,
// pede UAC, espera o processo elevado e repassa o exit code. Exit 1223 = UAC cancelado.
function buildElevatedLauncher() {
  return [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    `    $argLine = [Environment]::GetEnvironmentVariable('${ELEVATED_ARGS_ENV}', 'Process')`,
    '    if ([string]::IsNullOrWhiteSpace($argLine)) { exit 1 }',
    // Caminho absoluto: o processo elevado nunca resolve powershell.exe pelo PATH/pasta atual
    "    $psExe = Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'",
    '    $p = Start-Process -FilePath $psExe -ArgumentList $argLine -Verb RunAs -WindowStyle Hidden -Wait -PassThru',
    '    if ($null -eq $p) { exit 1 }',
    '    exit $p.ExitCode',
    '} catch {',
    '    $e = $_.Exception',
    '    $native = if ($e.InnerException -and $e.InnerException.NativeErrorCode) { $e.InnerException.NativeErrorCode } elseif ($e.NativeErrorCode) { $e.NativeErrorCode } else { 0 }',
    '    if ($native -eq 1223) { exit 1223 }',
    '    exit 1',
    '}'
  ].join('\n');
}

// Linha de comando do powershell.exe elevado rodando um script inline (-EncodedCommand).
// Nunca grava o script em disco: se não couber na linha de comando, falha.
function buildElevatedScriptArgLine(script) {
  const argLine = `-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand ${encodePs(script)}`;
  if (argLine.length > MAX_ELEVATED_CMDLINE) throw new Error('Script elevado grande demais para a linha de comando.');
  return argLine;
}

// Executa argLine elevado. Resolve { code, timedOut, error } (nunca rejeita).
async function runElevated(argLine, { timeout = 0 } = {}) {
  if (typeof argLine !== 'string' || !argLine || argLine.length > MAX_ELEVATED_CMDLINE || /[\r\n\0]/.test(argLine)) {
    return { code: 1, timedOut: false, error: new Error('Linha de comando elevada inválida.') };
  }
  const env = { ...process.env, [ELEVATED_ARGS_ENV]: argLine };
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', encodePs(buildElevatedLauncher())];
  const r = await runExecFile(POWERSHELL_EXE, args, { timeout, env, maxBuffer: 1024 * 1024 * 5 });
  return { code: r.err ? r.code : 0, timedOut: r.timedOut, error: r.err };
}

// Executa um script inline elevado (sem dot-source de nada). Resolve { code, timedOut, error }.
async function runElevatedScript(script, opts = {}) {
  let argLine;
  try {
    argLine = buildElevatedScriptArgLine(script);
  } catch (error) {
    return { code: 1, timedOut: false, error };
  }
  return runElevated(argLine, opts);
}

// App JÁ elevado: roda a mesma linha elevada direto, herdando o token (sem launcher, sem RunAs,
// sem UAC). Se o app na verdade não estiver elevado, o core recusa a pasta protegida (fail closed).
const ELEVATED_ARGLINE_RE = /^-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand [A-Za-z0-9+/=]+$/;
async function runInheritedElevated(argLine, { timeout = 0 } = {}) {
  if (typeof argLine !== 'string' || argLine.length > MAX_ELEVATED_CMDLINE || !ELEVATED_ARGLINE_RE.test(argLine)) {
    return { code: 1, timedOut: false, error: new Error('Linha de comando elevada inválida.') };
  }
  const r = await runExecFile(POWERSHELL_EXE, argLine.split(' '), { timeout, maxBuffer: 1024 * 1024 * 5 });
  return { code: r.err ? r.code : 0, timedOut: r.timedOut, error: r.err };
}

// ---------------------------------------------------------------------
// Identidade do processo
// ---------------------------------------------------------------------
// A identidade (elevado + SID) vem do snapshot consolidado (src/main/snapshot.js: um só PowerShell
// na abertura). Sem o snapshot, cada uma cai no PowerShell próprio.
let identityLoader = null;
function setIdentityLoader(fn) { identityLoader = typeof fn === 'function' ? fn : null; }
function loadIdentity() {
  if (!identityLoader) return Promise.resolve(null);
  return Promise.resolve().then(identityLoader).catch(() => null);
}

// Falha fechada: identidade indeterminada (snapshot e PowerShell de reserva falharam, timeout,
// saída inesperada) => trata como ELEVADO e não guarda em cache (tenta de novo na próxima chamada).
// Só um resultado determinado (true/false) fica em cache.
const ELEVATION_CHECK = '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)';
function defaultElevationProbe() {
  return runExecFile(POWERSHELL_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ELEVATION_CHECK], { timeout: 15000 })
    .then((r) => {
      if (r.err || r.timedOut) return null;
      const out = String(r.stdout || '').trim();
      if (/^True$/i.test(out)) return true;
      if (/^False$/i.test(out)) return false;
      return null;
    });
}
let elevationProbe = defaultElevationProbe;
let appElevatedPromise = null;
function isAppElevated() {
  if (appElevatedPromise) return appElevatedPromise;
  const p = loadIdentity()
    .then((id) => {
      if (id && typeof id.elevated === 'boolean') return id.elevated;
      return Promise.resolve().then(elevationProbe);
    })
    .catch(() => null)
    .then((value) => {
      if (typeof value === 'boolean') return value;
      if (appElevatedPromise === p) appElevatedPromise = null;
      return true;
    });
  appElevatedPromise = p;
  return p;
}
// Só para testes: troca a sonda de reserva (null = padrão) e limpa o cache de identidade
function _setElevationProbeForTests(fn) { elevationProbe = typeof fn === 'function' ? fn : defaultElevationProbe; }
function resetIdentityCache() { appElevatedPromise = null; userSidPromise = null; }

// SID do usuário (processo não elevado): único leitor da pasta de status protegida. '' = falhou.
let userSidPromise = null;
function getCurrentUserSid() {
  if (!userSidPromise) {
    userSidPromise = loadIdentity().then((id) => {
      if (id && typeof id.sid === 'string' && USER_SID_RE.test(id.sid)) return id.sid;
      return runExecFile(POWERSHELL_EXE, ['-NoProfile', '-NonInteractive', '-Command', '[Security.Principal.WindowsIdentity]::GetCurrent().User.Value'], { timeout: 15000 })
        .then((r) => {
          const sid = String(r.stdout || '').trim();
          const ok = !r.err && USER_SID_RE.test(sid);
          if (!ok) userSidPromise = null;
          return ok ? sid : '';
        });
    });
  }
  return userSidPromise;
}

// Script PowerShell (sem elevação) com saída em fluxo: onLine(linha) a cada linha do stdout.
// Resolve { code, timedOut, error } (nunca rejeita). Usado pelo snapshot consolidado.
function runPowerShellStreaming(script, onLine, { timeout = 0 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(POWERSHELL_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodePs(script)], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (error) {
      resolve({ code: null, timedOut: false, error });
      return;
    }
    let buf = '';
    let timedOut = false;
    const timer = timeout > 0 ? setTimeout(() => { timedOut = true; try { child.kill(); } catch (_) {} }, timeout) : null;
    const flush = (line) => { const t = line.trim(); if (t) { try { onLine(t); } catch (_) {} } };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      buf += d;
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        flush(buf.slice(0, idx));
        buf = buf.slice(idx + 1);
      }
      if (buf.length > 8 * 1024 * 1024) { try { child.kill(); } catch (_) {} }
    });
    child.on('error', (error) => { if (timer) clearTimeout(timer); resolve({ code: null, timedOut, error }); });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      flush(buf);
      resolve({ code, timedOut, error: null });
    });
  });
}

// ---------------------------------------------------------------------
// Pasta de status protegida dos processos elevados (contrato com core/PastaStatusElevada.ps1)
// ---------------------------------------------------------------------
function newElevatedStatusDirName() {
  return `checkup-${crypto.randomBytes(16).toString('hex')}`;
}

function getElevatedStatusDirPath(dirName) {
  if (!ELEVATED_STATUS_DIR_RE.test(String(dirName))) throw new Error('Nome da pasta de status inválido.');
  return path.win32.join(SYSTEM_ROOT_DIR, 'Temp', dirName);
}

// Diretório temporário exclusivo (só processos NÃO elevados gravam aqui: com o app elevado,
// nada é gravado no %TEMP% do usuário; ver createElevatedItemsDir e a pasta de status protegida)
function createCheckupTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'checkup-'));
}

// App ELEVADO com itens aprovados que não cabem na linha de comando: pasta exclusiva (mkdtemp,
// nome aleatório, falha se existir) em %SystemRoot%Temp, criada pelo próprio processo elevado.
// Nunca no %TEMP% do usuário. O arquivo é gravado com 'wx' e o core confere o SHA-256 dos bytes lidos.
const ELEVATED_ITEMS_FILE = 'approved_items.json';
function createElevatedItemsDir() {
  const dir = fs.mkdtempSync(path.win32.join(SYSTEM_ROOT_DIR, 'Temp', 'checkup-items-'));
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('Pasta de itens recusada.');
  return dir;
}
// Remove só o que o próprio app criou (sem recursão: não segue nada plantado na pasta)
function removeElevatedItemsDir(dir) {
  if (!dir) return;
  try { fs.unlinkSync(path.win32.join(dir, ELEVATED_ITEMS_FILE)); } catch (_) {}
  try { fs.rmdirSync(dir); } catch (_) {}
}

function removeCheckupTempDir(dir) {
  if (!dir) return;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
}

function readJsonStatusFile(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim();
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function isPidAlive(pidNum) {
  const n = Number(pidNum);
  if (!Number.isInteger(n) || n <= 0) return null;
  try {
    process.kill(n, 0);
    return true;
  } catch (e) {
    // EPERM = existe, mas é elevado/de outro usuário
    return !!(e && e.code === 'EPERM');
  }
}

// Última linha JSON do stdout (scripts que imprimem um objeto no fim)
function parseLastJsonLine(stdout) {
  try {
    const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
    return lines.length ? JSON.parse(lines[lines.length - 1]) : null;
  } catch (_) {
    return null;
  }
}

function parseJsonOutput(stdout) {
  try {
    const raw = String(stdout || '').trim();
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return undefined;
  }
}

module.exports = {
  SYSTEM_ROOT_DIR,
  SYSTEM32_DIR,
  POWERSHELL_EXE,
  SCHTASKS_EXE,
  TASKLIST_EXE,
  TASKKILL_EXE,
  MAX_ELEVATED_CMDLINE,
  ELEVATED_STATUS_DIR_RE,
  USER_SID_RE,
  psSingleQuote,
  cmdArgQuote,
  encodePs,
  runExecFile,
  runPowerShellEncoded,
  runUnelevatedFile,
  buildElevatedScriptArgLine,
  runElevated,
  runElevatedScript,
  runInheritedElevated,
  isAppElevated,
  resetIdentityCache,
  _setElevationProbeForTests,
  setIdentityLoader,
  runPowerShellStreaming,
  getCurrentUserSid,
  newElevatedStatusDirName,
  getElevatedStatusDirPath,
  createCheckupTempDir,
  removeCheckupTempDir,
  ELEVATED_ITEMS_FILE,
  createElevatedItemsDir,
  removeElevatedItemsDir,
  readJsonStatusFile,
  isPidAlive,
  parseLastJsonLine,
  parseJsonOutput
};
