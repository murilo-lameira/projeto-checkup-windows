'use strict';
// =====================================================================
// CheckUP Windows - Rotinas do core/ExecutarRotina.ps1 (processo principal)
// Whitelist de rotinas e modos, mapa de elevação, montagem do comando, pasta de status
// protegida (-StatusDirName/-StatusReaderSid), itens aprovados (-ItemsB64/-ItemsFile +
// -ItemsSha256), lote (-Rotina lote: um só processo/UAC, progresso real e cancelamento) e
// acompanhamento do status. O renderer só pede "rotina X, modo Y" (ou uma lista delas) e,
// para cancelar, só o jobId.
// =====================================================================
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const ps = require('./ps');
const coreTrust = require('./coreTrust');

// Rotina -> modos aceitos ('' = sem -Modo). Nada fora daqui chega ao PowerShell.
const ROUTINE_MODES = {
  dns: ['', 'flush'], temp: ['', 'user', 'system'], trim: [''], sfc: [''], dism: [''], winget: [''],
  wupdate: [''], shield: [''], winsxs: [''], battery: [''],
  profile: ['equilibrado', 'gamer', 'economia'],
  restore: ['criar', 'abrir', 'interface'],
  restorereg: ['', 'user'],
  browserclean: [''], explorerclean: [''], thumbclean: [''],
  regclean: ['', 'apply', 'applyuser'],
  recyclebin: [''], duplicates: ['', 'apply'], cloudclean: [''], driveraudit: [''], processfreeze: [''],
  antivirus: ['rapida', 'completa', 'offline', 'atualizar', 'remover', 'ameacas'],
  analise: [''],
  clamav: ['instalar', 'atualizar', 'rapida', 'completa']
};

// Timeouts por rotina (minutos); demais: 5 min
const ROUTINE_TIMEOUT_MINUTES = { sfc: 60, dism: 60, winsxs: 60, winget: 30, wupdate: 30, driveraudit: 30, duplicates: 20, analise: 20, 'antivirus:rapida': 60, 'antivirus:completa': 240, 'antivirus:atualizar': 15, clamav: 30, 'clamav:rapida': 120, 'clamav:completa': 240 };
const MAX_TIMEOUT_MS = 120 * 60 * 1000;
const MAX_BATCH_TIMEOUT_MS = 4 * 60 * 60 * 1000;
const HEARTBEAT_MS = 4000; // sinal de vida do lote quando o status não muda
const MAX_BATCH_ITEMS = 24;

// Mapa de elevação = lista "Com elevação" do memory.md (seção 7). Só ele decide: o renderer não
// consegue pedir UAC para rotina que não precisa (nem tirar de rotina que precisa).
const ELEVATED_ROUTINES = new Set(['sfc', 'dism', 'winsxs', 'wupdate', 'trim', 'dns', 'profile', 'restore', 'restorereg', 'shield', 'antivirus']);
// Só rodam sem elevação (o core devolve exit 6 + requiresNoAdmin se chamadas elevadas)
const PROFILE_ROUTINES = new Set(['browserclean', 'explorerclean', 'thumbclean', 'cloudclean', 'duplicates', 'recyclebin', 'battery', 'analise', 'clamav']);

function routineNeedsElevation(routineKey, modo) {
  if (routineKey === 'regclean') return modo === 'apply';
  if (routineKey === 'dns' && modo === 'flush') return false;
  if (routineKey === 'temp') return modo === 'system';
  if (routineKey === 'restore' && (modo === 'abrir' || modo === 'interface')) return false;
  if (routineKey === 'restorereg' && modo === 'user') return false;
  return ELEVATED_ROUTINES.has(routineKey);
}

function isProfileRoutine(routineKey, modo) {
  return PROFILE_ROUTINES.has(routineKey)
    || (routineKey === 'temp' && modo === 'user')
    || (routineKey === 'regclean' && modo === 'applyuser')
    || (routineKey === 'restorereg' && modo === 'user');
}

function getRoutineTimeoutMs(routineKey, modo = '') {
  return (ROUTINE_TIMEOUT_MINUTES[`${routineKey}:${modo}`] || ROUTINE_TIMEOUT_MINUTES[routineKey] || 5) * 60 * 1000;
}

const TERMINAL_ROUTINE_STATUS = new Set(['done', 'warning', 'partial', 'error', 'cancelled']);
const BACKUP_NAME_RE = /^reg_backup_[A-Za-z0-9_]+\.json$/;
const HKCU_KEY_RE = /^(HKEY_CURRENT_USER|HKCU)(\\|:|$)/i;
const HKLM_KEY_RE = /^(HKEY_LOCAL_MACHINE|HKLM)(\\|:|$)/i;
const SHA256_RE = /^[0-9a-f]{64}$/;
const MAX_APPROVED_ITEMS = 5000;

// Itens aprovados na prévia do regclean: só {category,key,name} string, tamanho limitado,
// e todos da colmeia do modo (apply = HKLM; applyuser = HKCU). Lança em qualquer desvio.
function sanitizeApprovedItems(items, modo) {
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_APPROVED_ITEMS) {
    throw new Error('Lista de itens aprovados vazia ou grande demais.');
  }
  const hiveRe = modo === 'applyuser' ? HKCU_KEY_RE : HKLM_KEY_RE;
  return items.map((it) => {
    if (!it || typeof it !== 'object') throw new Error('Item aprovado inválido.');
    const { category, key, name } = it;
    if (typeof category !== 'string' || typeof key !== 'string' || typeof name !== 'string') throw new Error('Item aprovado inválido.');
    if (category.length > 128 || key.length > 1024 || name.length > 1024) throw new Error('Item aprovado grande demais.');
    if (/[\0]/.test(category + key + name)) throw new Error('Item aprovado com caractere nulo.');
    if (!hiveRe.test(key.trim())) throw new Error('Item aprovado fora da colmeia do modo.');
    return { category, key, name };
  });
}

