#!/usr/bin/env node
// Testes dos contratos do processo principal (src/main): validação de rotinas/itens, manifesto do
// core e bootstrap elevado. Não pede UAC e não toca %ProgramData%: o bootstrap roda com a raiz
// trocada por uma pasta de sandbox.
// Uso: node scripts/test-main-contracts.js -SandboxRoot <pasta>
// Com -SandboxRoot também roda um lote real (temp:user) com TEMP/LOCALAPPDATA/USERPROFILE na sandbox.
'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const assert = require('assert');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const routines = require(path.join(ROOT, 'src', 'main', 'routines.js'));
const coreTrust = require(path.join(ROOT, 'src', 'main', 'coreTrust.js'));
const ps = require(path.join(ROOT, 'src', 'main', 'ps.js'));

const argv = process.argv.slice(2);
const sbIdx = argv.findIndex((a) => /^-{1,2}SandboxRoot$/i.test(a));
const SANDBOX = sbIdx >= 0 ? argv[sbIdx + 1] : '';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log(`  [PASS] ${name}`); } catch (e) { fail++; console.log(`  [FAIL] ${name}: ${e.message}`); }
}
const throws = (fn, re) => assert.throws(fn, re);
coreTrust.init({ isPackaged: false });

console.log('\n[1] validateRoutineRequest / sanitizeApprovedItems');
t('rotina desconhecida', () => throws(() => routines.validateRoutineRequest('format-c', {}), /desconhecida/));
t('modo fora da whitelist (duplicates com caminho)', () => throws(() => routines.validateRoutineRequest('duplicates', { modo: 'C:\\Users' }), /Modo/));
t('modo com injeção', () => throws(() => routines.validateRoutineRequest('temp', { modo: "user'; rm" }), /Modo/));
t('temp user nunca elevado', () => assert.strictEqual(routines.validateRoutineRequest('temp', { modo: 'user', elevate: true }).elevate, false));
t('temp system elevado', () => assert.strictEqual(routines.validateRoutineRequest('temp', { modo: 'system' }).elevate, true));
t('sfc elevado mesmo com elevate:false', () => assert.strictEqual(routines.validateRoutineRequest('sfc', { elevate: false }).elevate, true));
t('browserclean nunca elevado', () => assert.strictEqual(routines.validateRoutineRequest('browserclean', { elevate: true }).elevate, false));
t('restorereg user sem elevação', () => assert.strictEqual(routines.validateRoutineRequest('restorereg', { modo: 'user' }).elevate, false));
t('restorereg HKLM elevado', () => assert.strictEqual(routines.validateRoutineRequest('restorereg', {}).elevate, true));
t('backupName só em restorereg user', () => throws(() => routines.validateRoutineRequest('restorereg', { backupName: 'reg_backup_1.json' }), /backup/i));
t('backupName com traversal', () => throws(() => routines.validateRoutineRequest('restorereg', { modo: 'user', backupName: '..\\x.json' }), /backup/i));
t('backupName válido', () => assert.strictEqual(routines.validateRoutineRequest('restorereg', { modo: 'user', backupName: 'reg_backup_20261206_101010.json' }).backupName, 'reg_backup_20261206_101010.json'));
t('timeout absurdo', () => throws(() => routines.validateRoutineRequest('sfc', { timeout: 1e12 }), /Timeout/));
t('itens fora do regclean', () => throws(() => routines.validateRoutineRequest('temp', { modo: 'user', items: [] }), /Itens/));
const hklm = { category: 'Software', key: 'HKEY_LOCAL_MACHINE\\SOFTWARE\\X', name: 'v' };
const hkcu = { category: 'Software', key: 'HKEY_CURRENT_USER\\Software\\X', name: 'v' };
t('apply aceita só HKLM', () => throws(() => routines.validateRoutineRequest('regclean', { modo: 'apply', items: [hkcu] }), /colmeia/));
t('applyuser aceita só HKCU', () => throws(() => routines.validateRoutineRequest('regclean', { modo: 'applyuser', items: [hklm] }), /colmeia/));
t('applyuser válido e sem elevação', () => {
  const r = routines.validateRoutineRequest('regclean', { modo: 'applyuser', items: [hkcu], elevate: true });
  assert.strictEqual(r.elevate, false);
  assert.strictEqual(r.items.length, 1);
});
t('apply elevado', () => assert.strictEqual(routines.validateRoutineRequest('regclean', { modo: 'apply', items: [hklm] }).elevate, true));
t('mais de 5000 itens recusados', () => throws(() => routines.validateRoutineRequest('regclean', { modo: 'apply', items: new Array(5001).fill(hklm) })));
t('item com tipo errado', () => throws(() => routines.validateRoutineRequest('regclean', { modo: 'apply', items: [{ category: 1, key: hklm.key, name: 'x' }] })));


