'use strict';
// =====================================================================
// CheckUP Windows - Diagnóstico elevado, Manutenção Geral e Agendamento Mensal
// Tudo que carrega core/*.ps1 em processo elevado passa pelo bootstrap de coreTrust
// (cópia protegida em %ProgramData%\CheckUP\core com SHA-256 conferido).
// =====================================================================
const path = require('path');
const fs = require('fs');
const os = require('os');
const ps = require('./ps');
const coreTrust = require('./coreTrust');
const operations = require('./operations');

const { psSingleQuote } = ps;

// =====================================================================
// Diagnóstico (checkup.ps1 elevado)
// =====================================================================
// Copia o resultado do checkup.ps1 elevado da pasta protegida (só leitura para este usuário)
// para %USERPROFILE%\checkup_relatorios: dados_atuais.json e o registro novo mesclado no
// historico_checkup.json (últimos 50). Retorna true quando concluido.json já existe.
// Com o app elevado (appElevated: true) nada vai para o perfil: o resultado fica só em memória.
const DIAG_HISTORY_MAX = 50;
function importElevatedDiagnostics(statusDir, { appElevated = true } = {}) {
  if (!statusDir) return false;
  const done = ps.readJsonStatusFile(path.join(statusDir, 'concluido.json'));
  if (!done) return false;
  const data = ps.readJsonStatusFile(path.join(statusDir, 'dados_atuais.json'));
  const rec = ps.readJsonStatusFile(path.join(statusDir, 'historico_registro.json'));
  if (appElevated) {
    operations.rememberElevatedDiagnostics(data, rec);
    return true;
  }
  const userDir = operations.USER_REPORTS_DIR();
  try { fs.mkdirSync(userDir, { recursive: true }); } catch (_) {}
  try { if (fs.lstatSync(userDir).isSymbolicLink()) return true; } catch (_) { return true; }

  if (data && typeof data === 'object' && !Array.isArray(data)) {
    try { fs.writeFileSync(path.join(userDir, 'dados_atuais.json'), JSON.stringify(data, null, 2), 'utf8'); } catch (_) {}
  }
  if (rec && typeof rec === 'object' && !Array.isArray(rec)) {
    const histPath = path.join(userDir, 'historico_checkup.json');
    const cur = ps.readJsonStatusFile(histPath);
    const list = Array.isArray(cur) ? cur.filter((x) => x && typeof x === 'object') : (cur && typeof cur === 'object' ? [cur] : []);
    list.push(rec);
    while (list.length > DIAG_HISTORY_MAX) list.shift();
    try { fs.writeFileSync(histPath, JSON.stringify(list, null, 2), 'utf8'); } catch (_) {}
  }
  return true;
}

// Resolve { code, timedOut, imported, error }. Se o launcher estourar o tempo sem importar,
// segue vigiando por mais 60 s e chama hooks.onLateImport() quando copiar.
async function runDiagnostics(hooks = {}) {
  const verified = coreTrust.getVerifiedCoreHashes(['checkup.ps1', 'PastaStatusElevada.ps1']);
  if (!verified.ok) return { error: 'integrity', reason: verified.reason };
  const userSid = await ps.getCurrentUserSid();
  if (!userSid) return { error: 'args' };
  // Falha fechada: se não der para saber, trata como elevado (resultado só em memória)
  const appElevated = await ps.isAppElevated().catch(() => true);
  let argLine;
  let diagDir;
  try {
    const diagDirName = ps.newElevatedStatusDirName();
    diagDir = ps.getElevatedStatusDirPath(diagDirName);
    const body = coreTrust.buildRunProtectedFileBody('checkup.ps1', ['-StatusDirName', diagDirName, '-StatusReaderSid', userSid]);
    argLine = ps.buildElevatedScriptArgLine(coreTrust.buildTrustedBootstrap(verified.hashes, body));
  } catch (_) {
    return { error: 'args' };
  }

  // Copia assim que o elevado gravar concluido.json (a pasta some ~3 s depois)
  let imported = false;
  const tryImport = () => {
    if (!imported) imported = importElevatedDiagnostics(diagDir, { appElevated });
    return imported;
  };
  const watcher = setInterval(tryImport, 300);
  const { code, timedOut } = await ps.runElevated(argLine, { timeout: 32000 });
  clearInterval(watcher);
  tryImport();
  if (timedOut && !imported) {
    const lateDeadline = Date.now() + 60000;
    const late = setInterval(() => {
      if (tryImport()) {
        clearInterval(late);
        if (typeof hooks.onLateImport === 'function') { try { hooks.onLateImport(); } catch (_) {} }
      } else if (Date.now() > lateDeadline) {
        clearInterval(late);
        if (typeof hooks.onLateEnd === 'function') { try { hooks.onLateEnd(); } catch (_) {} }
      }
    }, 500);
    return { code, timedOut, imported, lateWatch: true };
  }
  return { code, timedOut, imported };
}