// Pasta verificada pelos duplicados (a mesma que o core usa: %USERPROFILE%\Downloads)
function getDuplicatesRoot() {
  const home = process.env.USERPROFILE && path.win32.isAbsolute(process.env.USERPROFILE) ? process.env.USERPROFILE : os.homedir();
  return path.win32.join(home, 'Downloads');
}

function isUnderRoot(p, root) {
  const rel = path.win32.relative(root.toLowerCase(), p.toLowerCase());
  return !!rel && !rel.startsWith('..') && !path.win32.isAbsolute(rel);
}

// Duplicados aprovados na prévia: {path, sha256, size, keepPath}, tudo dentro da pasta verificada,
// a cópia mantida nunca na lista de remoção. O core confere tudo de novo (tamanho e SHA-256).
function sanitizeDuplicateItems(items, root = getDuplicatesRoot()) {
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_APPROVED_ITEMS) {
    throw new Error('Lista de duplicados aprovados vazia ou grande demais.');
  }
  const absRe = /^[A-Za-z]:\\[^\0"<>|?*]*$/;
  const out = items.map((it) => {
    if (!it || typeof it !== 'object') throw new Error('Duplicado aprovado inválido.');
    const { path: p, keepPath, sha256, size } = it;
    if (typeof p !== 'string' || typeof keepPath !== 'string' || p.length > 1024 || keepPath.length > 1024) throw new Error('Caminho de duplicado inválido.');
    if (!absRe.test(p) || !absRe.test(keepPath)) throw new Error('Caminho de duplicado inválido.');
    if (!isUnderRoot(p, root) || !isUnderRoot(keepPath, root)) throw new Error('Duplicado fora da pasta verificada.');
    if (typeof sha256 !== 'string' || !SHA256_RE.test(sha256)) throw new Error('SHA-256 de duplicado inválido.');
    if (!Number.isSafeInteger(size) || size < 0) throw new Error('Tamanho de duplicado inválido.');
    return { path: p, keepPath, sha256, size };
  });
  const removing = new Set(out.map((i) => i.path.toLowerCase()));
  if (out.some((i) => removing.has(i.keepPath.toLowerCase()))) throw new Error('A cópia mantida também foi marcada para remoção.');
  return out;
}

// Validação estrita do pedido do renderer. Lança Error com mensagem amigável.
function validateRoutineRequest(routineKey, opts) {
  if (typeof routineKey !== 'string' || !Object.prototype.hasOwnProperty.call(ROUTINE_MODES, routineKey)) {
    throw new Error('Rotina desconhecida.');
  }
  const o = opts && typeof opts === 'object' ? opts : {};
  const modo = o.modo === undefined || o.modo === null ? '' : o.modo;
  if (typeof modo !== 'string' || !/^[a-z]{0,16}$/.test(modo) || !ROUTINE_MODES[routineKey].includes(modo)) {
    throw new Error('Modo inválido para esta rotina.');
  }
  let timeout = 0;
  if (o.timeout !== undefined && o.timeout !== null) {
    if (!Number.isFinite(o.timeout) || o.timeout < 0 || o.timeout > MAX_TIMEOUT_MS) throw new Error('Timeout inválido.');
    timeout = Math.floor(o.timeout);
  }
  let items = null;
  let itemsKind = '';
  if (routineKey === 'regclean' && (modo === 'apply' || modo === 'applyuser')) {
    items = sanitizeApprovedItems(o.items, modo);
    itemsKind = 'regclean';
  } else if (routineKey === 'duplicates' && modo === 'apply') {
    items = sanitizeDuplicateItems(o.items);
    itemsKind = 'duplicates';
  } else if (o.items !== undefined && o.items !== null) {
    throw new Error('Itens só valem para regclean apply/applyuser e duplicates apply.');
  }
  let backupName = '';
  if (o.backupName !== undefined && o.backupName !== null && o.backupName !== '') {
    if (!(routineKey === 'restorereg' && modo === 'user') || typeof o.backupName !== 'string' || !BACKUP_NAME_RE.test(o.backupName)) {
      throw new Error('Nome de backup inválido.');
    }
    backupName = o.backupName;
  }
  // Elevação só pelo mapa (memory.md seção 7). `opts.elevate` do renderer é ignorado.
  const elevate = routineNeedsElevation(routineKey, modo);
  return { routineKey, modo, timeout, items, itemsKind, backupName, elevate };
}

// Lista de rotinas de um lote: [{ routineKey, modo }], sem itens nem backup, no máximo 24.
function validateBatchRequest(list) {
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_BATCH_ITEMS) throw new Error('Lote vazio ou grande demais.');
  // A verificação offline reinicia o PC: nunca junto de outra rotina
  if (list.length > 1 && list.some((e) => e && e.routineKey === 'antivirus' && e.modo === 'offline')) throw new Error('Lote não aceita a verificação offline.');
  return list.map((entry) => {
    if (!entry || typeof entry !== 'object') throw new Error('Item de lote inválido.');
    const extra = Object.keys(entry).filter((k) => k !== 'routineKey' && k !== 'modo');
    if (extra.length) throw new Error('Item de lote com campos inesperados.');
    const req = validateRoutineRequest(entry.routineKey, { modo: entry.modo });
    if (req.items || req.backupName) throw new Error('Rotina com itens aprovados não entra em lote.');
    return req;
  });
}

