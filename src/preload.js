'use strict';
// =====================================================================
// CheckUP Windows - Ponte do renderer (sandbox + contextIsolation)
// Expõe SÓ window.checkupAPI: uma função por operação, cada uma ligada a um canal fixo do
// main (src/main/ipc.js). Nunca expõe ipcRenderer, nem canal genérico de exec/PowerShell.
// =====================================================================
const { contextBridge, ipcRenderer } = require('electron');

const EVENT_CHANNEL = 'checkup:event';
const TELEMETRY_CHANNEL = 'checkup:telemetry';
const telemetryListeners = new Set();

// Telemetria empurrada pelo main (src/main/telemetry.js): só números e dois textos curtos
ipcRenderer.on(TELEMETRY_CHANNEL, (_event, data) => {
  if (!data || typeof data !== 'object') return;
  for (const fn of telemetryListeners) { try { fn(data); } catch (_) {} }
});
const jobs = new Map();
let jobSeq = 0;

ipcRenderer.on(EVENT_CHANNEL, (_event, msg) => {
  if (!msg || typeof msg.jobId !== 'string') return;
  const job = jobs.get(msg.jobId);
  if (!job) return;
  if (msg.type === '__end') {
    jobs.delete(msg.jobId);
    return;
  }
  const fn = job.hooks[msg.type];
  if (typeof fn === 'function') {
    try { fn(msg.payload); } catch (_) {}
    if (msg.type === 'onLateImport') jobs.delete(msg.jobId);
  }
});

// Chamada com eventos de progresso (hooks = { onProgress, onStillRunning, onStep, onLateImport }).
// O listener sai ao terminar; se o main avisar que segue vigiando (lateWatch), fica até o '__end'.
function newJobId() {
  return `job-${Date.now().toString(36)}-${++jobSeq}`;
}

// hooks.onJobId(jobId) recebe o id (para cancelar pelo routine:cancel)
function invokeJob(channel, args, hooks) {
  const jobId = newJobId();
  if (hooks && typeof hooks.onJobId === 'function') { try { hooks.onJobId(jobId); } catch (_) {} }
  const safeHooks = {};
  if (hooks && typeof hooks === 'object') {
    for (const k of ['onProgress', 'onStillRunning', 'onStep', 'onLateImport']) {
      if (typeof hooks[k] === 'function') safeHooks[k] = hooks[k];
    }
  }
  jobs.set(jobId, { hooks: safeHooks });
  return ipcRenderer.invoke(channel, jobId, ...args).then((res) => {
    if (!(res && res.lateWatch)) jobs.delete(jobId);
    else setTimeout(() => jobs.delete(jobId), 120000);
    return res;
  }, (err) => {
    jobs.delete(jobId);
    throw err;
  });
}

const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

const checkupAPI = Object.freeze({
  // Telemetria (push do main; pausa com a janela oculta/minimizada). Devolve a função que desinscreve.
  onTelemetry: (cb) => {
    if (typeof cb !== 'function') return () => {};
    telemetryListeners.add(cb);
    return () => telemetryListeners.delete(cb);
  },
  // Dados
  getSystemInfo: call('system:info'),
  isAppElevated: call('system:is-elevated'),
  readDiagnosticData: call('data:diagnostic'),
  readHistory: call('data:history'),
  // Rotinas do core: opts = { modo, timeout, items, backupName } (a elevação é decidida pelo main)
  runRoutine: (routineKey, opts, hooks) => invokeJob('routine:run', [routineKey, opts || {}], hooks),
  // Lote: list = [{ routineKey, modo }]; um UAC só para o trecho elevado; hooks.onJobId para cancelar
  runRoutineBatch: (list, hooks) => invokeJob('routine:run-batch', [list], hooks),
  // Cancelamento: só o jobId
  cancelRoutine: (jobId) => ipcRenderer.invoke('routine:cancel', jobId),
  // Auditoria das rotinas (últimas entradas)
  listAudit: (limit) => (limit === undefined ? ipcRenderer.invoke('audit:list') : ipcRenderer.invoke('audit:list', limit)),
  // Processos
  listTopProcesses: (fresh) => (fresh === true ? ipcRenderer.invoke('process:list-top', true) : ipcRenderer.invoke('process:list-top')),
  inspectProcess: (pid) => ipcRenderer.invoke('process:inspect', pid),
  killProcess: (pid) => ipcRenderer.invoke('process:kill', pid),
  // Inicialização
  listStartupItems: (fresh) => (fresh === true ? ipcRenderer.invoke('startup:list', true) : ipcRenderer.invoke('startup:list')),
  toggleStartupItem: (name, enabled, location) => ipcRenderer.invoke('startup:toggle', name, enabled, location),
  // Disco
  getDiskSmart: call('disk:smart'),
  runDiskBenchmark: call('disk:benchmark'),
  // Limpeza
  getWastedSpace: (fresh) => (fresh === true ? ipcRenderer.invoke('clean:wasted-space', true) : ipcRenderer.invoke('clean:wasted-space')),
  // Segurança
  getSecurityStatus: (fresh) => (fresh === true ? ipcRenderer.invoke('security:status', true) : ipcRenderer.invoke('security:status')),
  getAntivirusDetails: (fresh) => (fresh === true ? ipcRenderer.invoke('security:antivirus', true) : ipcRenderer.invoke('security:antivirus')),
  // Diagnóstico
  runDiagnostics: (hooks) => invokeJob('diagnostics:run', [], hooks),
  // Bateria
  getBatteryCharge: call('battery:charge'),
  getBatteryDetails: call('battery:details'),
  openBatteryReport: call('battery:open-report'),
  // Agendamento
  getScheduleStatus: call('schedule:status'),
  detectLegacyTasks: call('schedule:detect-legacy'),
  removeLegacyTasks: (names) => ipcRenderer.invoke('schedule:remove-legacy', names),
  createSchedule: (day, time) => ipcRenderer.invoke('schedule:create', day, time),
  deleteSchedule: call('schedule:delete'),
  // Programas instalados (ações por id da lista lida pelo main)
  listInstalledApps: call('apps:list'),
  getAppIcon: (appId) => ipcRenderer.invoke('get-file-icon', appId),
  planUninstall: (appId) => ipcRenderer.invoke('apps:plan-uninstall', appId),
  uninstall: (appId) => ipcRenderer.invoke('apps:uninstall', appId),
  // Relatório exportado e elevação do app
  saveAndOpenReport: (html) => ipcRenderer.invoke('report:save-open', html),
  relaunchAsAdmin: call('relaunch-as-admin')
});

contextBridge.exposeInMainWorld('checkupAPI', checkupAPI);
