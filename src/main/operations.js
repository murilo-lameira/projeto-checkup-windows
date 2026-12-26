'use strict';
// =====================================================================
// CheckUP Windows - Operações do processo principal (consultas e ações)
// Scripts PowerShell fixos (sem entrada do renderer) ou com parâmetros validados no main.
// Consultas de estado (segurança, disco, bateria, processos, inicialização, espaço) vêm do
// snapshot consolidado (src/main/snapshot.js): um PowerShell só, com cache e TTL.
// Telemetria em tempo real: src/main/telemetry.js (PowerShell persistente, pausa quando oculta).
// =====================================================================
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const ps = require('./ps');
const snapshot = require('./snapshot');
const routines = require('./routines');

let appRef = null;
let shellRef = null;
function init({ app, shell }) {
  appRef = app;
  shellRef = shell;
}

const ELEVATED_APP_PROFILE_HINT = 'Abra o CheckUP sem administrador para esta limpeza.';
const ELEVATED_APP_FEATURE_HINT = 'Abra o CheckUP sem administrador para usar esta função.';
const USER_REPORTS_DIR = () => path.join(os.homedir(), 'checkup_relatorios');

// Princípio da seção 7 do memory.md: com o app elevado, o main não lê nem escreve na pasta do
// usuário (junction plantada redirecionaria a escrita; HKCU\Software\Classes sequestraria o
// shell.openPath elevado). Recusa com mensagem amigável (elevatedApp: true para a UI).
function elevatedProfileRefusal(what) {
  return { ok: false, elevatedApp: true, error: `${what} ${ELEVATED_APP_FEATURE_HINT}` };
}

// Diagnóstico importado com o app elevado: só em memória nesta sessão (nunca no perfil)
const elevatedSession = { data: null, history: [] };
const SESSION_HISTORY_MAX = 50;
function rememberElevatedDiagnostics(data, rec) {
  if (data && typeof data === 'object' && !Array.isArray(data)) elevatedSession.data = data;
  if (rec && typeof rec === 'object' && !Array.isArray(rec)) {
    elevatedSession.history.push(rec);
    while (elevatedSession.history.length > SESSION_HISTORY_MAX) elevatedSession.history.shift();
  }
}

// Raiz do app (pasta de recursos no empacotado; pasta do projeto em dev)
function getProjectRoot() {
  if (appRef && appRef.isPackaged) return process.resourcesPath;
  return path.join(__dirname, '..', '..');
}

// Informações básicas (fallback sem diagnóstico): CPU, RAM, SO, discos, uptime, host
async function getSystemInfo() {
  const cpus = os.cpus() || [];
  const drives = [];
  const letters = [];
  for (let code = 65; code <= 90; code++) letters.push(String.fromCharCode(code) + ':');
  if (typeof fs.promises.statfs === 'function') {
    const results = await Promise.all(letters.map((d) => fs.promises.statfs(d + '\\').then((s) => ({ d, s })).catch(() => null)));
    for (const r of results) {
      if (!r) continue;
      const totalBytes = r.s.blocks * r.s.bsize;
      const freeBytes = r.s.bavail * r.s.bsize;
      if (totalBytes > 0) drives.push({ drive: r.d, totalBytes, freeBytes });
    }
  }
  let userName = '';
  try { userName = os.userInfo().username; } catch (_) {}
  return {
    cpuModel: cpus.length ? String(cpus[0].model || '').trim() : '',
    cpuThreads: cpus.length,
    totalMem: os.totalmem(),
    osRelease: os.release(),
    osType: os.type(),
    uptime: os.uptime(),
    hostname: os.hostname(),
    userName,
    drives
  };
}

// =====================================================================
// Arquivos do diagnóstico e histórico (leitura de locais fixos)
// =====================================================================
function readFirstExisting(candidates) {
  for (const p of candidates) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        const st = fs.statSync(p);
        if (st.size > 32 * 1024 * 1024) continue;
        return fs.readFileSync(p, 'utf8');
      }
    } catch (_) {}
  }
  return null;
}