function buildItemsPayload(req) {
  if (!req.items) return null;
  const doc = req.itemsKind === 'duplicates'
    ? { format: 'checkup-duplicates-approved', version: 1, root: getDuplicatesRoot(), items: req.items }
    : { format: 'checkup-regclean-approved', version: 1, items: req.items };
  const json = Buffer.from(JSON.stringify(doc), 'utf8');
  return { json, sha: crypto.createHash('sha256').update(json).digest('hex') };
}

// Mensagem da recusa de rotina de perfil com o app elevado (o core devolveria exit 6)
const ELEVATED_APP_PROFILE_MSG = 'O CheckUP está rodando como Administrador: limpeza do perfil pulada.';
function noAdminResult(req) {
  return { routineKey: req.routineKey, modo: req.modo, outcome: 'no-admin', exitCode: 6, elevated: false, status: { rotina: req.routineKey, status: 'error', requiresNoAdmin: true, msg: ELEVATED_APP_PROFILE_MSG } };
}

// Como lançar o que foi preparado:
//  - 'unelevated': -File do core, token atual (app não elevado, rotina sem elevação);
//  - 'uac':        launcher não elevado + RunAs (app não elevado, rotina elevada);
//  - 'inherited':  app JÁ elevado: mesma linha elevada, herdando o token (sem UAC).
function launchPrepared(prep, timeout) {
  if (prep.launch === 'inherited') return ps.runInheritedElevated(prep.argLine, { timeout });
  if (prep.launch === 'uac') return ps.runElevated(prep.argLine, { timeout });
  return ps.runUnelevatedFile(prep.scriptPath, prep.rawArgs, { timeout });
}
function cleanupPrepared(prep) {
  if (!prep) return;
  ps.removeCheckupTempDir(prep.tempDir);
  ps.removeElevatedItemsDir(prep.itemsDir);
}

const UNELEVATED_FILES = ['ExecutarRotina.ps1', 'RotinasLimpeza.ps1', 'AnaliseAmeacas.ps1', 'VerificacaoClamAv.ps1'];
const PROTECTED_FILES = ['ExecutarRotina.ps1', 'RotinasLimpeza.ps1', 'PastaStatusElevada.ps1'];

/**
 * Monta a chamada de UMA rotina com itens/backup (regclean apply, duplicates apply, restorereg user).
 *  - App e rotina NÃO elevados: -File do core empacotado (manifesto conferido); status em mkdtemp do usuário.
 *  - Rotina ELEVADA ou app elevado (qualquer rotina): bootstrap com hashes (coreTrust) + cópia
 *    protegida em %ProgramData%\CheckUP\core; só -StatusDirName + -StatusReaderSid (a pasta em
 *    %SystemRoot%\Temp é criada pelo próprio processo elevado); itens por -ItemsB64 + -ItemsSha256
 *    ou, se não couberem, -ItemsFile + -ItemsSha256. Com o app elevado o -ItemsFile fica numa
 *    pasta exclusiva em %SystemRoot%\Temp (nunca no %TEMP% do usuário).
 *  - App elevado + rotina de perfil: recusada aqui (o core devolveria exit 6).
 * Resolve { statusFile, tempDir, itemsDir, argLine, rawArgs, scriptPath, launch } ou { error }.
 */