// Manutenção Geral: o renderer usa o lote de rotinas (routines.runBatch -> ExecutarRotina.ps1 -Rotina lote),
// o mesmo caminho das rotinas individuais (um UAC só para o trecho elevado, progresso real e cancelamento).

// =====================================================================
// Agendamento Mensal (%ProgramData%\CheckUP com ACL Admins + SYSTEM)
// =====================================================================
const SCHEDULE_TASK_NAME = 'CheckUP_Windows_Mensal';
const LEGACY_SCHEDULE_TASK_NAME = 'ProjetoCheckUP_Automatico';
const SCHEDULE_DIR_NAME = 'CheckUP';
const SCHEDULE_SCRIPT_NAME = 'checkup_manutencao.ps1';
const SCHEDULE_LIB_NAME = 'RotinasLimpeza.ps1';
// Cópia do core usada pela tarefa: o mesmo despachante das rotinas manuais
const SCHEDULE_CORE_FILES = ['ExecutarRotina.ps1', 'RotinasLimpeza.ps1', 'PastaStatusElevada.ps1'];
const SCHEDULE_BATCH = 'temp:system,sfc,dism,trim';
// Só nomes fixos (whitelist): nunca vêm de dado externo
const KNOWN_CHECKUP_TASK_NAMES = [LEGACY_SCHEDULE_TASK_NAME, SCHEDULE_TASK_NAME];
const scheduleStatePath = () => path.join(os.homedir(), 'checkup_agendamento.json');
const legacyUserScheduleScript = () => path.join(os.homedir(), 'checkup_manutencao.ps1');

// Checagem inline (antes de qualquer dot-source): item sem reparse point, dono e todas as ACEs Allow
// restritos a SYSTEM (S-1-5-18) e Administrators (S-1-5-32-544).
const PS_TRUSTED_ITEM_HELPER = [
  'function Test-CheckupTrustedItem([string]$P) {',
  '    try {',
  '        $it = Get-Item -LiteralPath $P -Force -ErrorAction Stop',
  '        if ($it.Attributes -band [IO.FileAttributes]::ReparsePoint) { return $false }',
  '        $acl = Get-Acl -LiteralPath $P -ErrorAction Stop',
  "        $trusted = @('S-1-5-18', 'S-1-5-32-544')",
  '        $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value',
  '        if ($trusted -notcontains $owner) { return $false }',
  '        foreach ($r in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {',
  "            if ($r.AccessControlType -eq 'Allow' -and $trusted -notcontains $r.IdentityReference.Value) { return $false }",
  '        }',
  '        return $true',
  '    } catch { return $false }',
  '}'
];

// Conteúdo do script que a tarefa SYSTEM executa (gravado só pelo passo elevado).
const SCHEDULED_MAINTENANCE_SCRIPT = [
  "$ErrorActionPreference = 'Continue'",
  ...PS_TRUSTED_ITEM_HELPER,
  `$dir = Join-Path $env:ProgramData '${SCHEDULE_DIR_NAME}'`,
  `$lib = Join-Path $dir '${SCHEDULE_LIB_NAME}'`,
  'if (-not ((Test-CheckupTrustedItem $dir) -and (Test-CheckupTrustedItem $PSCommandPath))) { exit 2 }',
  `foreach ($n in @(${SCHEDULE_CORE_FILES.map((n) => `'${n}'`).join(', ')})) { if (-not (Test-CheckupTrustedItem (Join-Path $dir $n))) { exit 2 } }`,
  '. $lib',
  "if (-not (Get-Command Test-CheckupSecureDirectory -ErrorAction SilentlyContinue)) { exit 3 }",
  'if (-not (Test-CheckupSecureDirectory -Path $dir)) { exit 3 }',
  // O MESMO caminho das rotinas manuais: lote do ExecutarRotina.ps1 (TRIM no volume do sistema,
  // status honesto por rotina). Sem dns (reset de winsock) e sem winget (é por usuário, não existe como SYSTEM).
  `& (Join-Path $dir 'ExecutarRotina.ps1') -Rotina lote -Lote '${SCHEDULE_BATCH}'`,
  'exit $LASTEXITCODE',
  ''
].join('\r\n');