// Só o destino fixo do diagnóstico (copiado da pasta protegida pelo main). Nada de pasta atual,
// pasta do exe ou %TEMP% (qualquer um poderia plantar um dados_atuais.json lá).
async function readDiagnosticData() {
  if (await ps.isAppElevated().catch(() => true)) {
    return elevatedSession.data ? JSON.stringify(elevatedSession.data) : null;
  }
  return readFirstExisting([path.join(USER_REPORTS_DIR(), 'dados_atuais.json')]);
}

async function readHistory() {
  if (await ps.isAppElevated().catch(() => true)) {
    return elevatedSession.history.length ? JSON.stringify(elevatedSession.history) : null;
  }
  const root = getProjectRoot();
  return readFirstExisting([
    path.join(USER_REPORTS_DIR(), 'historico_checkup.json'),
    path.join(root, 'historico', 'historico_checkup.json'),
    path.join(root, 'core', 'historico', 'historico_checkup.json'),
    path.join(root, 'core', 'relatorios', 'historico_checkup.json'),
    path.join(root, 'historico_checkup.json')
  ]);
}

// =====================================================================
// Processos
// =====================================================================
const CRITICAL_PROCESS_NAMES = new Set([
  'csrss', 'wininit', 'winlogon', 'lsass', 'smss', 'services', 'svchost',
  'dwm', 'system', 'registry', 'fontdrvhost',
  'lsaiso', 'sihost', 'audiodg', 'memory compression', 'secure system',
  // Microsoft Defender / Segurança do Windows
  'msmpeng', 'mssense', 'nissrv', 'securityhealthservice', 'securityhealthsystray', 'smartscreen',
  'sgrmbroker', 'mpdefendercoreservice', 'mpcopyaccelerator', 'senseir', 'sensendr', 'sensecncproxy', 'sensetvm',
  // Antivírus / EDR comuns de terceiros (encerrar = desligar a proteção)
  'avp', 'avpui', 'ekrn', 'egui', 'avastsvc', 'avgsvc', 'afwserv', 'bdservicehost', 'vsserv', 'bdagent',
  'mcshield', 'mfemms', 'mfevtps', 'ccsvchst', 'nortonsecurity', 'ns', 'savservice', 'sophoshealth',
  'csfalconservice', 'sentinelagent', 'sentinelservicehost', 'cylancesvc', 'mbamservice', 'wrsa', 'cbdefense', 'repmgr'
]);

function isCriticalProcessName(procName) {
  const base = String(procName || '').trim().toLowerCase().replace(/^.*[\\/]/, '').replace(/\.exe$/, '');
  return base !== '' && CRITICAL_PROCESS_NAMES.has(base);
}

const asList = (d) => (d === null || d === undefined ? [] : (Array.isArray(d) ? d : [d]));

async function listTopProcesses({ fresh = false } = {}) {
  const r = await snapshot.get('processes', { force: fresh });
  if (!r.ok) return { ok: false };
  return { ok: true, list: asList(r.data) };
}