async function prepareRoutineLaunch(req, { appElevated = false } = {}) {
  const { routineKey, modo, backupName, elevate } = req;
  const elevatedApp = appElevated === true;
  if (elevatedApp && isProfileRoutine(routineKey, modo)) return { error: ELEVATED_APP_PROFILE_MSG, noAdmin: true };
  const protectedLaunch = elevate || elevatedApp;
  const verified = coreTrust.getVerifiedCoreHashes(protectedLaunch ? PROTECTED_FILES : UNELEVATED_FILES);
  if (!verified.ok) return { error: verified.reason, integrity: true };
  const scriptPath = coreTrust.getCoreFilePath('ExecutarRotina.ps1');
  const modoArgs = modo ? ['-Modo', modo] : [];
  const backupArgs = backupName ? ['-BackupName', backupName] : [];
  const payload = buildItemsPayload(req);

  if (!protectedLaunch) {
    let tempDir;
    try {
      tempDir = ps.createCheckupTempDir();
      const statusFile = path.join(tempDir, `status_${routineKey}.json`);
      const rawArgs = ['-Rotina', routineKey, '-StatusFile', statusFile].concat(modoArgs, backupArgs);
      if (payload) {
        const itemsFile = path.join(tempDir, 'approved_items.json');
        // 'wx': falha se o arquivo já existir (diretório mkdtemp recém-criado)
        fs.writeFileSync(itemsFile, payload.json, { flag: 'wx' });
        // O core exige -ItemsSha256 junto com -ItemsFile mesmo sem elevação
        rawArgs.push('-ItemsFile', itemsFile, '-ItemsSha256', payload.sha);
      }
      return { statusFile, tempDir, itemsDir: null, argLine: null, rawArgs, scriptPath, launch: 'unelevated' };
    } catch (err) {
      ps.removeCheckupTempDir(tempDir);
      return { error: `Falha ao preparar a rotina: ${err.message}` };
    }
  }

  const sid = await ps.getCurrentUserSid();
  if (!sid) return { error: 'SID do usuário indisponível.' };
  let tempDir = null;
  let itemsDir = null;
  try {
    const statusDirName = ps.newElevatedStatusDirName();
    const statusFile = path.join(ps.getElevatedStatusDirPath(statusDirName), `status_${routineKey}.json`);
    const base = ['-Rotina', routineKey, '-StatusDirName', statusDirName, '-StatusReaderSid', sid].concat(modoArgs, backupArgs);
    const build = (args) => ps.buildElevatedScriptArgLine(coreTrust.buildTrustedBootstrap(verified.hashes, coreTrust.buildRunProtectedFileBody('ExecutarRotina.ps1', args)));
    let argLine;
    if (payload) {
      try {
        // Base64 só tem [A-Za-z0-9+/=]
        argLine = build(base.concat(['-ItemsB64', payload.json.toString('base64'), '-ItemsSha256', payload.sha]));
      } catch (_) {
        let itemsFile;
        if (elevatedApp) {
          itemsDir = ps.createElevatedItemsDir();
          itemsFile = path.win32.join(itemsDir, ps.ELEVATED_ITEMS_FILE);
        } else {
          tempDir = ps.createCheckupTempDir();
          itemsFile = path.join(tempDir, 'approved_items.json');
        }
        fs.writeFileSync(itemsFile, payload.json, { flag: 'wx' });
        argLine = build(base.concat(['-ItemsFile', itemsFile, '-ItemsSha256', payload.sha]));
      }
    } else {
      argLine = build(base);
    }
    return { statusFile, tempDir, itemsDir, argLine, rawArgs: null, scriptPath, launch: elevatedApp ? 'inherited' : 'uac' };
  } catch (err) {
    ps.removeCheckupTempDir(tempDir);
    ps.removeElevatedItemsDir(itemsDir);
    return { error: `Falha ao preparar a rotina elevada: ${err.message}` };
  }
}

// Monta um lote. Rotinas elevadas, ou app elevado (qualquer rotina): contrato da pasta protegida
// (-StatusDirName/-StatusReaderSid), nada no %TEMP% do usuário. Resolve { statusFile, statusDir,
// cancelFlag, tempDir, argLine, rawArgs, scriptPath, launch } ou { error }.
async function prepareBatchLaunch(reqs, elevate, { appElevated = false } = {}) {
  const elevatedApp = appElevated === true;
  const spec = reqs.map((r) => (r.modo ? `${r.routineKey}:${r.modo}` : r.routineKey)).join(',');
  if (!/^[a-z]+(:[a-z]+)?(,[a-z]+(:[a-z]+)?)*$/.test(spec)) return { error: 'Lote inválido.' };
  if (elevatedApp && reqs.some((r) => isProfileRoutine(r.routineKey, r.modo))) return { error: ELEVATED_APP_PROFILE_MSG, noAdmin: true };
  const protectedLaunch = elevate || elevatedApp;
  const verified = coreTrust.getVerifiedCoreHashes(protectedLaunch ? PROTECTED_FILES : UNELEVATED_FILES);
  if (!verified.ok) return { error: verified.reason, integrity: true };
  const scriptPath = coreTrust.getCoreFilePath('ExecutarRotina.ps1');
  if (!protectedLaunch) {
    let tempDir;
    try {
      tempDir = ps.createCheckupTempDir();
      fs.mkdirSync(path.join(tempDir, 'cancel'));
      const statusFile = path.join(tempDir, 'status_lote.json');
      return {
        statusFile, statusDir: tempDir, cancelFlag: path.join(tempDir, 'cancel', 'cancel.flag'), tempDir,
        argLine: null, rawArgs: ['-Rotina', 'lote', '-Lote', spec, '-StatusFile', statusFile], scriptPath, launch: 'unelevated'
      };
    } catch (err) {
      ps.removeCheckupTempDir(tempDir);
      return { error: `Falha ao preparar o lote: ${err.message}` };
    }
  }
  const sid = await ps.getCurrentUserSid();
  if (!sid) return { error: 'SID do usuário indisponível.' };
  try {
    const statusDirName = ps.newElevatedStatusDirName();
    const statusDir = ps.getElevatedStatusDirPath(statusDirName);
    const args = ['-Rotina', 'lote', '-Lote', spec, '-StatusDirName', statusDirName, '-StatusReaderSid', sid];
    const argLine = ps.buildElevatedScriptArgLine(coreTrust.buildTrustedBootstrap(verified.hashes, coreTrust.buildRunProtectedFileBody('ExecutarRotina.ps1', args)));
    return {
      statusFile: path.join(statusDir, 'status_lote.json'), statusDir, cancelFlag: path.join(statusDir, 'cancel', 'cancel.flag'), tempDir: null,
      argLine, rawArgs: null, scriptPath, launch: elevatedApp ? 'inherited' : 'uac'
    };
  } catch (err) {
    return { error: `Falha ao preparar o lote elevado: ${err.message}` };
  }
}

// Status sintético para falhas do bootstrap/manifesto (nenhum status gravado pelo core)
function integrityStatus(routineKey, code, reason) {
  const msg = code === coreTrust.EXIT_CORE_DIR_REFUSED
    ? 'A pasta protegida %ProgramData%\\CheckUP\\core foi recusada (reparse point ou permissões fora do padrão). Nada foi executado.'
    : (reason || 'Os scripts do CheckUP no disco não conferem com os aprovados (possível adulteração). Nada foi executado. Reinstale o CheckUP.');
  return { rotina: routineKey, status: 'error', msg, exitCode: code, integrityError: true };
}