// Com o app elevado o estado local do agendamento fica só em memória (nunca lê/grava/apaga no perfil)
let memoryScheduleState = null;
const appIsElevated = () => ps.isAppElevated().catch(() => true);

async function removeLegacyUserScheduleScript() {
  if (await appIsElevated()) return;
  try { if (fs.existsSync(legacyUserScheduleScript())) fs.unlinkSync(legacyUserScheduleScript()); } catch (_) {}
}

async function readScheduleState() {
  if (await appIsElevated()) return memoryScheduleState;
  try {
    if (!fs.existsSync(scheduleStatePath())) return null;
    const s = JSON.parse(fs.readFileSync(scheduleStatePath(), 'utf8'));
    if (!s || !/^\d{1,2}$/.test(String(s.dia)) || !/^\d{2}:\d{2}$/.test(String(s.hora))) return null;
    return { dia: String(s.dia), hora: String(s.hora) };
  } catch (_) {
    return null;
  }
}

async function deleteScheduleState() {
  memoryScheduleState = null;
  if (await appIsElevated()) return;
  try { if (fs.existsSync(scheduleStatePath())) fs.unlinkSync(scheduleStatePath()); } catch (_) {}
}

async function writeScheduleState(day, time) {
  const state = { dia: String(day), hora: String(time) };
  if (await appIsElevated()) { memoryScheduleState = state; return; }
  try { fs.writeFileSync(scheduleStatePath(), JSON.stringify(state), 'utf8'); } catch (_) {}
}

// Estado real no Agendador: 'present' | 'missing' | 'unknown'
async function queryScheduledTask() {
  const r = await ps.runExecFile(ps.SCHTASKS_EXE, ['/query', '/tn', SCHEDULE_TASK_NAME, '/fo', 'CSV', '/nh'], { timeout: 15000 });
  const out = `${r.stdout || ''}\n${r.stderr || ''}`;
  if (!r.err) {
    const m = String(r.stdout || '').match(/^"([^"]*)","([^"]*)","([^"]*)"/m);
    return { state: 'present', nextRun: m ? m[2] : '', taskStatus: m ? m[3] : '' };
  }
  if (/negad|denied/i.test(out)) return { state: 'unknown' };
  return { state: 'missing' };
}

async function getScheduleStatus() {
  await removeLegacyUserScheduleScript();
  const local = await readScheduleState();
  const real = await queryScheduledTask();
  if (real.state === 'missing' && local) await deleteScheduleState();
  return { state: real.state, nextRun: real.nextRun || '', local: real.state === 'missing' ? null : local };
}

function decodeXmlEntities(s) {
  return String(s || '')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&');
}

// XML da tarefa sem elevação: { state, xml, denied }
async function queryTaskXml(taskName) {
  const r = await ps.runExecFile(ps.SCHTASKS_EXE, ['/query', '/tn', taskName, '/xml'], { timeout: 15000, encoding: 'buffer', maxBuffer: 1024 * 1024 });
  const decode = (buf) => {
    if (!buf || !buf.length) return '';
    // schtasks pode emitir UTF-16LE (muitos bytes nulos) ou a codepage do console
    const zeros = buf.filter((b) => b === 0).length;
    return zeros > buf.length / 4 ? buf.toString('utf16le') : buf.toString('latin1');
  };
  const out = Buffer.isBuffer(r.stdout) ? decode(r.stdout) : String(r.stdout || '');
  const errText = `${Buffer.isBuffer(r.stderr) ? decode(r.stderr) : String(r.stderr || '')}\n${r.err ? r.err.message : ''}`;
  if (!r.err && /<Task[\s>]/.test(out)) return { state: 'present', xml: out };
  // Acesso negado: a tarefa existe, só não pôde ser lida sem elevação
  if (/negad|denied|0x80070005/i.test(errText)) return { state: 'unknown', xml: '', denied: true };
  if (r.err) return { state: /n.o.*encontr|cannot find|does not exist|0x80070002/i.test(errText) ? 'missing' : 'unknown', xml: '' };
  return { state: 'unknown', xml: '' };
}