// P/Invoke (kernel32): nome da imagem, hora de criação e nível de proteção (PPL) pelo MESMO handle.
// Kill abre o handle com PROCESS_TERMINATE e só encerra se nome + hora de criação baterem com o
// que foi conferido antes: com o handle aberto o PID não pode ser reaproveitado (sem TOCTOU).
const PROC_CS = `
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class CheckupProcGuard {
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetProcessTimes(IntPtr h, out long creation, out long exit, out long kernel, out long user);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageNameW(IntPtr h, uint flags, StringBuilder name, ref uint size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetProcessInformation(IntPtr h, int cls, out uint info, uint size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr h, uint code);
    const uint QUERY_LIMITED = 0x1000, TERMINATE = 0x0001, STILL_ACTIVE = 259, PROTECTION_LEVEL_NONE = 0xFFFFFFFE;
    static string Describe(IntPtr h) {
        long c, e, k, u;
        if (!GetProcessTimes(h, out c, out e, out k, out u)) return null;
        StringBuilder sb = new StringBuilder(1024); uint size = 1024;
        if (!QueryFullProcessImageNameW(h, 0, sb, ref size)) return null;
        uint prot;
        // ProcessProtectionLevelInfo = 7 (Windows 8+); sem a informação, trata como protegido
        bool isProt = !GetProcessInformation(h, 7, out prot, 4) || prot != PROTECTION_LEVEL_NONE;
        string path = sb.ToString();
        return System.IO.Path.GetFileName(path) + "|" + c.ToString() + "|" + (isProt ? "1" : "0");
    }
    public static string Inspect(uint pid) {
        IntPtr h = OpenProcess(QUERY_LIMITED, false, pid);
        if (h == IntPtr.Zero) return "ERR|" + Marshal.GetLastWin32Error();
        try { string d = Describe(h); return d == null ? "ERR|query" : "OK|" + d; } finally { CloseHandle(h); }
    }
    // 0 = encerrado; 10 = outro processo (nome/hora diferentes); 11 = protegido; 12 = acesso negado; 13 = já saiu/erro
    public static int Kill(uint pid, string name, long creation) {
        IntPtr h = OpenProcess(QUERY_LIMITED | TERMINATE, false, pid);
        if (h == IntPtr.Zero) return Marshal.GetLastWin32Error() == 5 ? 12 : 13;
        try {
            string d = Describe(h);
            if (d == null) return 13;
            string[] p = d.Split('|');
            if (!string.Equals(p[0], name, StringComparison.OrdinalIgnoreCase) || p[1] != creation.ToString()) return 10;
            if (p[2] == "1") return 11;
            uint code;
            if (GetExitCodeProcess(h, out code) && code != STILL_ACTIVE) return 13;
            if (!TerminateProcess(h, 1)) return Marshal.GetLastWin32Error() == 5 ? 12 : 13;
            return 0;
        } finally { CloseHandle(h); }
    }
}`;

const procTypeDef = () => `if (-not ('CheckupProcGuard' -as [type])) { Add-Type -TypeDefinition @'\n${PROC_CS}\n'@ }`;

function buildInspectProcessScript(pid) {
  return `$ErrorActionPreference = 'Stop'\ntry {\n${procTypeDef()}\n[Console]::Out.WriteLine([CheckupProcGuard]::Inspect([uint32]${Number(pid)}))\n} catch { [Console]::Out.WriteLine('ERR|exception') }`;
}