// Resultado de uma rotina a partir do status final e do exit code
function classifyOutcome(st, exitCode, elevate) {
  if (exitCode === coreTrust.EXIT_CORE_TAMPERED || exitCode === coreTrust.EXIT_CORE_DIR_REFUSED) return 'integrity';
  // Exit 6 / requiresNoAdmin: rotina de perfil recusada porque o processo está elevado
  if (exitCode === 6 || (st && (st.requiresNoAdmin === true || Number(st.exitCode) === 6))) return 'no-admin';
  const requiresAdmin = exitCode === 5 || (st && (st.requiresAdmin === true || Number(st.exitCode) === 5));
  if (st && TERMINAL_ROUTINE_STATUS.has(st.status)) {
    if (st.status === 'error' && requiresAdmin) return 'admin';
    return st.status;
  }
  if (requiresAdmin) return 'admin';
  // 1223 só vem do launcher do UAC; sem elevação não há prompt para cancelar
  if (elevate && exitCode === 1223 && !st) return 'uac-cancel';
  return st ? 'error' : 'launch-fail';
}

// ---------------------------------------------------------------------
// Jobs em andamento (cancelamento só pelo jobId que o próprio renderer criou)
// ---------------------------------------------------------------------
const jobs = new Map(); // jobId -> { cancelRequested, cancelFlag, cancellable }

// Reserva SÍNCRONA do jobId (antes de qualquer await no handler IPC): duas chamadas com o mesmo
// jobId não passam juntas pela checagem. Devolve o objeto do job (o "dono") ou null se já em uso.
function newJobState() {
  return { cancelRequested: false, cancelFlag: null, flagWritten: false, cancellable: true };
}
function reserveJob(jobId) {
  if (typeof jobId !== 'string' || !jobId || jobs.has(jobId)) return null;
  const job = newJobState();
  jobs.set(jobId, job);
  return job;
}
// Libera só se quem pede é o dono da reserva (nunca apaga o job de outra chamada)
function releaseJob(jobId, job) {
  if (job && jobs.get(jobId) === job) jobs.delete(jobId);
}
// Job da execução: a reserva recebida do handler ou uma nova (chamada direta, ex.: testes)
function adoptJob(jobId, reservation) {
  if (!jobId) return null;
  if (reservation) {
    if (jobs.get(jobId) !== reservation) throw new Error('Reserva de jobId inválida.');
    return reservation;
  }
  const job = reserveJob(jobId);
  if (!job) throw new Error('jobId já em uso');
  return job;
}

function tryWriteCancelFlag(job) {
  if (!job || !job.cancelFlag || job.flagWritten) return false;
  try {
    // A pasta cancel\ (protegida, quando elevada) só aceita criar arquivo: o elevado confere só a existência
    fs.writeFileSync(job.cancelFlag, 'cancel', { flag: 'wx' });
    job.flagWritten = true;
    return true;
  } catch (err) {
    if (err && err.code === 'EEXIST') { job.flagWritten = true; return true; }
    return false;
  }
}

// Pede o cancelamento do job. Resolve { ok, state } com state ∈ requested | unknown.
function cancelJob(jobId) {
  const job = jobs.get(jobId);
  if (!job) return { ok: false, state: 'unknown' };
  job.cancelRequested = true;
  tryWriteCancelFlag(job);
  return { ok: true, state: 'requested', cancellable: job.cancellable !== false };
}

/**
 * Lança um lote de rotinas (mesma elevação) e acompanha o status. hooks.onProgress(statusLote).
 * Resolve { outcome, status, exitCode, elevated, items: { [i]: statusFinalDoFilho } }.
 */