function extractTaskCommandLines(xml) {
  const lines = [];
  const execRe = /<Exec>([\s\S]*?)<\/Exec>/gi;
  let m;
  while ((m = execRe.exec(xml)) !== null) {
    const cmd = (m[1].match(/<Command>([\s\S]*?)<\/Command>/i) || [])[1] || '';
    const args = (m[1].match(/<Arguments>([\s\S]*?)<\/Arguments>/i) || [])[1] || '';
    lines.push(`${decodeXmlEntities(cmd).trim()} ${decodeXmlEntities(args).trim()}`.trim());
  }
  return lines;
}

// Comando de versões antigas: aponta para o perfil do usuário, para checkup_manutencao.ps1
// fora de %ProgramData%\CheckUP ou para checkup.ps1 / pasta do app (graváveis pelo usuário)
function isUnsafeLegacyTaskCommand(commandLine) {
  const t = String(commandLine || '').toLowerCase().replace(/\//g, '\\');
  if (!t) return false;
  const home = os.homedir().toLowerCase();
  const programData = String(process.env.ProgramData || 'C:\\ProgramData').toLowerCase();
  const safeScript = `${programData}\\${SCHEDULE_DIR_NAME.toLowerCase()}\\${SCHEDULE_SCRIPT_NAME}`;
  const safeScriptEnv = `%programdata%\\${SCHEDULE_DIR_NAME.toLowerCase()}\\${SCHEDULE_SCRIPT_NAME}`;
  if (t.includes('%userprofile%') || t.includes('%homepath%') || (home && t.includes(home))) return true;
  if (t.includes(SCHEDULE_SCRIPT_NAME) && !t.includes(safeScript) && !t.includes(safeScriptEnv)) return true;
  if (/(^|[\\"'\s])checkup\.ps1/.test(t)) return true;
  const appRoot = String(operations.getProjectRoot() || '').toLowerCase();
  if (appRoot && t.includes(appRoot)) return true;
  return false;
}

// Comando gerado pela versão atual: "<SystemRoot>\System32\WindowsPowerShell\v1.0\powershell.exe" ...
function usesAbsolutePowerShellCommand(commandLine) {
  const t = String(commandLine || '').trim().replace(/^"/, '').toLowerCase().replace(/\//g, '\\');
  if (!t) return false;
  const tail = '\\system32\\windowspowershell\\v1.0\\powershell.exe';
  const prefixes = [`${ps.SYSTEM_ROOT_DIR.toLowerCase().replace(/\\+$/, '')}${tail}`, `%systemroot%${tail}`, `%windir%${tail}`];
  return prefixes.some((p) => t.startsWith(p) && /^["\s]|^$/.test(t.slice(p.length)));
}

// Lista os nomes de tarefas do CheckUP que devem ser removidas (consulta sem elevação)
async function detectUnsafeLegacyTasks() {
  const flagged = [];
  for (const name of KNOWN_CHECKUP_TASK_NAMES) {
    const res = await queryTaskXml(name);
    // O nome legado nunca é criado pela versão atual: se existe (mesmo sem poder ler), sai
    if (name === LEGACY_SCHEDULE_TASK_NAME && res.denied) { flagged.push(name); continue; }
    if (res.state !== 'present') continue;
    const cmds = extractTaskCommandLines(res.xml);
    if (name === LEGACY_SCHEDULE_TASK_NAME
      || cmds.some(isUnsafeLegacyTaskCommand)
      || (name === SCHEDULE_TASK_NAME && !cmds.every(usesAbsolutePowerShellCommand))) {
      flagged.push(name);
    }
  }
  return flagged;
}

async function removeLegacyTasks(names) {
  const safeNames = names.filter((n) => KNOWN_CHECKUP_TASK_NAMES.includes(n));
  if (safeNames.length === 0) return { code: null, error: 'Nenhuma tarefa antiga para remover.' };
  const script = [
    "$ErrorActionPreference = 'Continue'",
    '$fail = 0',
    `foreach ($n in @(${safeNames.map(psSingleQuote).join(', ')})) {`,
    "    $d = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\\schtasks.exe') -ArgumentList ('/delete /tn ' + $n + ' /f') -WindowStyle Hidden -Wait -PassThru",
    '    if ($null -eq $d -or $d.ExitCode -ne 0) { $fail = 40 }',
    '}',
    'exit $fail'
  ].join('\n');
  const r = await ps.runElevatedScript(script, { timeout: 60000 });
  if (r.code === 0 && safeNames.includes(SCHEDULE_TASK_NAME)) await deleteScheduleState();
  return { code: r.code };
}

// Passo elevado único: remove as tarefas (nova e legada) e o script em %ProgramData%\CheckUP
function buildDeleteScheduleScript() {
  return [
    "$ErrorActionPreference = 'Continue'",
    'try {',
    `    $q = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\\schtasks.exe') -ArgumentList '/query /tn ${SCHEDULE_TASK_NAME}' -WindowStyle Hidden -Wait -PassThru`,
    '    $code = 0',
    '    if ($q.ExitCode -eq 0) {',
    `        $d = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\\schtasks.exe') -ArgumentList '/delete /tn ${SCHEDULE_TASK_NAME} /f' -WindowStyle Hidden -Wait -PassThru`,
    '        $code = $d.ExitCode',
    '    }',
    `    Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\\schtasks.exe') -ArgumentList '/delete /tn ${LEGACY_SCHEDULE_TASK_NAME} /f' -WindowStyle Hidden -Wait | Out-Null`,
    `    $dir = Join-Path $env:ProgramData '${SCHEDULE_DIR_NAME}'`,
    `    foreach ($n in @('${SCHEDULE_SCRIPT_NAME}', ${SCHEDULE_CORE_FILES.map((n) => `'${n}'`).join(', ')})) {`,
    '        $f = Join-Path $dir $n',
    '        $it = Get-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue',
    '        # Só arquivos comuns ou links (remove o link, nunca o alvo); sem -Recurse',
    '        if ($it -and -not $it.PSIsContainer) { [IO.File]::Delete($f) }',
    '        elseif ($it -and ($it.Attributes -band [IO.FileAttributes]::ReparsePoint)) { [IO.Directory]::Delete($f, $false) }',
    '    }',
    '    exit $code',
    '} catch { exit 30 }'
  ].join('\n');
}

async function deleteSchedule() {
  const r = await ps.runElevatedScript(buildDeleteScheduleScript(), { timeout: 60000 });
  await removeLegacyUserScheduleScript();
  if (r.code === 0) await deleteScheduleState();
  return { code: r.code };
}

// Corpo elevado (depois do bootstrap): %ProgramData%\CheckUP via New-CheckupSecureDirectory,
// cópia de ExecutarRotina/RotinasLimpeza/PastaStatusElevada a partir da cópia PROTEGIDA já conferida, script da tarefa (BOM)
// e tarefa SYSTEM. Exit: 20 = ACL não confiável; 22 = contrato do módulo ausente; 30 = exceção.
function buildCreateScheduleBody(day, time) {
  if (!/^\d{1,2}$/.test(String(day)) || !/^\d{2}:\d{2}$/.test(String(time))) {
    throw new Error('Dia ou horário inválido para o agendamento.');
  }
  const contentB64 = Buffer.from(SCHEDULED_MAINTENANCE_SCRIPT, 'utf8').toString('base64');
  return [
    "$ErrorActionPreference = 'Stop'",
    'function Test-CheckupAdminPrivilege {',
    '    $id = [Security.Principal.WindowsIdentity]::GetCurrent()',
    '    return (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
    '}',
    ...PS_TRUSTED_ITEM_HELPER,
    'function Write-CheckupProtectedFile([string]$Target, [byte[]]$Bytes) {',
    '    $old = Get-Item -LiteralPath $Target -Force -ErrorAction SilentlyContinue',
    '    if ($old) {',
    '        if ($old.Attributes -band [IO.FileAttributes]::ReparsePoint) {',
    '            if ($old.PSIsContainer) { [IO.Directory]::Delete($Target, $false) } else { [IO.File]::Delete($Target) }',
    "        } elseif ($old.PSIsContainer) { throw 'Destino inesperado é um diretório.' }",
    '        else { [IO.File]::Delete($Target) }',
    '    }',
    '    [IO.File]::WriteAllBytes($Target, $Bytes)',
    '    $a = Get-Acl -LiteralPath $Target',
    "    $a.SetOwner((New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544')))",
    '    Set-Acl -LiteralPath $Target -AclObject $a',
    '}',
    'try {',
    `    $srcLib = Join-Path $CheckupCoreDir '${SCHEDULE_LIB_NAME}'`,
    '    . $srcLib',
    "    if (-not (Get-Command New-CheckupSecureDirectory -ErrorAction SilentlyContinue)) { exit 22 }",
    "    if (-not (Get-Command Test-CheckupSecureDirectory -ErrorAction SilentlyContinue)) { exit 22 }",
    `    $dir = Join-Path $env:ProgramData '${SCHEDULE_DIR_NAME}'`,
    '    $null = New-CheckupSecureDirectory -Path $dir',
    '    if (-not (Test-CheckupSecureDirectory -Path $dir)) { exit 20 }',
    `    foreach ($n in @(${SCHEDULE_CORE_FILES.map((n) => `'${n}'`).join(', ')})) {`,
    '        Write-CheckupProtectedFile (Join-Path $dir $n) ([IO.File]::ReadAllBytes((Join-Path $CheckupCoreDir $n)))',
    '    }',
    `    $script = Join-Path $dir '${SCHEDULE_SCRIPT_NAME}'`,
    `    $content = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${contentB64}'))`,
    '    $enc = New-Object System.Text.UTF8Encoding($true)',
    '    [byte[]]$scriptBytes = $enc.GetPreamble() + $enc.GetBytes($content)',
    '    Write-CheckupProtectedFile $script $scriptBytes',
    '    if (-not (Test-CheckupSecureDirectory -Path $dir)) { exit 20 }',
    '    if (-not ((Test-CheckupTrustedItem $dir) -and (Test-CheckupTrustedItem $script))) { exit 20 }',
    `    foreach ($n in @(${SCHEDULE_CORE_FILES.map((n) => `'${n}'`).join(', ')})) { if (-not (Test-CheckupTrustedItem (Join-Path $dir $n))) { exit 20 } }`,
    `    Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\\schtasks.exe') -ArgumentList '/delete /tn ${LEGACY_SCHEDULE_TASK_NAME} /f' -WindowStyle Hidden -Wait | Out-Null`,
    "    $psExe = Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'",
    "    $tr = '\\\"' + $psExe + '\\\" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \\\"' + $script + '\\\"'",
    `    $argLine = '/create /tn ${SCHEDULE_TASK_NAME} /tr "' + $tr + '" /sc MONTHLY /d ${day} /st ${time} /rl HIGHEST /ru SYSTEM /f'`,
    "    $p = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\\schtasks.exe') -ArgumentList $argLine -WindowStyle Hidden -Wait -PassThru",
    '    exit $p.ExitCode',
    '} catch { exit 30 }'
  ].join('\n');
}

async function createSchedule(day, time) {
  const verified = coreTrust.getVerifiedCoreHashes(SCHEDULE_CORE_FILES);
  if (!verified.ok) return { code: 21, error: verified.reason };
  let script;
  try {
    script = coreTrust.buildTrustedBootstrap(verified.hashes, buildCreateScheduleBody(day, time));
  } catch (err) {
    return { code: null, error: err.message };
  }
  const r = await ps.runElevatedScript(script, { timeout: 60000 });
  await removeLegacyUserScheduleScript();
  if (r.code === 0) await writeScheduleState(day, time);
  return { code: r.code };
}

module.exports = {
  runDiagnostics,
  getScheduleStatus,
  detectUnsafeLegacyTasks,
  removeLegacyTasks,
  deleteSchedule,
  createSchedule,
  KNOWN_CHECKUP_TASK_NAMES,
  // Exportados para testes
  SCHEDULED_MAINTENANCE_SCRIPT,
  SCHEDULE_CORE_FILES,
  buildCreateScheduleBody,
  isUnsafeLegacyTaskCommand,
  importElevatedDiagnostics,
  writeScheduleState,
  readScheduleState
};