function buildKillProcessScript(pid, name, creation) {
  if (!Number.isInteger(pid) || pid < 1 || !/^\d{1,20}$/.test(String(creation)) || /['\r\n\0]/.test(String(name))) {
    throw new Error('Parâmetros de processo inválidos.');
  }
  return `$ErrorActionPreference = 'Stop'\ntry {\n${procTypeDef()}\nexit [CheckupProcGuard]::Kill([uint32]${pid}, ${ps.psSingleQuote(name)}, [long]${creation})\n} catch { exit 13 }`;
}

// { imageName, creation, protected } do PID, ou null se não for possível conferir
async function getProcessIdentity(pidNum) {
  const r = await ps.runPowerShellEncoded(buildInspectProcessScript(pidNum), { timeout: 30000 });
  const line = String(r.stdout || '').trim().split(/\r?\n/).pop() || '';
  const m = line.match(/^OK\|([^|]+)\|(\d{1,20})\|([01])$/);
  if (!m) return null;
  return { imageName: m[1], creation: m[2], protected: m[3] === '1' };
}

async function inspectProcess(pid) {
  const id = await getProcessIdentity(pid);
  const imageName = id ? id.imageName : '';
  return { imageName, critical: pid === 4 || !id || id.protected || isCriticalProcessName(imageName) };
}

// Encerra o PID: confere nome, hora de criação e proteção (PPL) e mata pelo MESMO handle.
// Sem permissão no token atual, repete o mesmo Kill conferido num PowerShell elevado.
async function killProcess(pid) {
  if (pid === 4) return { result: 'protected', imageName: 'System' };
  const id = await getProcessIdentity(pid);
  if (!id) return { result: 'unverified' };
  const { imageName } = id;
  if (id.protected || isCriticalProcessName(imageName)) return { result: 'protected', imageName };
  const script = buildKillProcessScript(pid, imageName, id.creation);
  const r = await ps.runPowerShellEncoded(script, { timeout: 30000 });
  let code = r.err ? r.code : 0;
  if (code === 12) code = (await ps.runElevatedScript(script, { timeout: 60000 })).code;
  snapshot.invalidate('processes');
  if (code === 0) return { result: 'ok', imageName };
  if (code === 10) return { result: 'changed', imageName };
  if (code === 11) return { result: 'protected', imageName };
  return { result: 'failed', imageName };
}

// =====================================================================
// Inicialização (StartupApproved)
// =====================================================================
async function listStartupItems({ fresh = false } = {}) {
  const r = await snapshot.get('startup', { force: fresh });
  if (!r.ok) return { ok: false, error: 'query' };
  return { ok: true, list: asList(r.data) };
}

async function toggleStartupItem(name, targetEnabled, location) {
  const targetByte = targetEnabled ? '0x02' : '0x03';
  const locStr = String(location || '');
  let keyPath = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';
  let needsElevation = false;
  if (/HKLM/i.test(locStr)) {
    keyPath = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';
    needsElevation = true;
  } else if (/Common Startup/i.test(locStr)) {
    keyPath = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder';
    needsElevation = true;
  } else if (/Startup/i.test(locStr) && !/Run/i.test(locStr)) {
    keyPath = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder';
  }
  const innerScript = `
            $ErrorActionPreference = 'Stop'
            $name = ${ps.psSingleQuote(name)}
            $keyPath = ${ps.psSingleQuote(keyPath)}
            if (-not (Test-Path $keyPath)) {
                New-Item -Path $keyPath -Force | Out-Null
            }
            $propName = $name
            if ($keyPath -like '*StartupFolder*') {
                $existingProps = (Get-ItemProperty -Path $keyPath -ErrorAction SilentlyContinue).PSObject.Properties
                $matchProp = $existingProps | Where-Object { $_.Name -eq $name -or $_.Name -eq "$name.lnk" -or $_.Name -like ([System.Management.Automation.WildcardPattern]::Escape($name) + '*') } | Select-Object -First 1
                if ($matchProp) { $propName = $matchProp.Name }
            }
            $current = (Get-ItemProperty -Path $keyPath -Name $propName -ErrorAction SilentlyContinue).$propName
            if ($current -and $current.Length -ge 12) {
                $bytes = [byte[]]$current
                $bytes[0] = ${targetByte}
            } else {
                $bytes = [byte[]](${targetByte}, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00)
            }
            Set-ItemProperty -Path $keyPath -Name $propName -Value $bytes -Type Binary -Force -ErrorAction Stop
        `;
  let res;
  if (needsElevation) {
    const r = await ps.runElevatedScript(innerScript);
    res = { ok: r.code === 0, code: r.code };
  } else {
    const r = await ps.runPowerShellEncoded(innerScript);
    res = { ok: !r.err, code: r.code };
  }
  snapshot.invalidate('startup');
  return res;
}

// =====================================================================
// Disco (S.M.A.R.T. do volume do sistema e benchmark sem cache)
// =====================================================================
async function getDiskSmart() {
  const r = await snapshot.get('disk');
  if (!r.ok || !r.data) return { ok: false, error: r.error || '' };
  return { ok: true, primary: r.data };
}

const BENCH_SIZE_MB = 256;
const BENCH_BLOCK_MB = 4;
const BENCH_MIN_FREE_MB = BENCH_SIZE_MB + 1024;

// Pasta do benchmark: %LOCALAPPDATA%\CheckUP\bench (perfil do usuário; nunca com o app elevado)
function getBenchDir() {
  const base = process.env.LOCALAPPDATA && path.win32.isAbsolute(process.env.LOCALAPPDATA)
    ? process.env.LOCALAPPDATA
    : path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'CheckUP', 'bench');
}