async function runBatchSegment(reqs, elevate, job, hooks = {}, { appElevated = false } = {}) {
  const emit = (st) => { if (typeof hooks.onProgress === 'function') { try { hooks.onProgress(st); } catch (_) {} } };
  const prep = await prepareBatchLaunch(reqs, elevate, { appElevated }).catch((err) => ({ error: err.message }));
  if (!prep || prep.error) {
    const status = prep && prep.integrity ? integrityStatus('lote', coreTrust.EXIT_CORE_TAMPERED, prep.error) : null;
    return { outcome: status ? 'error' : 'launch-fail', status, exitCode: null, elevated: elevate, items: {}, error: prep ? prep.error : '' };
  }
  const { statusFile, statusDir, cancelFlag } = prep;
  // 1223 (UAC cancelado) só existe quando há prompt de UAC
  const viaUac = prep.launch === 'uac';
  if (job) {
    job.cancelFlag = cancelFlag;
    job.flagWritten = false;
    if (job.cancelRequested) tryWriteCancelFlag(job);
  }
  const timeoutMs = Math.min(MAX_BATCH_TIMEOUT_MS, reqs.reduce((sum, r) => sum + (r.timeout > 0 ? r.timeout : getRoutineTimeoutMs(r.routineKey, r.modo)), 0));
  const itemStatus = {};
  let lastStatus = null;
  let lastRaw = '';
  // Sinal de vida: o lote só regrava o status quando o percentual muda (SFC/Winget ficam minutos
  // sem mudar). A cada HEARTBEAT_MS sem novidade, reenvia o último status com o PID conferido.
  let lastChangeAt = Date.now();
  let lastEmitAt = 0;

  const poll = () => {
    if (job && job.cancelRequested && !job.flagWritten) tryWriteCancelFlag(job);
    const st = ps.readJsonStatusFile(statusFile) || lastStatus;
    // Status final de cada filho (a pasta protegida some ~2 s depois do fim do processo elevado)
    const idxNow = st && Number.isInteger(st.batchIndex) ? st.batchIndex : null;
    for (let i = 0; i < reqs.length; i++) {
      if (itemStatus[i] && TERMINAL_ROUTINE_STATUS.has(itemStatus[i].status)) continue;
      if (idxNow !== null && i > idxNow && !(st && TERMINAL_ROUTINE_STATUS.has(st.status))) continue;
      const cs = ps.readJsonStatusFile(path.join(statusDir, `item_${i}.json`));
      if (cs) itemStatus[i] = cs;
    }
    if (st) {
      lastStatus = st;
      const raw = JSON.stringify(st);
      const now = Date.now();
      if (raw !== lastRaw) {
        lastRaw = raw;
        lastChangeAt = now;
        lastEmitAt = now;
        emit({ ...st, kind: 'progress', quietMs: 0, alive: true });
      } else if (st.status === 'running' && now - lastEmitAt >= HEARTBEAT_MS) {
        lastEmitAt = now;
        const alive = st.pid ? ps.isPidAlive(st.pid) : null;
        emit({ ...st, kind: 'heartbeat', quietMs: now - lastChangeAt, alive });
      }
    }
    return st;
  };

  return new Promise((resolve) => {
    const watcher = setInterval(poll, 500);
    const finish = (result) => {
      clearInterval(watcher);
      poll();
      cleanupPrepared(prep);
      resolve({ ...result, elevated: elevate, items: itemStatus });
    };
    launchPrepared(prep, timeoutMs).then(({ code, timedOut }) => {
      const st = poll();
      const outcomeOf = (s, c) => {
        const o = classifyOutcome(s, c, viaUac);
        return o === 'integrity' ? { outcome: 'error', status: integrityStatus('lote', c), exitCode: c } : { outcome: o, status: s, exitCode: c };
      };
      if (!timedOut) return finish(outcomeOf(st, code));
      if (!st || st.status !== 'running') return finish(st ? outcomeOf(st, null) : { outcome: 'stalled', status: st, exitCode: null });
      if (typeof hooks.onStillRunning === 'function') { try { hooks.onStillRunning(st); } catch (_) {} }
      // Timeout do launcher com o lote vivo (SFC/DISM longos): segue lendo até virar terminal
      const hardDeadline = Date.now() + timeoutMs * 2;
      const follow = setInterval(() => {
        const cur = poll();
        if (cur && TERMINAL_ROUTINE_STATUS.has(cur.status)) { clearInterval(follow); return finish(outcomeOf(cur, cur.exitCode ?? null)); }
        const alive = cur && cur.pid ? ps.isPidAlive(cur.pid) : null;
        if (alive === false || Date.now() > hardDeadline) { clearInterval(follow); finish({ outcome: 'stalled', status: cur, exitCode: null }); }
      }, 2000);
    });
  });
}

// Resultado de cada item do lote (status completo do filho quando lido; senão o resumo do pai)
function itemResult(req, segRes, i) {
  const entry = segRes.status && Array.isArray(segRes.status.results) ? segRes.status.results[i] : null;
  const child = segRes.items[i] || null;
  let st = child && TERMINAL_ROUTINE_STATUS.has(child.status) ? child : null;
  if (entry && entry.status === 'cancelled') st = { ...(st || {}), rotina: req.routineKey, status: 'cancelled', msg: entry.msg };
  if (!st && entry) st = { rotina: req.routineKey, ...entry };
  if (st && entry && entry.durationMs !== undefined) st = { ...st, durationMs: entry.durationMs };
  if (!st) {
    // O lote nem começou (UAC cancelado, integridade, falha ao lançar)
    return { routineKey: req.routineKey, modo: req.modo, outcome: segRes.outcome, status: segRes.status, exitCode: segRes.exitCode, elevated: req.elevate };
  }
  const exitCode = entry && Number.isInteger(entry.exitCode) ? entry.exitCode : (Number.isInteger(st.exitCode) ? st.exitCode : null);
  const o = classifyOutcome(st, exitCode, req.elevate);
  return { routineKey: req.routineKey, modo: req.modo, outcome: o === 'integrity' ? 'error' : o, status: st, exitCode, elevated: req.elevate };
}

function emitHook(hooks, payload) {
  if (typeof hooks.onProgress !== 'function') return;
  try { hooks.onProgress(payload); } catch (_) {}
}

// Resumo de um item para a UI: { index, routineKey, modo, outcome, msg, durationMs }
function resultSummary(r, index) {
  if (!r) return null;
  const st = r.status && typeof r.status === 'object' ? r.status : {};
  return {
    index, routineKey: r.routineKey, modo: r.modo || '', outcome: r.outcome,
    msg: typeof st.msg === 'string' ? st.msg.slice(0, 300) : '',
    durationMs: Number.isFinite(st.durationMs) ? st.durationMs : null, exitCode: Number.isInteger(r.exitCode) ? r.exitCode : null
  };
}