console.log('\n[1b] Onda 2: elevação só pelo mapa, lote, duplicados, cancelamento');
t('dns flush sem elevação; dns completo elevado', () => {
  assert.strictEqual(routines.validateRoutineRequest('dns', { modo: 'flush' }).elevate, false);
  assert.strictEqual(routines.validateRoutineRequest('dns', {}).elevate, true);
});
t('mapa de elevação = memory.md seção 7', () => {
  for (const k of ['sfc', 'dism', 'winsxs', 'wupdate', 'trim', 'shield', 'profile']) {
    const modo = k === 'profile' ? 'gamer' : '';
    assert.strictEqual(routines.validateRoutineRequest(k, { modo, elevate: false }).elevate, true, k);
  }
  for (const k of ['browserclean', 'explorerclean', 'thumbclean', 'cloudclean', 'duplicates', 'battery', 'recyclebin', 'driveraudit', 'winget', 'processfreeze']) {
    assert.strictEqual(routines.validateRoutineRequest(k, { elevate: true }).elevate, false, k);
  }
  assert.strictEqual(routines.validateRoutineRequest('regclean', {}).elevate, false);
  assert.strictEqual(routines.validateRoutineRequest('restore', { modo: 'abrir' }).elevate, false);
});
t('lote: lista vazia / grande demais recusada', () => {
  throws(() => routines.validateBatchRequest([]), /Lote/);
  throws(() => routines.validateBatchRequest(new Array(25).fill({ routineKey: 'dns', modo: 'flush' })), /Lote/);
});
t('lote: campo extra recusado (sem caminho, PID ou elevate)', () => {
  throws(() => routines.validateBatchRequest([{ routineKey: 'temp', modo: 'user', path: 'C:\\' }]), /inesperados/);
  throws(() => routines.validateBatchRequest([{ routineKey: 'temp', modo: 'user', elevate: true }]), /inesperados/);
});
t('lote: modo inválido e rotina com itens recusados', () => {
  throws(() => routines.validateBatchRequest([{ routineKey: 'temp', modo: 'x' }]), /Modo/);
  throws(() => routines.validateBatchRequest([{ routineKey: 'duplicates', modo: 'apply' }]));
});
t('lote: elevação por item vem do mapa', () => {
  const r = routines.validateBatchRequest([{ routineKey: 'temp', modo: 'user' }, { routineKey: 'sfc', modo: '' }]);
  assert.deepStrictEqual(r.map((x) => x.elevate), [false, true]);
});
t('antivírus: sempre elevado, só modos da whitelist, tempo por modo', () => {
  for (const modo of ['rapida', 'completa', 'offline', 'atualizar', 'remover', 'ameacas']) {
    assert.strictEqual(routines.validateRoutineRequest('antivirus', { modo, elevate: false }).elevate, true, modo);
  }
  throws(() => routines.validateRoutineRequest('antivirus', {}), /Modo/);
  throws(() => routines.validateRoutineRequest('antivirus', { modo: 'desligar' }), /Modo/);
  assert.strictEqual(routines.getRoutineTimeoutMs('antivirus', 'completa'), 240 * 60 * 1000);
  assert.strictEqual(routines.getRoutineTimeoutMs('antivirus', 'ameacas'), 5 * 60 * 1000);
});
t('análise própria: nunca elevada, só de perfil, com arquivo do core conferido', () => {
  assert.strictEqual(routines.validateRoutineRequest('analise', { elevate: true }).elevate, false);
  assert.ok(routines.PROFILE_ROUTINES.has('analise'));
  throws(() => routines.validateRoutineRequest('analise', { modo: 'remover' }), /Modo/);
  assert.ok(coreTrust.CORE_FILES.includes('AnaliseAmeacas.ps1'));
});
t('ClamAV: nunca elevado, só modos da whitelist, arquivo do core conferido', () => {
  for (const modo of ['instalar', 'atualizar', 'rapida', 'completa']) {
    assert.strictEqual(routines.validateRoutineRequest('clamav', { modo, elevate: true }).elevate, false, modo);
  }
  throws(() => routines.validateRoutineRequest('clamav', {}), /Modo/);
  throws(() => routines.validateRoutineRequest('clamav', { modo: 'remover' }), /Modo/);
  assert.ok(routines.PROFILE_ROUTINES.has('clamav'));
  assert.ok(coreTrust.CORE_FILES.includes('VerificacaoClamAv.ps1'));
  assert.strictEqual(routines.getRoutineTimeoutMs('clamav', 'completa'), 240 * 60 * 1000);
});
t('antivírus: offline (reinicia o PC) só roda sozinha', () => {
  const off = { routineKey: 'antivirus', modo: 'offline' };
  assert.strictEqual(routines.validateBatchRequest([off]).length, 1);
  throws(() => routines.validateBatchRequest([{ routineKey: 'sfc', modo: '' }, off]), /offline/);
});
const dupRoot = routines.getDuplicatesRoot();
const dupItem = { path: path.win32.join(dupRoot, 'a (1).bin'), keepPath: path.win32.join(dupRoot, 'a.bin'), sha256: 'a'.repeat(64), size: 10 };
t('duplicados: item válido aceito e sem elevação', () => {
  const r = routines.validateRoutineRequest('duplicates', { modo: 'apply', items: [dupItem] });
  assert.strictEqual(r.elevate, false);
  assert.strictEqual(r.itemsKind, 'duplicates');
});
t('duplicados: fora de Downloads recusado', () => throws(() => routines.sanitizeDuplicateItems([{ ...dupItem, path: 'C:\\Windows\\System32\\x.dll' }]), /fora/));
t('duplicados: traversal recusado', () => throws(() => routines.sanitizeDuplicateItems([{ ...dupItem, path: path.win32.join(dupRoot, '..', 'x.bin') }]), /fora/));
t('duplicados: hash inválido / tamanho negativo recusados', () => {
  throws(() => routines.sanitizeDuplicateItems([{ ...dupItem, sha256: 'xyz' }]), /SHA/);
  throws(() => routines.sanitizeDuplicateItems([{ ...dupItem, size: -1 }]), /Tamanho/);
});
t('duplicados: cópia mantida não pode estar na lista de remoção', () => throws(() => routines.sanitizeDuplicateItems([dupItem, { ...dupItem, path: dupItem.keepPath, keepPath: dupItem.path }]), /mantida/));
t('cancelar job inexistente', () => assert.deepStrictEqual(routines.cancelJob('job-x-1'), { ok: false, state: 'unknown' }));
t('resultado geral do lote', () => {
  assert.strictEqual(routines.overallOutcome([{ outcome: 'done' }, { outcome: 'done' }]), 'done');
  assert.strictEqual(routines.overallOutcome([{ outcome: 'done' }, { outcome: 'error' }]), 'partial');
  assert.strictEqual(routines.overallOutcome([{ outcome: 'uac-cancel' }, { outcome: 'uac-cancel' }]), 'uac-cancel');
  assert.strictEqual(routines.overallOutcome([{ outcome: 'done' }, { outcome: 'cancelled' }]), 'cancelled');
});
t('classifyOutcome: partial e cancelled são terminais', () => {
  assert.strictEqual(routines.classifyOutcome({ status: 'partial' }, 0, false), 'partial');
  assert.strictEqual(routines.classifyOutcome({ status: 'cancelled' }, 8, false), 'cancelled');
});