// CreateFile com FILE_FLAG_NO_BUFFERING | FILE_FLAG_WRITE_THROUGH e buffer alinhado (VirtualAlloc):
// nem a escrita nem a leitura passam pelo cache do Windows. Tipo compilado só se ainda não existir.
const BENCH_CS = `
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class CheckupDiskBench {
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr sa, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool WriteFile(SafeFileHandle h, IntPtr buffer, uint count, out uint done, IntPtr overlapped);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool ReadFile(SafeFileHandle h, IntPtr buffer, uint count, out uint done, IntPtr overlapped);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr VirtualAlloc(IntPtr address, UIntPtr size, uint type, uint protect);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool VirtualFree(IntPtr address, UIntPtr size, uint type);
    const uint GENERIC_READ = 0x80000000, GENERIC_WRITE = 0x40000000, CREATE_NEW = 1, OPEN_EXISTING = 3;
    const uint NO_BUFFERING = 0x20000000, WRITE_THROUGH = 0x80000000, SEQUENTIAL = 0x08000000;
    public static double[] Run(string path, int totalMB, int blockMB) {
        uint block = (uint)(blockMB * 1024 * 1024);
        int blocks = totalMB / blockMB;
        IntPtr buf = VirtualAlloc(IntPtr.Zero, (UIntPtr)block, 0x3000, 0x04);
        if (buf == IntPtr.Zero) throw new Exception("VirtualAlloc falhou");
        try {
            byte[] rnd = new byte[block];
            new Random().NextBytes(rnd);
            Marshal.Copy(rnd, 0, buf, (int)block);
            uint done;
            Stopwatch sw = Stopwatch.StartNew();
            using (SafeFileHandle h = CreateFileW(path, GENERIC_WRITE, 0, IntPtr.Zero, CREATE_NEW, NO_BUFFERING | WRITE_THROUGH | SEQUENTIAL, IntPtr.Zero)) {
                if (h.IsInvalid) throw new Exception("CreateFile (escrita) falhou: " + Marshal.GetLastWin32Error());
                for (int i = 0; i < blocks; i++) {
                    if (!WriteFile(h, buf, block, out done, IntPtr.Zero) || done != block) throw new Exception("WriteFile falhou: " + Marshal.GetLastWin32Error());
                }
            }
            double writeSec = Math.Max(sw.Elapsed.TotalSeconds, 0.001);
            sw.Restart();
            using (SafeFileHandle h = CreateFileW(path, GENERIC_READ, 0, IntPtr.Zero, OPEN_EXISTING, NO_BUFFERING | SEQUENTIAL, IntPtr.Zero)) {
                if (h.IsInvalid) throw new Exception("CreateFile (leitura) falhou: " + Marshal.GetLastWin32Error());
                for (int i = 0; i < blocks; i++) {
                    if (!ReadFile(h, buf, block, out done, IntPtr.Zero) || done != block) throw new Exception("ReadFile falhou: " + Marshal.GetLastWin32Error());
                }
            }
            double readSec = Math.Max(sw.Elapsed.TotalSeconds, 0.001);
            int mb = blocks * blockMB;
            return new double[] { mb / writeSec, mb / readSec };
        } finally {
            VirtualFree(buf, UIntPtr.Zero, 0x8000);
        }
    }
}`;

