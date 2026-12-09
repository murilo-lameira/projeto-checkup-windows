'use strict';
// =====================================================================
// CheckUP Windows - Programas instalados e desinstalação (processo principal)
// O renderer só recebe {id, Name, Publisher, Version, Hive} e pede ações por id. O main guarda
// a lista lida do Registro, resolve ícone e plano de desinstalação (executável e argumentos
// separados, sem cmd /c) a partir do próprio dado; nunca de texto vindo do renderer.
// =====================================================================
const path = require('path');
const fs = require('fs');
const ps = require('./ps');

let catalog = new Map(); // id -> entrada do Registro
let generation = 0;

async function listInstalledApps() {
  const script = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $paths = @('HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*', 'HKLM:\\Software\\Wow6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*', 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'); Get-ItemProperty -Path $paths -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -and -not $_.SystemComponent -and -not $_.ParentKeyName } | Select-Object @{N='Name';E={$_.DisplayName.Trim()}}, @{N='Publisher';E={if($_.Publisher){$_.Publisher.Trim()}else{'Desconhecido'}}}, @{N='Version';E={if($_.DisplayVersion){$_.DisplayVersion.Trim()}else{'N/A'}}}, @{N='DisplayIcon';E={$_.DisplayIcon}}, @{N='InstallLocation';E={$_.InstallLocation}}, @{N='UninstallString';E={$_.UninstallString}}, @{N='QuietUninstallString';E={$_.QuietUninstallString}}, @{N='Hive';E={if([string]$_.PSPath -like '*HKEY_CURRENT_USER*'){'HKCU'}else{'HKLM'}}} | Sort-Object Name -Unique | ConvertTo-Json -Compress";
  const r = await ps.runPowerShellEncoded(script, { maxBuffer: 1024 * 1024 * 20 });
  if (r.err) return { ok: false, error: r.err.message || 'Falha ao consultar o Registro.' };
  const parsed = ps.parseJsonOutput(r.stdout);
  if (parsed === undefined) return { ok: false, parseError: true };
  const list = parsed === null ? [] : (Array.isArray(parsed) ? parsed : [parsed]);
  generation++;
  const next = new Map();
  const out = list.filter((p) => p && typeof p.Name === 'string').map((p, i) => {
    const id = `${generation}-${i}`;
    next.set(id, p);
    return {
      id,
      Name: String(p.Name || ''),
      Publisher: String(p.Publisher || ''),
      Version: String(p.Version || ''),
      Hive: String(p.Hive || 'HKLM').toUpperCase() === 'HKCU' ? 'HKCU' : 'HKLM'
    };
  });
  catalog = next;
  return { ok: true, list: out };
}

function getEntry(id) {
  if (typeof id !== 'string' || !/^\d{1,9}-\d{1,6}$/.test(id)) return null;
  return catalog.get(id) || null;
}

function isLocalFile(p) {
  try { return fs.statSync(p).isFile(); } catch (_) { return false; }
}

function resolveProgramIconPath(prog) {
  if (!prog) return null;
  let iconCandidate = String(prog.DisplayIcon || '').trim();
  iconCandidate = iconCandidate.replace(/^"|"$/g, '').trim();
  iconCandidate = iconCandidate.replace(/,\s*-?\d+$/, '').trim();
  if (iconCandidate && /^[a-zA-Z]:\\/.test(iconCandidate) && isLocalFile(iconCandidate)) return iconCandidate;
  if (prog.InstallLocation) {
    const dir = String(prog.InstallLocation).replace(/^"|"$/g, '').trim();
    if (dir && /^[a-zA-Z]:\\/.test(dir)) {
      try {
        const files = fs.readdirSync(dir);
        const exe = files.find((f) => f.toLowerCase().endsWith('.exe'));
        if (exe) return path.join(dir, exe);
      } catch (_) {}
    }
  }
  if (prog.UninstallString) {
    const match = String(prog.UninstallString).match(/([a-zA-Z]:\\[^",]+\.exe)/i);
    if (match && isLocalFile(match[1])) return match[1];
  }
  return null;
}

// ---------------------------------------------------------------------
// Desinstalação: executável e argumentos separados, sem cmd /c
// ---------------------------------------------------------------------
const MSI_GUID_RE = /^\{[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\}$/i;

function isRegularLocalExe(p, fileExists) {
  if (typeof p !== 'string' || !p) return false;
  if (/["\r\n\0]/.test(p)) return false;
  if (!/^[a-zA-Z]:\\/.test(p) || !path.win32.isAbsolute(p)) return false;
  if (!/\.exe$/i.test(p)) return false;
  return fileExists(p);
}

/**
 * Separa uma UninstallString do Registro em { exe, args, kind } ou { error }.
 * - "C:\caminho\x.exe" args  → exe entre aspas iniciais
 * - C:\caminho com espaço\x.exe args → maior prefixo terminado em .exe que existe
 * - MsiExec.exe /I{GUID} ou /X{GUID} → msiexec do System32 com /X{GUID} validado
 */
function splitUninstallCommand(raw, fileExists = isLocalFile) {
  const s = String(raw || '').trim();
  if (!s) return { error: 'vazio' };
  if (/[\r\n\0]/.test(s)) return { error: 'caracteres de controle' };
  if (/^"?(?:[a-zA-Z]:\\[^"]*\\)?msiexec(?:\.exe)?"?(?:\s|$)/i.test(s)) {
    const m = s.match(/^"?(?:[a-zA-Z]:\\[^"]*\\)?msiexec(?:\.exe)?"?\s+\/[IX]\s*(\{[^}\s]+\})\s*$/i);
    if (!m || !MSI_GUID_RE.test(m[1])) return { error: 'comando MsiExec fora do formato /X{GUID}' };
    return { exe: path.win32.join(ps.SYSTEM32_DIR, 'msiexec.exe'), args: `/X${m[1].toUpperCase()} /quiet /norestart`, kind: 'msi' };
  }
  let exe = '';
  let args = '';
  if (s.startsWith('"')) {
    const end = s.indexOf('"', 1);
    if (end <= 1) return { error: 'aspas sem fechamento' };
    exe = s.slice(1, end);
    const rest = s.slice(end + 1);
    if (rest && !/^\s/.test(rest)) return { error: 'texto colado após as aspas do executável' };
    args = rest.trim();
  } else {
    const lower = s.toLowerCase();
    const ends = [];
    let idx = lower.indexOf('.exe');
    while (idx !== -1) {
      const after = idx + 4;
      if (after === s.length || /\s/.test(s[after])) ends.push(after);
      idx = lower.indexOf('.exe', idx + 1);
    }
    for (let i = ends.length - 1; i >= 0; i--) {
      const candidate = s.slice(0, ends[i]);
      if (isRegularLocalExe(candidate, fileExists)) {
        exe = candidate;
        args = s.slice(ends[i]).trim();
        break;
      }
    }
    if (!exe) return { error: 'executável não identificado com segurança' };
  }
  if (!isRegularLocalExe(exe, fileExists)) return { error: 'executável inexistente, relativo, de rede ou não .exe' };
  return { exe, args, kind: 'exe' };
}

// Plano de desinstalação: { exe, args, elevate, source } ou { error }
function planUninstallEntry(prog, fileExists = isLocalFile) {
  // Entradas de HKCU são graváveis pelo próprio usuário: nunca elevar
  const elevate = String(prog.Hive || 'HKLM').toUpperCase() !== 'HKCU';
  const quiet = String(prog.QuietUninstallString || '').trim();
  const standard = String(prog.UninstallString || '').trim();
  if (quiet) {
    const r = splitUninstallCommand(quiet, fileExists);
    if (!r.error) return { exe: r.exe, args: r.args, elevate, source: 'QuietUninstallString' };
    if (!standard) return { error: `QuietUninstallString recusada (${r.error}).` };
  }
  if (standard) {
    const r = splitUninstallCommand(standard, fileExists);
    if (r.error) return { error: `UninstallString recusada (${r.error}).` };
    return { exe: r.exe, args: r.args, elevate, source: 'UninstallString' };
  }
  return { error: 'Nenhum comando de desinstalação no Registro.' };
}

// Script PowerShell que roda o desinstalador (sem cmd.exe). Exit 1223 = UAC cancelado.
function buildUninstallScript(exe, args, elevate) {
  const parts = [`-FilePath ${ps.psSingleQuote(exe)}`];
  if (args) parts.push(`-ArgumentList ${ps.psSingleQuote(args)}`);
  if (elevate) parts.push('-Verb RunAs');
  parts.push('-Wait', '-PassThru');
  return [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    `    $p = Start-Process ${parts.join(' ')}`,
    '    if ($null -eq $p) { exit 0 }',
    '    exit $p.ExitCode',
    '} catch {',
    '    $e = $_.Exception',
    '    if ($e.NativeErrorCode -eq 1223) { exit 1223 }',
    '    if ($e.InnerException -and $e.InnerException.NativeErrorCode -eq 1223) { exit 1223 }',
    '    exit 1',
    '}'
  ].join('\n');
}

// Entrada de HKCU com o app elevado: a UninstallString é gravável pelo próprio usuário (ou por
// qualquer programa dele) e rodaria com o token de Administrador. Recusada.
const HKCU_ELEVATED_REFUSAL = 'Este programa foi instalado só para o seu usuário (HKCU): o comando de desinstalação pode ser alterado por qualquer programa do seu perfil e rodaria como Administrador. Abra o CheckUP sem administrador para desinstalá-lo.';
const isHkcuEntry = (prog) => String((prog && prog.Hive) || 'HKLM').toUpperCase() === 'HKCU';

async function planUninstall(id, { appElevated } = {}) {
  const prog = getEntry(id);
  if (!prog) return { error: 'Programa não encontrado na lista atual. Atualize a lista.' };
  const elevated = typeof appElevated === 'boolean' ? appElevated : await ps.isAppElevated().catch(() => true);
  if (elevated && isHkcuEntry(prog)) return { error: HKCU_ELEVATED_REFUSAL, blocked: 'hkcu-elevated' };
  const plan = planUninstallEntry(prog);
  if (plan.error) return { error: plan.error };
  return { exe: plan.exe, args: plan.args, elevate: plan.elevate, source: plan.source };
}

async function uninstallApp(id, { appElevated, runner = ps.runPowerShellEncoded } = {}) {
  const prog = getEntry(id);
  if (!prog) return { code: null, error: 'Programa não encontrado na lista atual.' };
  const elevated = typeof appElevated === 'boolean' ? appElevated : await ps.isAppElevated().catch(() => true);
  if (elevated && isHkcuEntry(prog)) return { code: null, error: HKCU_ELEVATED_REFUSAL, blocked: 'hkcu-elevated' };
  const plan = planUninstallEntry(prog);
  if (plan.error) return { code: null, error: plan.error };
  const r = await runner(buildUninstallScript(plan.exe, plan.args, plan.elevate));
  return { code: r.err ? (typeof r.code === 'number' ? r.code : 1) : 0 };
}

// Letras de unidades de rede mapeadas (consultadas uma vez): ícone nunca dispara SMB/NTLM
let networkDrivesPromise = null;
function getNetworkDriveLetters() {
  if (!networkDrivesPromise) {
    const script = "Get-CimInstance -ClassName Win32_LogicalDisk -Filter 'DriveType=4' -ErrorAction Stop | ForEach-Object { $_.DeviceID }";
    networkDrivesPromise = ps.runExecFile(ps.POWERSHELL_EXE, ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 15000 })
      .then((r) => {
        if (r.err) return { ok: false, letters: new Set() };
        return { ok: true, letters: new Set(String(r.stdout || '').split(/\r?\n/).map((s) => s.trim().toUpperCase()).filter((s) => /^[A-Z]:$/.test(s))) };
      });
  }
  return networkDrivesPromise;
}

// Ícone do programa (data URL) a partir do caminho resolvido pelo main
async function getAppIcon(app, id) {
  const prog = getEntry(id);
  if (!prog) return null;
  const cleanPath = resolveProgramIconPath(prog);
  if (!cleanPath || cleanPath.includes('\0')) return null;
  // Recusa caminhos UNC e relativos: só "X:\..."
  if (cleanPath.startsWith('\\\\') || cleanPath.startsWith('//')) return null;
  if (!/^[a-zA-Z]:[\\/]/.test(cleanPath) || !path.win32.isAbsolute(cleanPath)) return null;
  const drive = cleanPath.slice(0, 2).toUpperCase();
  const net = await getNetworkDriveLetters();
  if (net.ok) {
    if (net.letters.has(drive)) return null;
  } else {
    const sysDrive = String(process.env.SystemDrive || 'C:').toUpperCase();
    if (drive !== sysDrive) return null;
  }
  try {
    const icon = await app.getFileIcon(cleanPath, { size: 'small' });
    return icon.toDataURL();
  } catch (_) {
    return null;
  }
}

module.exports = {
  listInstalledApps,
  planUninstall,
  uninstallApp,
  getAppIcon,
  getNetworkDriveLetters,
  // Exportados para testes
  splitUninstallCommand,
  planUninstallEntry,
  HKCU_ELEVATED_REFUSAL,
  _setCatalogForTests: (entries) => { generation++; catalog = new Map(entries); }
};