console.log('\n[1c] Canais IPC e preload');
const ipcSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc.js'), 'utf8');
const preloadSrc = fs.readFileSync(path.join(ROOT, 'src', 'preload.js'), 'utf8');
t('routine:cancel recebe só o jobId', () => {
  const m = ipcSrc.match(/handle\('routine:cancel', \(e, jobId, \.\.\.rest\) => \{([\s\S]*?)\n  \}\);/);
  assert.ok(m, 'handler não encontrado');
  assert.match(m[1], /vNoArgs\(rest\)/);
  assert.match(m[1], /cancelJob\(vJobId\(jobId\)\)/);
  assert.match(preloadSrc, /cancelRoutine: \(jobId\) => ipcRenderer\.invoke\('routine:cancel', jobId\)/);
});
t('canais removidos não existem mais', () => {
  for (const ch of ['telemetry:realtime', 'telemetry:network-sample', 'maintenance:user-phase', 'maintenance:elevated-phase', 'clean:deep-profile', 'disk:optimize', 'security:restore-defender']) {
    assert.ok(!ipcSrc.includes(`'${ch}'`), ch);
    assert.ok(!preloadSrc.includes(`'${ch}'`), ch);
  }
});
t('lote valida com validateBatchRequest e jobId', () => assert.match(ipcSrc, /handle\('routine:run-batch'[\s\S]*?vJobId\(jobId\)[\s\S]*?validateBatchRequest\(list\)/));
t('nenhum canal genérico de exec', () => assert.ok(!/handle\('(exec|run-ps|powershell|shell)[^']*'/.test(ipcSrc)));

console.log('\n[1d] Snapshot, telemetria e auditoria');
const snapshot = require(path.join(ROOT, 'src', 'main', 'snapshot.js'));
const { TelemetryService, NET_SCRIPT } = require(path.join(ROOT, 'src', 'main', 'telemetry.js'));
const audit = require(path.join(ROOT, 'src', 'main', 'audit.js'));
t('snapshot: um script com todas as seções e seção desconhecida recusada', () => {
  const s = snapshot.buildScript(snapshot.SECTION_NAMES);
  for (const n of snapshot.SECTION_NAMES) assert.ok(s.includes(`Out-CkSection '${n}'`), n);
  throws(() => snapshot.buildScript(['x; rm']), /desconhecida/);
});
t('snapshot: disco do volume do sistema (não o primeiro disco)', () => {
  const s = snapshot.buildScript(['disk']);
  assert.match(s, /Get-Partition -DriveLetter \$letter/);
  assert.ok(!/Get-PhysicalDisk \| Select-Object -First 1/.test(s));
});
t('snapshot: Isolamento de Núcleo e nuvem reais', () => {
  const s = snapshot.buildScript(['security']);
  assert.match(s, /Win32_DeviceGuard/);
  assert.match(s, /MAPSReporting/);
  assert.ok(!/MAPSReportingEnabled/.test(s));
});
t('telemetria: sem netstat; .NET GetIPStatistics', () => {
  assert.ok(!/netstat/i.test(NET_SCRIPT));
  assert.match(NET_SCRIPT, /GetIPStatistics/);
});
t('telemetria: pausa oculta/minimizada, sem processo novo enquanto oculta', () => {
  const { EventEmitter } = require('events');
  const win = new EventEmitter();
  win.visible = true; win.minimized = false;
  win.isDestroyed = () => false; win.isVisible = () => win.visible; win.isMinimized = () => win.minimized;
  win.webContents = Object.assign(new EventEmitter(), { send: () => {} });
  let spawns = 0;
  const fakeSpawn = () => {
    spawns++;
    const c = new EventEmitter();
    c.stdout = Object.assign(new EventEmitter(), { setEncoding: () => {} });
    c.stdin = Object.assign(new EventEmitter(), { writable: true, write: () => true, end: () => {} });
    c.kill = () => c.emit('exit', 1);
    return c;
  };
  const tel = new TelemetryService({ spawnFn: fakeSpawn, tickMs: 60000 });
  tel.attach(win);
  assert.strictEqual(spawns, 1);
  assert.strictEqual(tel.paused, false);
  win.minimized = true; win.emit('minimize');
  assert.strictEqual(tel.paused, true);
  tel.child.emit('exit', 1); // morre enquanto oculta: não reinicia oculta
  assert.strictEqual(spawns, 1);
  assert.strictEqual(tel.restartTimer, null);
  win.minimized = false; win.emit('restore');
  assert.strictEqual(tel.paused, false);
  assert.strictEqual(spawns, 2);
  tel.stop();
  assert.strictEqual(tel.paused, true);
});
t('auditoria: normaliza campos e corta texto', () => {
  const e = audit.normalize({ rotina: 'temp', modo: 'user', outcome: 'done', msg: 'a\nb'.repeat(500), measuredMB: 12.345, items: 3, durationMs: 10, extra: 'x' });
  assert.strictEqual(e.measuredMB, 12.35);
  assert.ok(e.msg.length <= 300 && !/\n/.test(e.msg));
  assert.ok(!('extra' in e));
  assert.ok(!Number.isNaN(Date.parse(e.time)));
});

console.log('\n[1e] Agendamento e benchmark');
const elevatedOps = require(path.join(ROOT, 'src', 'main', 'elevatedOps.js'));
const operations = require(path.join(ROOT, 'src', 'main', 'operations.js'));
t('tarefa mensal usa o lote do ExecutarRotina.ps1 (sem dns/winget, sem C: fixo)', () => {
  const s = elevatedOps.SCHEDULED_MAINTENANCE_SCRIPT;
  assert.match(s, /ExecutarRotina\.ps1'\) -Rotina lote -Lote 'temp:system,sfc,dism,trim'/);
  assert.ok(!/DriveLetter C/.test(s));
  assert.ok(!/winget|winsock/i.test(s));
  const body = elevatedOps.buildCreateScheduleBody(5, '03:00');
  for (const f of elevatedOps.SCHEDULE_CORE_FILES) assert.ok(body.includes(`'${f}'`), f);
});
t('benchmark: NO_BUFFERING + WRITE_THROUGH, Add-Type só se o tipo não existir, arquivo apagado', () => {
  const s = operations.buildBenchScript('C:\\x\\CheckUP\\bench\\b.bin');
  assert.match(s, /NO_BUFFERING = 0x20000000/);
  assert.match(s, /WRITE_THROUGH = 0x80000000/);
  assert.match(s, /if \(-not \('CheckupDiskBench' -as \[type\]\)\) \{ Add-Type/);
  assert.match(s, /finally \{\s*Remove-Item -LiteralPath \$file/);
  assert.ok(/CheckUP[\\/]+bench$/i.test(operations.getBenchDir()));
});

console.log('\n[1f] Cobertura preload <-> ipc.js e IPC com argumentos malformados');
const apiBlock = preloadSrc.slice(preloadSrc.indexOf('const checkupAPI = Object.freeze({'), preloadSrc.indexOf('contextBridge.exposeInMainWorld'));
const apiKeys = [...apiBlock.matchAll(/^  (\w+):/gm)].map((m) => m[1]);
const preloadChannels = new Set();
const keysSemCanal = [];
for (const line of apiBlock.split('\n')) {
  const km = line.match(/^  (\w+):/);
  const chs = [...line.matchAll(/(?:invoke|call|invokeJob)\('([^']+)'/g)].map((m) => m[1]);
  chs.forEach((c) => preloadChannels.add(c));
  if (km && !chs.length && km[1] !== 'onTelemetry') keysSemCanal.push(km[1]);
}
const ipcChannels = new Set([...ipcSrc.matchAll(/\bhandle\('([^']+)'/g)].map((m) => m[1]));
t(`preload expõe ${apiKeys.length} funções e todas (exceto onTelemetry) apontam para um canal`, () => {
  assert.ok(apiKeys.length >= 33, `só ${apiKeys.length} funções`);
  assert.deepStrictEqual(keysSemCanal, []);
});
t(`todo canal do preload (${preloadChannels.size}) tem handler no ipc.js`, () => {
  assert.deepStrictEqual([...preloadChannels].filter((c) => !ipcChannels.has(c)), []);
});
t(`todo handler do ipc.js (${ipcChannels.size}) é alcançável por uma função do preload`, () => {
  assert.deepStrictEqual([...ipcChannels].filter((c) => !preloadChannels.has(c)), []);
});
t('nenhuma função do preload repetida', () => assert.strictEqual(new Set(apiKeys).size, apiKeys.length));

// ipc.js carregado com um 'electron' falso: handlers chamados direto, sem janela e sem UAC
const ipcHandlers = {};
{
  const Module = require('module');
  const orig = Module._load;
  Module._load = function (req, ...rest) {
    if (req === 'electron') return { ipcMain: { handle: (c, f) => { ipcHandlers[c] = f; }, removeHandler() {} }, app: {}, shell: {}, nativeImage: {} };
    return orig.call(this, req, ...rest);
  };
  try {
    const frame = { url: 'file:///fake/index.html' };
    const win = { isDestroyed: () => false, webContents: { mainFrame: frame, isDestroyed: () => false, send() {} } };
    globalThis.__ipcFake = { frame, win };
    require(path.join(ROOT, 'src', 'main', 'ipc.js')).registerIpcHandlers({
      app: {}, getAllowedUrl: () => frame.url, getMainWindow: () => win, relaunchAsAdmin: () => { throw new Error('relaunch NAO deveria ser chamado'); }, log() {}
    });
  } catch (e) {
    t('ipc.js carrega com electron falso', () => { throw e; });
  } finally { Module._load = orig; }
}
const trusted = () => ({ senderFrame: globalThis.__ipcFake.frame, sender: globalThis.__ipcFake.win.webContents });
const GARBAGE = ['__lixo__', {}, [], null, 7];
const rejects = async (fn, re) => { try { await fn(); } catch (e) { assert.match(e.message, re); return; } throw new Error('não rejeitou'); };
const ipcAsync = [];
ipcAsync.push(async () => {
  const chans = Object.keys(ipcHandlers);
  t(`ipc.js registrou ${chans.length} handlers com o electron falso`, () => assert.strictEqual(chans.length, ipcChannels.size));
  for (const c of chans) {
    try { await rejects(() => ipcHandlers[c]({ senderFrame: null, sender: {} }, ...GARBAGE), /não autorizado/); pass++; } catch (e) { fail++; console.log(`  [FAIL] ${c}: remetente não confiável aceito (${e.message})`); }
    try { await rejects(() => ipcHandlers[c](trusted(), ...GARBAGE), /Argumento inválido/); pass++; } catch (e) { fail++; console.log(`  [FAIL] ${c}: argumentos lixo aceitos/erro diferente (${e.message})`); }
  }
  console.log(`  [PASS] ${chans.length} canais x 2 (remetente não confiável e argumentos lixo) recusados`);
  const bad = [
    ['routine:run', 'job-a-1', 'format-c', {}], ['routine:run', 'job-a-1', 'temp', { modo: 'user' }, 'extra'], ['routine:run', 42, 'temp', {}],
    ['routine:run', 'JOB-A-1', 'temp', {}], ['routine:run-batch', 'job-a-1', 'nao-array'], ['routine:run-batch', 'job-a-1', null], ['routine:run-batch', 'job-a-1', []],
    ['routine:cancel', 5], ['routine:cancel', 'job-x-1', 'extra'], ['routine:cancel', '../../etc'], ['routine:cancel', 'job-x-' + '9'.repeat(12)],
    ['process:kill', '1'], ['process:kill', 0], ['process:kill', -4], ['process:kill', 1.5], ['process:kill', NaN], ['process:kill', 2 ** 31], ['process:inspect', Infinity],
    ['startup:toggle', 'a', 'sim', ''], ['startup:toggle', 'a\nb', true, ''], ['startup:toggle', '', true, ''],
    ['schedule:create', 29, '10:00'], ['schedule:create', 0, '10:00'], ['schedule:create', 1, '25:00'], ['schedule:create', 1, '10:60'], ['schedule:create', 1, 1000],
    ['schedule:remove-legacy', 'CheckUP_Windows_Mensal'], ['schedule:remove-legacy', []], ['schedule:remove-legacy', ['evil']],
    ['get-file-icon', '../x'], ['get-file-icon', 5], ['apps:uninstall', 'C:\\x.exe'], ['apps:plan-uninstall', '1-'],
    ['report:save-open', '<html></html>'], ['report:save-open', 5], ['audit:list', 0], ['audit:list', 'a'], ['audit:list', 1.5],
    ['process:list-top', 'true'], ['clean:wasted-space', 1], ['system:info', 'x'], ['relaunch-as-admin', 'x'], ['diagnostics:run', 'x']
  ];
  let ok = 0;
  for (const [c, ...a] of bad) {
    try { await rejects(() => ipcHandlers[c](trusted(), ...a), /Argumento inválido/); ok++; pass++; } catch (e) { fail++; console.log(`  [FAIL] ${c}(${JSON.stringify(a)}): ${e.message}`); }
  }
  console.log(`  [PASS] ${ok}/${bad.length} chamadas malformadas específicas recusadas com "Argumento inválido"`);
});

// ---------------------------------------------------------------------------------------------
// [1g] Correções da revisão: A2 (app elevado não toca o perfil), M1 (HKCU elevado), M2 (portátil),
// QA-1/QA-2 (reserva síncrona do jobId). Nada aqui pede UAC nem lança rotina: a elevação é
// simulada trocando ps.isAppElevated e o diagnóstico elevado é um stub.
// ---------------------------------------------------------------------------------------------
const programs = require(path.join(ROOT, 'src', 'main', 'programs.js'));
const realIsAppElevated = ps.isAppElevated;
// Auditoria segue a mesma elevação simulada (elevado = só memória; nunca grava no perfil real)
audit.init({ isAppElevated: () => ps.isAppElevated() });
const withElevated = async (value, fn) => {
  ps.isAppElevated = () => Promise.resolve(value);
  try { return await fn(); } finally { ps.isAppElevated = realIsAppElevated; }
};
const withEnv = async (vars, fn) => {
  const saved = {};
  for (const k of Object.keys(vars)) { saved[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
  try { return await fn(); } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
};
ipcAsync.push(async () => {
  console.log('\n[1g] Revisão de segurança: perfil com app elevado, HKCU, portátil e jobId');
  const at = async (name, fn) => {
    try { await fn(); pass++; console.log(`  [PASS] ${name}`); } catch (e) { fail++; console.log(`  [FAIL] ${name}: ${e.message}`); }
  };
  const base = fs.mkdtempSync(path.join(SANDBOX || os.tmpdir(), 'checkup-a2-'));
  const home = path.join(base, 'Home');
  const tmpd = path.join(base, 'Temp');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(tmpd, { recursive: true });
  const opened = [];
  operations.init({ app: { isPackaged: false }, shell: { openPath: async (p) => { opened.push(p); return ''; } } });
  try {
    await withEnv({ USERPROFILE: home, HOME: home, TEMP: tmpd, TMP: tmpd }, async () => {
      assert.strictEqual(os.homedir(), home, 'os.homedir() não seguiu USERPROFILE');
      const reportsDir = path.join(home, 'checkup_relatorios');

      await at('A2: relatório exportado com app elevado é recusado (nada gravado, sem shell.openPath)', () => withElevated(true, async () => {
        const r = await operations.saveAndOpenReport('<!DOCTYPE html><p>x</p>');
        assert.strictEqual(r.ok, false);
        assert.strictEqual(r.elevatedApp, true);
        assert.ok(r.error.includes(operations.ELEVATED_APP_FEATURE_HINT), r.error);
        assert.ok(!fs.existsSync(reportsDir), 'criou pasta no perfil');
        assert.strictEqual(opened.length, 0, 'shell.openPath chamado com app elevado');
      }));
      await at('A2: relatório de bateria com app elevado não é aberto', () => withElevated(true, async () => {
        fs.mkdirSync(reportsDir, { recursive: true });
        fs.writeFileSync(path.join(reportsDir, 'battery_report.html'), '<html></html>');
        const r = await operations.openBatteryReport();
        assert.strictEqual(r.elevatedApp, true);
        assert.strictEqual(opened.length, 0, 'shell.openPath chamado com app elevado');
        fs.rmSync(reportsDir, { recursive: true, force: true });
      }));
      await at('A2: sem elevação o relatório é gravado no perfil e aberto', () => withElevated(false, async () => {
        const r = await operations.saveAndOpenReport('<!DOCTYPE html><p>x</p>');
        assert.strictEqual(r.ok, true);
        assert.ok(fs.existsSync(r.filePath));
        assert.strictEqual(opened.length, 1);
        fs.rmSync(reportsDir, { recursive: true, force: true });
        opened.length = 0;
      }));
      await at('A2: diagnóstico importado com app elevado fica só em memória', () => withElevated(true, async () => {
        const st = path.join(base, 'status');
        fs.mkdirSync(st, { recursive: true });
        fs.writeFileSync(path.join(st, 'concluido.json'), '{"ok":true}');
        fs.writeFileSync(path.join(st, 'dados_atuais.json'), JSON.stringify({ marca: 'memoria-a2' }));
        fs.writeFileSync(path.join(st, 'historico_registro.json'), JSON.stringify({ data: 'x', score: 90 }));
        assert.strictEqual(elevatedOps.importElevatedDiagnostics(st, { appElevated: true }), true);
        assert.ok(!fs.existsSync(reportsDir), 'gravou no perfil com app elevado');
        assert.match(String(await operations.readDiagnosticData()), /memoria-a2/);
        assert.match(String(await operations.readHistory()), /"score":90/);
      }));
      await at('A2/B2: dados_atuais.json só de %USERPROFILE%\\checkup_relatorios (nunca %TEMP% ou pasta atual)', () => withElevated(false, async () => {
        fs.mkdirSync(path.join(tmpd, 'checkup_relatorios'), { recursive: true });
        fs.writeFileSync(path.join(tmpd, 'checkup_relatorios', 'dados_atuais.json'), '{"plantado":true}');
        assert.strictEqual(await operations.readDiagnosticData(), null);
        fs.mkdirSync(reportsDir, { recursive: true });
        fs.writeFileSync(path.join(reportsDir, 'dados_atuais.json'), '{"real":true}');
        assert.match(String(await operations.readDiagnosticData()), /real/);
        fs.rmSync(reportsDir, { recursive: true, force: true });
      }));
      await at('A2: estado do agendamento com app elevado não vai para o perfil', () => withElevated(true, async () => {
        await elevatedOps.writeScheduleState(5, '03:00');
        assert.ok(!fs.existsSync(path.join(home, 'checkup_agendamento.json')), 'gravou checkup_agendamento.json');
        assert.deepStrictEqual(await elevatedOps.readScheduleState(), { dia: '5', hora: '03:00' });
      }));
      await at('A2: auditoria com app elevado não lê o arquivo do perfil', () => withElevated(true, async () => {
        const list = await audit.list(5);
        assert.ok(Array.isArray(list));
      }));
    });
  } finally {
    operations.init({ app: null, shell: null });
    fs.rmSync(base, { recursive: true, force: true });
  }
  await at('A2: log do main.js só vai para o perfil quando o app NÃO está elevado', async () => {
    const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
    assert.match(mainSrc, /function setLogElevation\(elevated\)/);
    assert.match(mainSrc, /ps\.isAppElevated\(\)\.then\(\(el\) => setLogElevation\(el === true\), \(\) => setLogElevation\(true\)\)/);
    assert.strictEqual((mainSrc.match(/appendFileSync/g) || []).length, 1, 'appendFileSync fora de appendLogFile');
  });

  // M1: entrada HKCU com app elevado
  programs._setCatalogForTests([
    ['900-0', { Name: 'App do usuário', Hive: 'HKCU', UninstallString: '"C:\\Users\\x\\AppData\\Local\\app\\uninstall.exe" /S' }],
    ['900-1', { Name: 'App da máquina', Hive: 'HKLM', UninstallString: 'MsiExec.exe /X{12345678-1234-1234-1234-123456789ABC}' }]
  ]);
  await at('M1: planUninstall de HKCU com app elevado é bloqueado', async () => {
    const p = await programs.planUninstall('900-0', { appElevated: true });
    assert.strictEqual(p.blocked, 'hkcu-elevated');
    assert.strictEqual(p.error, programs.HKCU_ELEVATED_REFUSAL);
  });
  await at('M1: uninstallApp de HKCU com app elevado recusa sem rodar nada', async () => {
    let ran = 0;
    const r = await programs.uninstallApp('900-0', { appElevated: true, runner: async () => { ran++; return { err: null }; } });
    assert.strictEqual(r.code, null);
    assert.strictEqual(r.blocked, 'hkcu-elevated');
    assert.strictEqual(ran, 0, 'desinstalador executado');
  });
  await at('M1: HKCU sem elevação e HKLM elevado não são bloqueados por esta regra', async () => {
    const p1 = await programs.planUninstall('900-0', { appElevated: false });
    assert.ok(!p1.blocked);
    const p2 = await programs.planUninstall('900-1', { appElevated: true });
    assert.ok(!p2.blocked && p2.elevate === true && /msiexec\.exe$/i.test(p2.exe), JSON.stringify(p2));
  });
  await at('M1: canal apps:uninstall com app elevado recusa HKCU', () => withElevated(true, async () => {
    const r = await ipcHandlers['apps:uninstall'](trusted(), '900-0');
    assert.strictEqual(r.blocked, 'hkcu-elevated');
  }));

  // M2: portátil não relança como Administrador
  await at('M2: relaunch-as-admin recusado no portátil (relaunchAsAdmin nem é chamado)', () => withEnv({ PORTABLE_EXECUTABLE_FILE: 'C:\\Users\\x\\Downloads\\CheckUP Windows 1.4.0.exe' }, async () => {
    const r = await ipcHandlers['relaunch-as-admin'](trusted());
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.portable, true);
    assert.match(r.error, /instalador/);
  }));
  await at('M2: fora do portátil o canal chama relaunchAsAdmin', () => withEnv({ PORTABLE_EXECUTABLE_FILE: undefined }, async () => {
    await rejects(() => ipcHandlers['relaunch-as-admin'](trusted()), /Falha interna/);
  }));

  // QA-1 / QA-2: reserva síncrona do jobId (app "elevado" + rotina de perfil = nada é lançado)
  await at('QA-1: duas routine:run-batch com o mesmo jobId ao mesmo tempo -> a 2a recusada', () => withElevated(true, async () => {
    const list = [{ routineKey: 'temp', modo: 'user' }];
    const p1 = ipcHandlers['routine:run-batch'](trusted(), 'job-race-1', list);
    const p2 = ipcHandlers['routine:run-batch'](trusted(), 'job-race-1', list);
    await rejects(() => p2, /jobId já em uso/);
    const r1 = await p1;
    assert.strictEqual(r1.results[0].outcome, 'no-admin');
    assert.strictEqual(routines.hasJob('job-race-1'), false, 'reserva vazou');
  }));
  await at('QA-1: routine:run e routine:run-batch concorrentes com o mesmo jobId -> 2a recusada', () => withElevated(true, async () => {
    const p1 = ipcHandlers['routine:run'](trusted(), 'job-race-2', 'temp', { modo: 'user' });
    assert.strictEqual(routines.hasJob('job-race-2'), true, 'jobId não reservado de forma síncrona');
    await rejects(() => ipcHandlers['routine:run-batch'](trusted(), 'job-race-2', [{ routineKey: 'temp', modo: 'user' }]), /jobId já em uso/);
    assert.strictEqual((await p1).outcome, 'no-admin');
    assert.strictEqual(routines.hasJob('job-race-2'), false, 'reserva vazou');
  }));
  await at('QA-1: release só pelo dono (reserva alheia não é apagada)', async () => {
    const mine = routines.reserveJob('job-own-1');
    assert.ok(mine);
    assert.strictEqual(routines.reserveJob('job-own-1'), null);
    routines.releaseJob('job-own-1', {});
    assert.strictEqual(routines.hasJob('job-own-1'), true);
    routines.releaseJob('job-own-1', mine);
    assert.strictEqual(routines.hasJob('job-own-1'), false);
  });
  const realRunDiag = elevatedOps.runDiagnostics;
  try {
    await at('QA-2: diagnostics:run concorrente com o mesmo jobId -> 2a recusada; liberado no fim', async () => {
      let calls = 0;
      elevatedOps.runDiagnostics = async () => { calls++; await new Promise((r) => setTimeout(r, 50)); return { code: 0, timedOut: false, imported: true }; };
      const p1 = ipcHandlers['diagnostics:run'](trusted(), 'job-diag-1');
      await rejects(() => ipcHandlers['diagnostics:run'](trusted(), 'job-diag-1'), /jobId já em uso/);
      await rejects(() => ipcHandlers['routine:run'](trusted(), 'job-diag-1', 'temp', { modo: 'user' }), /jobId já em uso/);
      assert.strictEqual((await p1).code, 0);
      assert.strictEqual(calls, 1);
      assert.strictEqual(routines.hasJob('job-diag-1'), false);
    });
    await at('QA-2: com vigia tardia (lateWatch) o jobId fica reservado até o fim da vigia', async () => {
      let hooks = null;
      elevatedOps.runDiagnostics = async (h) => { hooks = h; return { code: null, timedOut: true, imported: false, lateWatch: true }; };
      const r = await ipcHandlers['diagnostics:run'](trusted(), 'job-diag-2');
      assert.strictEqual(r.lateWatch, true);
      assert.strictEqual(routines.hasJob('job-diag-2'), true, 'liberado antes da vigia terminar');
      hooks.onLateEnd();
      assert.strictEqual(routines.hasJob('job-diag-2'), false);
    });
  } finally {
    elevatedOps.runDiagnostics = realRunDiag;
  }
});

t('B3: kill confere nome + hora de criação no mesmo handle e recusa processo protegido (PPL)', () => {
  const s = operations.buildKillProcessScript(1234, 'app.exe', '134410807007890101');
  assert.match(s, /OpenProcess\(QUERY_LIMITED \| TERMINATE/);
  assert.match(s, /p\[1\] != creation\.ToString\(\)\) return 10/);
  assert.match(s, /if \(p\[2\] == "1"\) return 11/);
  assert.match(s, /GetProcessInformation\(h, 7/);
  throws(() => operations.buildKillProcessScript(1, "a'b.exe", '1'), /inválidos/);
  throws(() => operations.buildKillProcessScript(1, 'a.exe', '1; rm'), /inválidos/);
  for (const n of ['MsMpEng.exe', 'MsSense.exe', 'NisSrv.exe', 'SecurityHealthService.exe', 'smartscreen.exe', 'C:\\x\\ekrn.exe']) assert.ok(operations.isCriticalProcessName(n), n);
  assert.ok(!operations.isCriticalProcessName('notepad.exe'));
});

t('coerência estática (ids x HTML, ícones x fonte, renderer sem Node): scripts/test-static-coherence.js', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'test-static-coherence.js')], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, (r.stdout || '').split('\n').filter((l) => /FAIL/.test(l)).join(' | ') || r.stderr);
});

console.log('\n[2] Manifesto do core');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'checkup-unit-'));
try {
  const coreCopy = path.join(tmp, 'core');
  fs.mkdirSync(coreCopy);
  for (const f of coreTrust.CORE_FILES) fs.copyFileSync(path.join(ROOT, 'core', f), path.join(coreCopy, f));
  const manifestPath = path.join(tmp, 'core-manifest.json');
  const files = {};
  for (const f of coreTrust.CORE_FILES) files[f] = coreTrust.hashCoreFile(f, coreCopy);
  fs.writeFileSync(manifestPath, JSON.stringify({ format: 'checkup-core-manifest', version: 1, files }));
  t('manifesto confere', () => assert.strictEqual(coreTrust.getVerifiedCoreHashes(['ExecutarRotina.ps1'], { coreDir: coreCopy, manifestPath, enforce: true }).ok, true));
  fs.appendFileSync(path.join(coreCopy, 'ExecutarRotina.ps1'), '\r\n# adulterado\r\n');
  t('core alterado no disco é recusado', () => {
    const r = coreTrust.getVerifiedCoreHashes(['ExecutarRotina.ps1'], { coreDir: coreCopy, manifestPath, enforce: true });
    assert.strictEqual(r.ok, false);
    assert.match(r.reason, /diverge/);
  });
  t('manifesto ausente com enforce é recusado', () => assert.strictEqual(coreTrust.getVerifiedCoreHashes(['checkup.ps1'], { coreDir: coreCopy, manifestPath: path.join(tmp, 'nao.json'), enforce: true }).ok, false));
  t('arquivo fora da lista', () => assert.strictEqual(coreTrust.getVerifiedCoreHashes(['evil.ps1'], { coreDir: coreCopy, manifestPath, enforce: true }).ok, false));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

t('bootstrap: tamanho e nenhum dot-source antes da conferência', () => {
  const v = coreTrust.getVerifiedCoreHashes(['ExecutarRotina.ps1', 'RotinasLimpeza.ps1', 'PastaStatusElevada.ps1'], { enforce: false });
  assert.ok(v.ok);
  const body = coreTrust.buildRunProtectedFileBody('ExecutarRotina.ps1', ['-Rotina', 'sfc', '-StatusDirName', `checkup-${'a'.repeat(32)}`]);
  const script = coreTrust.buildTrustedBootstrap(v.hashes, body);
  const argLine = ps.buildElevatedScriptArgLine(script);
  assert.ok(argLine.length < 30000, `argLine com ${argLine.length} caracteres`);
  const firstExit42 = script.indexOf('exit 42');
  assert.ok(script.search(/Get-CkHash/) >= 0 && firstExit42 > 0);
  assert.ok(!/^\s*\.\s/m.test(script.slice(0, script.indexOf('# ---- corpo'))), 'dot-source dentro do bootstrap');
});

console.log('\n[3] Bootstrap elevado executado sem elevação (raiz trocada pela sandbox)');
if (!SANDBOX) {
  console.log('  [SKIP] informe -SandboxRoot <pasta> para rodar o bootstrap');
} else {
  const base = path.join(SANDBOX, 'bootstrap');
  fs.rmSync(base, { recursive: true, force: true });
  fs.mkdirSync(base, { recursive: true });
  const fakeRoot = path.join(base, 'ProgramData');
  const runPs = (script) => spawnSync(ps.POWERSHELL_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', ps.encodePs(script)], { encoding: 'utf8', timeout: 60000 }).status;
  const build = (hashes, marker, simulateDir) => {
    const body = `[IO.File]::WriteAllText(${ps.psSingleQuote(marker)}, $CheckupCoreDir)\nexit 0`;
    fs.mkdirSync(fakeRoot, { recursive: true });
    let s = coreTrust.buildTrustedBootstrap(hashes, body)
      .replace("[Environment]::GetFolderPath('CommonApplicationData')", ps.psSingleQuote(fakeRoot));
    if (simulateDir) {
      // Sem admin a ACL protegida não pode ser aplicada: simula só a criação para testar o hash
      s = s.replace('  Initialize-CkDir $pdApp $false', '  $null=[IO.Directory]::CreateDirectory($pdApp)')
        .replace('  Initialize-CkDir $CheckupCoreDir $true', '  $null=[IO.Directory]::CreateDirectory($CheckupCoreDir)');
    }
    return s;
  };
  const v = coreTrust.getVerifiedCoreHashes(['ExecutarRotina.ps1', 'RotinasLimpeza.ps1'], { enforce: false });
  const m1 = path.join(base, 'marker1.txt');
  const c1 = runPs(build(v.hashes, m1, false));
  t(`sem admin, pasta protegida recusada -> exit 43 e corpo não roda (obtido ${c1})`, () => assert.ok(c1 === 43 && !fs.existsSync(m1)));
  fs.rmSync(fakeRoot, { recursive: true, force: true });
  const m2 = path.join(base, 'marker2.txt');
  const c2 = runPs(build({ ...v.hashes, 'RotinasLimpeza.ps1': '0'.repeat(64) }, m2, true));
  t(`hash adulterado -> exit 42 e corpo não roda (obtido ${c2})`, () => assert.ok(c2 === 42 && !fs.existsSync(m2)));
  fs.rmSync(fakeRoot, { recursive: true, force: true });
  const m3 = path.join(base, 'marker3.txt');
  const c3 = runPs(build(v.hashes, m3, true));
  const copied = path.join(fakeRoot, 'CheckUP', 'core', 'ExecutarRotina.ps1');
  t(`hash correto -> exit 0 (obtido ${c3})`, () => assert.strictEqual(c3, 0));
  t('corpo usa a cópia protegida ($CheckupCoreDir)', () => assert.ok(fs.readFileSync(m3, 'utf8').endsWith(path.join('CheckUP', 'core'))));
  t('cópia idêntica ao core', () => assert.strictEqual(Buffer.compare(fs.readFileSync(copied), fs.readFileSync(path.join(ROOT, 'core', 'ExecutarRotina.ps1'))), 0));
  fs.rmSync(fakeRoot, { recursive: true, force: true });
  // Caminho real da ACL protegida (Initialize-CkDir/New-CkSec/Test-CkDir), com o SID do usuário
  // no lugar de Administradores. Regressão: variáveis do PowerShell ignoram maiúsculas, e os SIDs
  // $S/$A/$U eram sombreados por $s/$a/$u locais (exit 43 em toda rotina elevada da 1.4.0).
  const userSid = spawnSync(ps.POWERSHELL_EXE, ['-NoProfile', '-NonInteractive', '-Command', '[Security.Principal.WindowsIdentity]::GetCurrent().User.Value'], { encoding: 'utf8' }).stdout.trim();
  const buildAcl = (marker) => build(v.hashes, marker, false).replace("$ckSidAdm='S-1-5-32-544'", `$ckSidAdm=${ps.psSingleQuote(userSid)}`);
  const m4 = path.join(base, 'marker4.txt');
  const c4 = runPs(buildAcl(m4));
  t(`ACL protegida criada e conferida -> exit 0 (obtido ${c4})`, () => assert.ok(c4 === 0 && fs.existsSync(m4)));
  const m5 = path.join(base, 'marker5.txt');
  const c5 = runPs(buildAcl(m5));
  t(`pasta protegida existente é aceita na 2ª execução -> exit 0 (obtido ${c5})`, () => assert.ok(c5 === 0 && fs.existsSync(m5)));
  fs.rmSync(base, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------------------------
// [1h] Reconferência de segurança: P1 (isAppElevated falha fechado, sem cache do indeterminado) e
// P2 (app elevado: rotinas sem elevação vão pela pasta protegida, nada no %TEMP% do usuário).
// Nada aqui lança rotina nem pede UAC: os lançadores são stubs.
// ---------------------------------------------------------------------------------------------
ipcAsync.push(async () => {
  console.log('\n[1h] P1/P2: identidade indeterminada e app elevado sem %TEMP% do usuário');
  const at = async (name, fn) => {
    try { await fn(); pass++; console.log('  [PASS] ' + name); } catch (e) { fail++; console.log('  [FAIL] ' + name + ': ' + e.message); }
  };
  const realElev = realIsAppElevated;
  const restoreIdentity = () => { ps.setIdentityLoader(null); ps._setElevationProbeForTests(null); ps.resetIdentityCache(); };
  try {
    await at('P1: snapshot e reserva falham (null) -> true, sem cache', async () => {
      ps.resetIdentityCache();
      let calls = 0;
      ps.setIdentityLoader(() => { throw new Error('snapshot falhou'); });
      ps._setElevationProbeForTests(() => { calls++; return Promise.resolve(null); });
      assert.strictEqual(await realElev(), true);
      assert.strictEqual(await realElev(), true);
      assert.strictEqual(calls, 2, 'indeterminado ficou em cache');
    });
    await at('P1: reserva rejeita (erro/timeout) -> true, não rejeita', async () => {
      ps.resetIdentityCache();
      ps.setIdentityLoader(null);
      ps._setElevationProbeForTests(() => Promise.reject(new Error('timeout')));
      assert.strictEqual(await realElev(), true);
    });
    await at('P1: resultado determinado (false) fica em cache', async () => {
      ps.resetIdentityCache();
      let calls = 0;
      ps.setIdentityLoader(() => null);
      ps._setElevationProbeForTests(() => { calls++; return Promise.resolve(false); });
      assert.strictEqual(await realElev(), false);
      assert.strictEqual(await realElev(), false);
      assert.strictEqual(calls, 1);
    });
    await at('P1: snapshot com elevated:false vale sem chamar a reserva', async () => {
      ps.resetIdentityCache();
      ps.setIdentityLoader(() => ({ elevated: false }));
      ps._setElevationProbeForTests(() => { throw new Error('não devia chamar'); });
      assert.strictEqual(await realElev(), false);
    });
    await at('P1: falha depois de indeterminado -> nova tentativa acerta', async () => {
      ps.resetIdentityCache();
      let n = 0;
      ps.setIdentityLoader(null);
      ps._setElevationProbeForTests(() => Promise.resolve(n++ === 0 ? null : false));
      assert.strictEqual(await realElev(), true);
      assert.strictEqual(await realElev(), false);
    });
  } finally {
    restoreIdentity();
  }

  // P2: stubs (nenhum processo, nenhum mkdtemp no %TEMP% do usuário)
  const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
  const saved = {
    createCheckupTempDir: ps.createCheckupTempDir, createElevatedItemsDir: ps.createElevatedItemsDir,
    runInheritedElevated: ps.runInheritedElevated, runElevated: ps.runElevated, runUnelevatedFile: ps.runUnelevatedFile
  };
  const calls = { tempDir: 0, itemsDir: 0, inherited: [], uac: 0, unelevated: 0 };
  const itemsBase = fs.mkdtempSync(path.join(SANDBOX || os.tmpdir(), 'checkup-p2-'));
  ps.createCheckupTempDir = () => { calls.tempDir++; throw new Error('createCheckupTempDir chamado com app elevado'); };
  ps.createElevatedItemsDir = () => { calls.itemsDir++; const d = path.join(itemsBase, 'items' + calls.itemsDir); fs.mkdirSync(d); return d; };
  ps.runInheritedElevated = async (argLine) => { calls.inherited.push(argLine); return { code: 0, timedOut: false, error: null }; };
  ps.runElevated = async () => { calls.uac++; return { code: 1, timedOut: false, error: null }; };
  ps.runUnelevatedFile = async () => { calls.unelevated++; return { code: 1, timedOut: false, error: null }; };
  ps.resetIdentityCache();
  ps.setIdentityLoader(() => ({ elevated: true, sid: SID }));
  const decode = (argLine) => Buffer.from(argLine.split(' ').pop(), 'base64').toString('utf16le');
  const sysTemp = path.win32.join(ps.SYSTEM_ROOT_DIR, 'Temp').toLowerCase();
  try {
    const cases = [['driveraudit', ''], ['winget', ''], ['processfreeze', ''], ['regclean', ''], ['restore', 'abrir'], ['dns', 'flush']];
    for (const [k, modo] of cases) {
      await at('P2: app elevado, ' + k + (modo ? ' -Modo ' + modo : '') + ' -> pasta protegida, sem %TEMP% do usuário', async () => {
        const req = routines.validateRoutineRequest(k, { modo });
        assert.strictEqual(req.elevate, false);
        const r = await routines.prepareRoutineLaunch(req, { appElevated: true });
        assert.ok(!r.error, r.error);
        assert.strictEqual(r.launch, 'inherited');
        assert.strictEqual(r.tempDir, null);
        assert.strictEqual(r.rawArgs, null);
        assert.ok(r.statusFile.toLowerCase().startsWith(sysTemp + '\\checkup-'), r.statusFile);
        const script = decode(r.argLine);
        assert.match(script, /'-StatusDirName','checkup-[0-9a-f]{32}'/);
        assert.ok(script.includes("'-StatusReaderSid','" + SID + "'"));
        assert.ok(!script.includes('-StatusFile'));
        const b = await routines.prepareBatchLaunch([req], false, { appElevated: true });
        assert.strictEqual(b.launch, 'inherited');
        assert.strictEqual(b.tempDir, null);
        assert.ok(b.statusDir.toLowerCase().startsWith(sysTemp + '\\checkup-'));
        assert.ok(b.cancelFlag.toLowerCase().startsWith(b.statusDir.toLowerCase()));
      });
    }
    await at('P2: app elevado, rotina de perfil recusada no prepare (rotina e lote)', async () => {
      const req = routines.validateRoutineRequest('temp', { modo: 'user' });
      assert.strictEqual((await routines.prepareRoutineLaunch(req, { appElevated: true })).noAdmin, true);
      assert.strictEqual((await routines.prepareBatchLaunch([req], false, { appElevated: true })).noAdmin, true);
    });
    const hklmItem = { category: 'Software', key: 'HKEY_LOCAL_MACHINE\\SOFTWARE\\X', name: 'v' };
    await at('P2: app elevado, regclean apply com poucos itens -> -ItemsB64 + SHA, sem arquivo', async () => {
      const before = calls.itemsDir;
      const r = await routines.prepareRoutineLaunch(routines.validateRoutineRequest('regclean', { modo: 'apply', items: [hklmItem] }), { appElevated: true });
      assert.ok(!r.error, r.error);
      const script = decode(r.argLine);
      assert.ok(script.includes("'-ItemsB64'") && script.includes("'-ItemsSha256'") && !script.includes("'-ItemsFile'"));
      assert.strictEqual(calls.itemsDir, before);
      assert.strictEqual(r.itemsDir, null);
    });
    await at('P2: app elevado, regclean apply grande -> -ItemsFile na pasta exclusiva do elevado + SHA', async () => {
      const many = Array.from({ length: 400 }, (_, i) => ({ ...hklmItem, name: 'valor_' + i }));
      const r = await routines.prepareRoutineLaunch(routines.validateRoutineRequest('regclean', { modo: 'apply', items: many }), { appElevated: true });
      assert.ok(!r.error, r.error);
      assert.ok(r.itemsDir && r.itemsDir.startsWith(itemsBase), 'itemsDir fora da pasta do elevado');
      assert.strictEqual(r.tempDir, null);
      const script = decode(r.argLine);
      assert.ok(script.includes("'-ItemsFile','" + path.win32.join(r.itemsDir, ps.ELEVATED_ITEMS_FILE) + "'"));
      assert.ok(script.includes("'-ItemsSha256'") && !script.includes("'-ItemsB64'"));
      assert.ok(fs.existsSync(path.join(r.itemsDir, ps.ELEVATED_ITEMS_FILE)));
    });
    await at('P2: app elevado, lote misto (dns flush + sfc) -> UM processo herdado, sem UAC nem -File', async () => {
      calls.inherited.length = 0; calls.uac = 0; calls.unelevated = 0;
      const reqs = routines.validateBatchRequest([{ routineKey: 'dns', modo: 'flush' }, { routineKey: 'sfc' }, { routineKey: 'temp', modo: 'user' }]);
      const res = await routines.runBatch(reqs, {}, null, { appElevated: true });
      assert.strictEqual(calls.inherited.length, 1);
      assert.strictEqual(calls.uac, 0);
      assert.strictEqual(calls.unelevated, 0);
      assert.match(decode(calls.inherited[0]), /'-Lote','dns:flush,sfc'/);
      assert.strictEqual(res.results[2].outcome, 'no-admin');
    });
    await at('lote: progresso anuncia início e fim de cada trecho com o resultado de cada item (UI da manutenção)', async () => {
      const reqs = routines.validateBatchRequest([{ routineKey: 'dns', modo: 'flush' }, { routineKey: 'sfc' }, { routineKey: 'temp', modo: 'user' }]);
      const events = [];
      const res = await routines.runBatch(reqs, { onProgress: (p) => events.push(p) }, null, { appElevated: true });
      assert.ok(events.length >= 2, 'sem eventos');
      assert.ok(events.every((p) => Number.isFinite(p.percent)), 'evento sem percent');
      const start = events.find((p) => p.kind === 'segment-start');
      assert.ok(start && start.elevate === true && start.viaUac === false, 'segment-start ausente ou com UAC indevido (app elevado)');
      assert.deepStrictEqual(start.indexes, [0, 1]);
      const end = events.filter((p) => p.kind === 'segment-end').pop();
      assert.ok(end, 'segment-end ausente');
      assert.deepStrictEqual(end.finished.map((f) => f.index), [0, 1]);
      end.finished.forEach((f, k) => assert.strictEqual(f.outcome, res.results[k].outcome));
      // runRoutine (uma rotina) não repassa os eventos de trecho
      const single = [];
      await routines.runRoutine(routines.validateRoutineRequest('sfc', {}), { onProgress: (p) => single.push(p) }, null, { appElevated: true });
      assert.ok(single.every((p) => p.status === 'running'), 'runRoutine repassou evento de trecho');
    });
    await at('P2: app elevado, duplicates apply (perfil) -> no-admin sem preparar nada', async () => {
      const root = routines.getDuplicatesRoot();
      const req = routines.validateRoutineRequest('duplicates', { modo: 'apply', items: [{ path: path.win32.join(root, 'a.bin'), keepPath: path.win32.join(root, 'b.bin'), sha256: 'a'.repeat(64), size: 1 }] });
      const before = calls.inherited.length + calls.uac + calls.unelevated + calls.tempDir;
      const res = await routines.runRoutine(req, {}, null, { appElevated: true });
      assert.strictEqual(res.outcome, 'no-admin');
      assert.strictEqual(calls.inherited.length + calls.uac + calls.unelevated + calls.tempDir, before);
    });
    await at('P2: app NÃO elevado mantém o caminho antigo (sfc via UAC; winget via -File)', async () => {
      ps.createCheckupTempDir = saved.createCheckupTempDir;
      const a = await routines.prepareRoutineLaunch(routines.validateRoutineRequest('sfc', {}), { appElevated: false });
      assert.strictEqual(a.launch, 'uac');
      const b = await routines.prepareRoutineLaunch(routines.validateRoutineRequest('winget', {}), { appElevated: false });
      assert.strictEqual(b.launch, 'unelevated');
      assert.ok(b.tempDir);
      ps.removeCheckupTempDir(b.tempDir);
    });
    await at('P2: runInheritedElevated recusa linha fora do formato sem lançar nada', async () => {
      const r = await saved.runInheritedElevated('-NoProfile -Command calc');
      assert.strictEqual(r.code, 1);
      assert.match(String(r.error && r.error.message), /inválida/);
    });
  } finally {
    Object.assign(ps, saved);
    restoreIdentity();
    fs.rmSync(itemsBase, { recursive: true, force: true });
  }
});

(async () => {
  for (const f of ipcAsync) await f();
  console.log('\n[4] Lote real sem elevação na sandbox (TEMP/LOCALAPPDATA/USERPROFILE trocados)');
  if (!SANDBOX) {
    console.log('  [SKIP] informe -SandboxRoot <pasta> para rodar o lote');
  } else {
    const at = async (name, fn) => {
      try { await fn(); pass++; console.log(`  [PASS] ${name}`); } catch (e) { fail++; console.log(`  [FAIL] ${name}: ${e.message}`); }
    };
    const sb = path.join(SANDBOX, 'main-lote');
    fs.rmSync(sb, { recursive: true, force: true });
    const dirs = { TEMP: path.join(sb, 'Temp'), LOCALAPPDATA: path.join(sb, 'Local'), APPDATA: path.join(sb, 'Roaming'), USERPROFILE: path.join(sb, 'Profile') };
    for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
    const saved = {};
    for (const k of [...Object.keys(dirs), 'TMP']) saved[k] = process.env[k];
    Object.assign(process.env, dirs, { TMP: dirs.TEMP });
    try {
      for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(dirs.TEMP, `lixo${i}.tmp`), Buffer.alloc(64 * 1024));
      fs.writeFileSync(path.join(dirs.TEMP, 'checkup_preservado.txt'), 'x');
      const reqs = routines.validateBatchRequest([{ routineKey: 'temp', modo: 'user' }]);
      const progress = [];
      await at('lote temp:user na sandbox -> done, MB medidos e progresso', async () => {
        const res = await routines.runBatch(reqs, { onProgress: (p) => progress.push(p) }, 'job-unit-1', { appElevated: false });
        assert.strictEqual(res.outcome, 'done', JSON.stringify(res.results[0].status));
        assert.ok(!fs.existsSync(path.join(dirs.TEMP, 'lixo0.tmp')), 'lixo não removido');
        assert.ok(fs.existsSync(path.join(dirs.TEMP, 'checkup_preservado.txt')), 'arquivo do CheckUP removido');
        assert.ok(progress.length > 0 && progress.every((p) => Number.isFinite(p.percent)), 'sem progresso');
        assert.ok('measuredFreedMB' in res.results[0].status, 'sem measuredFreedMB');
      });
      for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(dirs.TEMP, `lixo${i}.tmp`), Buffer.alloc(1024));
      await at('cancelamento pelo jobId antes da 1a etapa -> cancelled, nada apagado', async () => {
        const p = routines.runBatch(routines.validateBatchRequest([{ routineKey: 'temp', modo: 'user' }, { routineKey: 'temp', modo: 'user' }]), {}, 'job-unit-2', { appElevated: false });
        assert.strictEqual(routines.cancelJob('job-unit-2').state, 'requested');
        const res = await p;
        assert.strictEqual(res.outcome, 'cancelled');
        assert.ok(res.results.every((r) => r.outcome === 'cancelled'));
        assert.ok(fs.existsSync(path.join(dirs.TEMP, 'lixo0.tmp')), 'apagou mesmo cancelado');
        assert.strictEqual(routines.hasJob('job-unit-2'), false);
      });
      await at('jobId duplicado: routine:run e routine:run-batch recusam enquanto o job vive; cancelar 2x é idempotente', async () => {
        const p = routines.runBatch(routines.validateBatchRequest([{ routineKey: 'temp', modo: 'user' }]), {}, 'job-dup-1', { appElevated: false });
        assert.strictEqual(routines.hasJob('job-dup-1'), true, 'job não registrado de forma síncrona');
        await rejects(() => ipcHandlers['routine:run'](trusted(), 'job-dup-1', 'temp', { modo: 'user' }), /jobId já em uso/);
        await rejects(() => ipcHandlers['routine:run-batch'](trusted(), 'job-dup-1', [{ routineKey: 'temp', modo: 'user' }]), /jobId já em uso/);
        assert.strictEqual(routines.cancelJob('job-dup-1').state, 'requested');
        assert.strictEqual(routines.cancelJob('job-dup-1').state, 'requested');
        await p;
        assert.strictEqual(routines.hasJob('job-dup-1'), false, 'job vazou após terminar');
        assert.deepStrictEqual(routines.cancelJob('job-dup-1'), { ok: false, state: 'unknown' });
      });
      await at('cancelar job inexistente pelo IPC devolve unknown (sem erro)', async () => {
        assert.deepStrictEqual(await ipcHandlers['routine:cancel'](trusted(), 'job-zzz-9'), { ok: false, state: 'unknown' });
      });
      await at('app elevado: rotina de perfil nem é lançada (no-admin)', async () => {
        const res = await routines.runBatch(reqs, {}, 'job-unit-3', { appElevated: true });
        assert.strictEqual(res.results[0].outcome, 'no-admin');
        assert.ok(fs.existsSync(path.join(dirs.TEMP, 'lixo0.tmp')));
      });
    } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
      fs.rmSync(sb, { recursive: true, force: true });
    }
  }
  console.log(`\nResultado: ${pass} PASS, ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})();