function buildBenchScript(filePath) {
  return `
$ErrorActionPreference = 'Stop'
$file = ${ps.psSingleQuote(filePath)}
try {
    if (-not ('CheckupDiskBench' -as [type])) { Add-Type -TypeDefinition @'
${BENCH_CS}
'@ }
    $r = [CheckupDiskBench]::Run($file, ${BENCH_SIZE_MB}, ${BENCH_BLOCK_MB})
    [Console]::Out.WriteLine((ConvertTo-Json -Compress -InputObject ([ordered]@{ ok = $true; WriteMBs = [math]::Round($r[0], 0); ReadMBs = [math]::Round($r[1], 0); sizeMB = ${BENCH_SIZE_MB} })))
} catch {
    [Console]::Out.WriteLine((ConvertTo-Json -Compress -InputObject ([ordered]@{ ok = $false; error = $_.Exception.Message })))
} finally {
    Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
}`;
}

// Benchmark sequencial sem cache (256 MB em blocos de 4 MB). Arquivo na pasta do app no perfil,
// apagado no fim (finally no PowerShell e de novo aqui).
async function runDiskBenchmark() {
  if (await ps.isAppElevated()) return { ok: false, error: `O benchmark grava no seu perfil. ${ELEVATED_APP_PROFILE_HINT}` };
  const dir = getBenchDir();
  try {
    fs.mkdirSync(dir, { recursive: true });
    // A pasta e a pasta CheckUP acima dela não podem ser link/junction
    for (const p of [dir, path.dirname(dir)]) {
      if (fs.lstatSync(p).isSymbolicLink()) return { ok: false, error: 'A pasta do benchmark é um link; recusado.' };
    }
  } catch (err) {
    return { ok: false, error: `Falha ao preparar a pasta do benchmark: ${err.message}` };
  }
  if (typeof fs.promises.statfs === 'function') {
    try {
      const s = await fs.promises.statfs(dir);
      if ((s.bavail * s.bsize) / (1024 * 1024) < BENCH_MIN_FREE_MB) return { ok: false, error: 'Espaço livre insuficiente para o benchmark.' };
    } catch (_) {}
  }
  const filePath = path.join(dir, `checkup_bench_${crypto.randomBytes(8).toString('hex')}.bin`);
  const r = await ps.runPowerShellEncoded(buildBenchScript(filePath), { timeout: 180000 });
  try { fs.rmSync(filePath, { force: true }); } catch (_) {}
  const res = ps.parseLastJsonLine(r.stdout);
  if (!res) return { ok: false, parseError: true };
  if (!res.ok) return { ok: false, error: String(res.error || '').slice(0, 300) };
  return { ok: true, ReadMBs: Number(res.ReadMBs) || 0, WriteMBs: Number(res.WriteMBs) || 0, sizeMB: BENCH_SIZE_MB, uncached: true };
}

// =====================================================================
// Espaço desperdiçado
// =====================================================================
async function getWastedSpace({ fresh = false } = {}) {
  const r = await snapshot.get('wasted', { force: fresh });
  if (!r.ok || !r.data) return { ok: false };
  return { ok: true, user: Number(r.data.user) || 0, system: Number(r.data.system) || 0, browser: Number(r.data.browser) || 0 };
}

// =====================================================================
// Escudo de segurança (estado real: SecurityCenter2, Defender, nuvem, Isolamento de Núcleo)
// =====================================================================
async function getSecurityStatus({ fresh = false } = {}) {
  const r = await snapshot.get('security', { force: fresh });
  if (!r.ok || !r.data) return { ok: false, error: r.error || '' };
  return { ok: true, data: r.data };
}

// Aba Antivírus: últimas verificações, definições e ameaças que o Defender mostra sem elevação
async function getAntivirusDetails({ fresh = false } = {}) {
  const [r, clamav] = await Promise.all([snapshot.get('antivirus', { force: fresh }), getClamState()]);
  if (!r.ok || !r.data) return { ok: false, error: r.error || '', clamav };
  return { ok: true, data: r.data, clamav };
}