// Entrada de results[] do status do lote (item já terminado) -> resumo para a UI
function finishedEntry(req, index, e) {
  if (!e || typeof e !== 'object' || !e.status || e.status === 'running') return null;
  const exitCode = Number.isInteger(e.exitCode) ? e.exitCode : null;
  const o = classifyOutcome(e, exitCode, req.elevate);
  return resultSummary({ routineKey: req.routineKey, modo: req.modo, outcome: o === 'integrity' ? 'error' : o, exitCode, status: e }, index);
}

function overallOutcome(results) {
  const outs = results.map((r) => r.outcome);
  if (outs.includes('cancelled')) return 'cancelled';
  if (outs.every((o) => o === 'done')) return 'done';
  if (outs.every((o) => !['done', 'warning', 'partial'].includes(o))) {
    return outs.every((o) => o === 'uac-cancel') ? 'uac-cancel' : 'error';
  }
  return 'partial';
}

/**
 * Executa uma lista de rotinas: segmentos consecutivos com a mesma elevação viram UM processo
 * cada (o trecho elevado pede UM UAC). Rotinas de perfil com o app elevado nem são lançadas.
 * hooks.onProgress({ batch, percent, index, total, current, currentModo, msg, cancelPending }).
 * Resolve { outcome, results: [ { routineKey, modo, outcome, status, exitCode, elevated } ] }.
 */
async function runBatch(reqs, hooks = {}, jobId = null, { appElevated = false, reservation = null } = {}) {
  const total = reqs.length;
  const job = adoptJob(jobId, reservation);
  const results = new Array(total).fill(null);
  try {
    const segments = [];
    reqs.forEach((req, i) => {
      if (appElevated === true && isProfileRoutine(req.routineKey, req.modo)) {
        results[i] = noAdminResult(req);
        return;
      }
      // App elevado: todas as rotinas restantes vão pela pasta protegida, num só processo
      const segElevate = appElevated === true ? true : req.elevate;
      const last = segments[segments.length - 1];
      if (last && last.elevate === segElevate) last.items.push({ req, i });
      else segments.push({ elevate: segElevate, items: [{ req, i }] });
    });
    for (const seg of segments) {
      if (job && job.cancelRequested) {
        for (const { req, i } of seg.items) results[i] = { routineKey: req.routineKey, modo: req.modo, outcome: 'cancelled', exitCode: null, elevated: req.elevate, status: { rotina: req.routineKey, status: 'cancelled', msg: 'Não executada: cancelada pelo usuário.' } };
        continue;
      }
      const firstIndex = seg.items[0].i;
      const doneBefore = results.filter(Boolean).length;
      // Antes do status existir (UAC aberto, PowerShell subindo): a UI já sabe qual trecho começou
      emitHook(hooks, {
        batch: true, kind: 'segment-start', percent: Math.round((doneBefore / total) * 100), index: firstIndex, total,
        indexes: seg.items.map((x) => x.i), elevate: seg.elevate === true, viaUac: seg.elevate === true && appElevated !== true,
        current: seg.items[0].req.routineKey, currentModo: seg.items[0].req.modo || '', msg: seg.elevate === true && appElevated !== true ? 'Aguardando a permissão de administrador (UAC)...' : '', cancelPending: !!(job && job.cancelRequested), status: 'starting'
      });
      const segRes = await runBatchSegment(seg.items.map((x) => x.req), seg.elevate, job, {
        onProgress: (st) => {
          if (typeof hooks.onProgress !== 'function') return;
          const segPct = Math.max(0, Math.min(100, Number(st.percent) || 0));
          const done = results.filter(Boolean).length;
          const percent = Math.min(99, Math.round(((done + (segPct / 100) * seg.items.length) / total) * 100));
          const localIdx = Number.isInteger(st.batchIndex) ? st.batchIndex : 0;
          // Itens do trecho que já terminaram (o lote grava results[] a cada item): resultado na hora
          const finished = Array.isArray(st.results) ? st.results.slice(0, seg.items.length).map((e, k) => finishedEntry(seg.items[k].req, firstIndex + k, e)).filter(Boolean) : [];
          emitHook(hooks, {
            batch: true, kind: st.kind === 'heartbeat' ? 'heartbeat' : 'progress',
            percent: TERMINAL_ROUTINE_STATUS.has(st.status) ? Math.round(((done + seg.items.length) / total) * 100) : percent,
            index: firstIndex + localIdx, total, current: st.current || seg.items[Math.min(localIdx, seg.items.length - 1)].req.routineKey,
            currentModo: st.currentModo || '', msg: typeof st.msg === 'string' ? st.msg.slice(0, 500) : '', cancelPending: st.cancelPending === true || !!(job && job.cancelRequested),
            status: st.status, quietMs: Number.isFinite(st.quietMs) ? st.quietMs : 0, alive: st.alive === true ? true : (st.alive === false ? false : null),
            finished
          });
        },
        onStillRunning: hooks.onStillRunning
      }, { appElevated: appElevated === true });
      seg.items.forEach(({ req, i }, k) => { results[i] = itemResult(req, segRes, k); });
      // Fim do trecho: resultado final de cada item, inclusive quando o trecho nem começou
      // (UAC recusado, core adulterado, falha ao lançar), que antes deixava as etapas "Pendente"
      emitHook(hooks, {
        batch: true, kind: 'segment-end', percent: Math.round((results.filter(Boolean).length / total) * 100), index: seg.items[seg.items.length - 1].i, total,
        current: seg.items[seg.items.length - 1].req.routineKey, currentModo: seg.items[seg.items.length - 1].req.modo || '', msg: '', cancelPending: !!(job && job.cancelRequested), status: segRes.outcome,
        finished: seg.items.map(({ i }) => resultSummary(results[i], i))
      });
    }
    const outcome = overallOutcome(results);
    return { outcome, results };
  } finally {
    releaseJob(jobId, job);
  }
}