// ClamAV instalado e data da última lista de vírus. dbUpdated null = nunca baixada (ou app elevado,
// que não lê a pasta do usuário). Só para a tela: quem confere a assinatura é a rotina 'clamav'.
async function getClamState({
  installDir = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'ClamAV'),
  dataDir = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'CheckUP', 'clamav')
} = {}) {
  const mtime = (p) => fs.promises.stat(p).then((s) => (s.isFile() ? s.mtime.toISOString() : null), () => null);
  const installed = (await mtime(path.join(installDir, 'clamscan.exe'))) !== null;
  const elevated = await ps.isAppElevated().catch(() => true);
  return { installed, elevated, dbUpdated: elevated ? null : await mtime(path.join(dataDir, 'atualizado.txt')) };
}

// =====================================================================
// Bateria
// =====================================================================
async function getBatteryCharge() {
  const r = await snapshot.get('battery');
  if (!r.ok || !r.data || !r.data.isLaptop) return -1;
  const charge = Number(r.data.charge);
  return Number.isFinite(charge) ? charge : -1;
}

async function getBatteryDetails() {
  const r = await snapshot.get('battery');
  return r.ok && r.data && typeof r.data === 'object' ? r.data : { isLaptop: false };
}

// Abre o relatório oficial de bateria gerado pela rotina battery (só locais fixos).
// Nunca com o app elevado: shell.openPath elevado obedeceria a associação .html do HKCU.
async function openBatteryReport() {
  if (await ps.isAppElevated().catch(() => true)) return elevatedProfileRefusal('O relatório de bateria fica no seu perfil.');
  const candidates = [
    path.join(USER_REPORTS_DIR(), 'battery_report.html'),
    path.join(getProjectRoot(), 'relatorios', 'battery_report.html')
  ];
  const existing = candidates.find((p) => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } });
  if (!existing || !shellRef) return { ok: false };
  const err = await shellRef.openPath(existing);
  return { ok: !err };
}

// =====================================================================
// Relatório HTML exportado (gravado pelo main em %USERPROFILE%\checkup_relatorios).
// Com o app elevado: recusado (nem grava no perfil nem abre com shell.openPath elevado).
// =====================================================================
async function saveAndOpenReport(html) {
  if (await ps.isAppElevated().catch(() => true)) return elevatedProfileRefusal('O relatório é gravado e aberto no seu perfil.');
  const dir = USER_REPORTS_DIR();
  fs.mkdirSync(dir, { recursive: true });
  if (fs.lstatSync(dir).isSymbolicLink()) return { ok: false, error: 'A pasta de relatórios é um link; recusado.' };
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const fileName = `relatorio_checkup_${timestamp}.html`;
  const filePath = path.join(dir, fileName);
  fs.writeFileSync(filePath, html, { encoding: 'utf8' });
  if (shellRef) {
    try { await shellRef.openPath(filePath); } catch (_) {}
  }
  return { ok: true, fileName, filePath };
}

module.exports = {
  init,
  ELEVATED_APP_PROFILE_HINT,
  ELEVATED_APP_FEATURE_HINT,
  elevatedProfileRefusal,
  rememberElevatedDiagnostics,
  getProjectRoot,
  USER_REPORTS_DIR,
  getSystemInfo,
  readDiagnosticData,
  readHistory,
  isCriticalProcessName,
  buildKillProcessScript,
  buildInspectProcessScript,
  listTopProcesses,
  inspectProcess,
  killProcess,
  listStartupItems,
  toggleStartupItem,
  getDiskSmart,
  runDiskBenchmark,
  buildBenchScript,
  getBenchDir,
  getWastedSpace,
  getSecurityStatus,
  getAntivirusDetails,
  getClamState,
  getBatteryCharge,
  getBatteryDetails,
  openBatteryReport,
  saveAndOpenReport,
  routines
};