/**
 * Executa UMA rotina e resolve { outcome, status, exitCode, elevated } onde outcome ∈
 * done | warning | partial | error | cancelled | admin | no-admin | uac-cancel | stalled | launch-fail.
 * Sem itens: vai pelo lote de 1 (progresso real + cancelamento). Com itens/backup: chamada direta.
 * hooks: onProgress(status), onStillRunning(status)
 */
async function runRoutine(req, hooks = {}, jobId = null, opts = {}) {
  if (!req.items && !req.backupName) {
    const res = await runBatch([req], {
      onProgress: (st) => { if (st.kind === 'segment-start' || st.kind === 'segment-end') return; if (typeof hooks.onProgress === 'function') { try { hooks.onProgress({ rotina: req.routineKey, status: 'running', msg: st.msg, percent: st.percent, cancelPending: st.cancelPending }); } catch (_) {} } },
      onStillRunning: hooks.onStillRunning
    }, jobId, opts);
    const r = res.results[0];
    return { outcome: r.outcome, status: r.status, exitCode: r.exitCode, elevated: r.elevated };
  }
  return runSingleWithItems(req, hooks, jobId, opts);
}

async function runSingleWithItems(req, hooks = {}, jobId = null, { reservation = null, appElevated = false } = {}) {
  const { routineKey, elevate } = req;
  const emit = (name, st) => { if (typeof hooks[name] === 'function') { try { hooks[name](st); } catch (_) {} } };
  // App elevado + rotina de perfil: nem prepara (nada é gravado no perfil/%TEMP% do usuário)
  if (appElevated === true && isProfileRoutine(routineKey, req.modo)) {
    const r = noAdminResult(req);
    return { outcome: r.outcome, status: r.status, exitCode: r.exitCode, elevated: r.elevated };
  }
  // Remoção aprovada (registro/duplicados/restauração): não para no meio
  const job = adoptJob(jobId, reservation);
  if (job) job.cancellable = false;
  const prep = await prepareRoutineLaunch(req, { appElevated }).catch((err) => ({ error: err.message }));
  if (!prep || prep.error) {
    releaseJob(jobId, job);
    const status = prep && prep.integrity ? integrityStatus(routineKey, coreTrust.EXIT_CORE_TAMPERED, prep.error) : null;
    return { outcome: status ? 'error' : 'launch-fail', status, exitCode: null, elevated: elevate, error: prep ? prep.error : '' };
  }
  const { statusFile } = prep;
  const viaUac = prep.launch === 'uac';
  const timeoutMs = req.timeout > 0 ? req.timeout : getRoutineTimeoutMs(routineKey);

  return new Promise((resolve) => {
    let lastRaw = '';
    let lastStatus = null;
    const poll = () => {
      const st = ps.readJsonStatusFile(statusFile) || lastStatus;
      if (st) {
        lastStatus = st;
        const raw = JSON.stringify(st);
        if (raw !== lastRaw) { lastRaw = raw; emit('onProgress', st); }
      }
      return st;
    };
    const watcher = setInterval(poll, 500);
    const finish = (result) => {
      clearInterval(watcher);
      releaseJob(jobId, job);
      cleanupPrepared(prep);
      resolve({ ...result, elevated: elevate });
    };
    const result = (st, code) => {
      const outcome = classifyOutcome(st, code, viaUac);
      if (outcome === 'integrity') return { outcome: 'error', status: integrityStatus(routineKey, code), exitCode: code };
      return { outcome, status: st, exitCode: code };
    };
    launchPrepared(prep, timeoutMs).then(({ code, timedOut }) => {
      const st = poll();
      if (!timedOut) return finish(result(st, code));
      if (!st || st.status !== 'running') return finish(st ? result(st, null) : { outcome: 'stalled', status: st, exitCode: null });
      emit('onStillRunning', st);
      const hardDeadline = Date.now() + timeoutMs * 3;
      const follow = setInterval(() => {
        const cur = poll();
        if (cur && TERMINAL_ROUTINE_STATUS.has(cur.status)) { clearInterval(follow); return finish(result(cur, cur.exitCode ?? null)); }
        const alive = cur && cur.pid ? ps.isPidAlive(cur.pid) : null;
        if (alive === false || Date.now() > hardDeadline) { clearInterval(follow); finish({ outcome: 'stalled', status: cur, exitCode: null }); }
      }, 2000);
    });
  });
}

module.exports = {
  ROUTINE_MODES,
  PROFILE_ROUTINES,
  ELEVATED_ROUTINES,
  TERMINAL_ROUTINE_STATUS,
  MAX_BATCH_ITEMS,
  routineNeedsElevation,
  isProfileRoutine,
  getRoutineTimeoutMs,
  validateRoutineRequest,
  validateBatchRequest,
  sanitizeApprovedItems,
  sanitizeDuplicateItems,
  getDuplicatesRoot,
  prepareRoutineLaunch,
  prepareBatchLaunch,
  classifyOutcome,
  overallOutcome,
  runRoutine,
  runBatch,
  cancelJob,
  hasJob: (jobId) => jobs.has(jobId),
  reserveJob,
  releaseJob,
  BACKUP_NAME_RE
};
