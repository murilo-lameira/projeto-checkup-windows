'use strict';
// =====================================================================
// CheckUP Windows - Canais IPC (whitelist) com validação estrita
// Cada canal faz UMA operação específica. Não existe canal genérico de exec/PowerShell.
// Todo handler confere event.senderFrame: só o frame principal com a URL file:// do index.html.
// =====================================================================
const { ipcMain } = require('electron');
const ps = require('./ps');
const routines = require('./routines');
const operations = require('./operations');
const elevatedOps = require('./elevatedOps');
const programs = require('./programs');
const audit = require('./audit');
const snapshot = require('./snapshot');

const EVENT_CHANNEL = 'checkup:event';

class InvalidArg extends Error {}

// ---------------------------------------------------------------------
// Validadores
// ---------------------------------------------------------------------
const JOB_ID_RE = /^job-[a-z0-9]{1,16}-\d{1,9}$/;
function vJobId(v) {
  if (typeof v !== 'string' || !JOB_ID_RE.test(v)) throw new InvalidArg('jobId inválido');
  return v;
}
function vInt(v, min, max) {
  if (!Number.isInteger(v) || v < min || v > max) throw new InvalidArg('número fora do limite');
  return v;
}
function vBool(v) {
  if (typeof v !== 'boolean') throw new InvalidArg('booleano esperado');
  return v;
}
function vText(v, max, { allowEmpty = false } = {}) {
  if (typeof v !== 'string' || v.length > max || (!allowEmpty && !v.trim()) || /[\0\r\n]/.test(v)) throw new InvalidArg('texto inválido');
  return v;
}
// Id opaco de programa da última listagem (programs.js): '<geração>-<índice>'
function vAppId(v) {
  if (typeof v !== 'string' || !/^\d{1,9}-\d{1,6}$/.test(v)) throw new InvalidArg('id de programa inválido');
  return v;
}
// Argumento opcional 'fresh' (ignora o cache do snapshot): nenhum ou um booleano
function vOptFresh(args) {
  if (args.length === 0) return false;
  if (args.length !== 1) throw new InvalidArg('argumentos inesperados');
  return vBool(args[0]);
}
function vNoArgs(args) {
  if (args.length !== 0) throw new InvalidArg('argumentos inesperados');
}
// Reserva o jobId de forma SÍNCRONA (chamar antes de qualquer await do handler)
function reserveJobId(jobId) {
  const job = routines.reserveJob(vJobId(jobId));
  if (!job) throw new InvalidArg('jobId já em uso');
  return job;
}

// Executável portátil (electron-builder): roda extraído em %TEMP%\checkup-windows, pasta gravável
// pelo usuário. Relançar elevado dali daria token de Administrador a arquivos plantáveis.
const PORTABLE_RELAUNCH_HINT = 'Na versão portátil o CheckUP não reinicia como Administrador (ele roda de uma pasta temporária que qualquer programa seu pode alterar). Use o instalador para as rotinas que pedem Administrador. As rotinas elevadas individuais continuam funcionando: cada uma pede o UAC do Windows.';
function isPortableRun() {
  const v = process.env.PORTABLE_EXECUTABLE_FILE;
  return typeof v === 'string' && v !== '';
}

// ---------------------------------------------------------------------
// Registro dos handlers
// ---------------------------------------------------------------------
function registerIpcHandlers({ app, getAllowedUrl, getMainWindow, relaunchAsAdmin, log }) {
  const isTrustedSender = (event) => {
    try {
      const frame = event.senderFrame;
      const win = getMainWindow();
      if (!frame || !win || win.isDestroyed()) return false;
      if (event.sender !== win.webContents) return false;
      if (frame !== win.webContents.mainFrame) return false;
      return frame.url === getAllowedUrl();
    } catch (_) {
      return false;
    }
  };

  const sendEvent = (event, jobId, type, payload) => {
    try {
      if (!event.sender.isDestroyed()) event.sender.send(EVENT_CHANNEL, { jobId, type, payload });
    } catch (_) {}
  };

  // Uma entrada de auditoria por rotina executada (o main não elevado grava no perfil; resultado
  // das rotinas elevadas chega pelo status da pasta protegida). Invalida o cache afetado.
  const recordAudit = (results, batchId) => {
    try {
      const entries = (results || []).filter(Boolean).map((r) => {
        const st = r.status && typeof r.status === 'object' ? r.status : {};
        return {
          rotina: r.routineKey || st.rotina,
          modo: r.modo || '',
          elevated: r.elevated === true,
          outcome: r.outcome,
          status: st.status || '',
          msg: st.msg || '',
          measuredMB: st.measuredFreedMB,
          countedMB: st.metricDeltaMB,
          items: Number.isInteger(st.itemsAffected) ? st.itemsAffected : null,
          durationMs: Number.isInteger(st.durationMs) ? st.durationMs : null,
          batchId
        };
      });
      audit.record(entries).catch(() => {});
      snapshot.invalidate('wasted', 'security', 'antivirus', 'disk', 'startup', 'processes');
    } catch (err) {
      log(`Auditoria: ${err.message}`);
    }
  };

  const CHANNELS = {};
  const handle = (channel, fn) => {
    CHANNELS[channel] = true;
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event, ...args) => {
      if (!isTrustedSender(event)) {
        log(`IPC recusado (remetente não confiável): ${channel}`);
        throw new Error('Remetente não autorizado.');
      }
      try {
        return await fn(event, ...args);
      } catch (err) {
        if (err instanceof InvalidArg) {
          log(`IPC recusado (argumento inválido) em ${channel}: ${err.message}`);
          throw new Error(`Argumento inválido: ${err.message}`);
        }
        log(`IPC erro em ${channel}: ${err && (err.stack || err.message)}`);
        throw new Error('Falha interna na operação.');
      }
    });
  };

  // --- Dados ---
  // Telemetria em tempo real: push no canal 'checkup:telemetry' (src/main/telemetry.js), sem canal invoke
  handle('system:info', (e, ...a) => { vNoArgs(a); return operations.getSystemInfo(); });
  handle('system:is-elevated', (e, ...a) => { vNoArgs(a); return ps.isAppElevated(); });
  handle('data:diagnostic', (e, ...a) => { vNoArgs(a); return operations.readDiagnosticData(); });
  handle('data:history', (e, ...a) => { vNoArgs(a); return operations.readHistory(); });

  // --- Rotinas do core (ExecutarRotina.ps1) ---
  // Elevação decidida só pelo mapa do main (memory.md seção 7); o renderer não escolhe UAC.
  handle('routine:run', async (event, jobId, routineKey, opts, ...rest) => {
    vNoArgs(rest);
    vJobId(jobId);
    let req;
    try {
      req = routines.validateRoutineRequest(routineKey, opts);
    } catch (err) {
      throw new InvalidArg(err.message);
    }
    // Reserva síncrona: nenhum await entre a checagem e o registro do jobId
    const reservation = reserveJobId(jobId);
    try {
      const appElevated = await ps.isAppElevated();
      // Rotina de perfil com o app elevado: nem inicia (o core recusaria com exit 6)
      if (routines.isProfileRoutine(req.routineKey, req.modo) && appElevated) {
        const res = { outcome: 'no-admin', status: { rotina: req.routineKey, status: 'error', requiresNoAdmin: true, msg: 'O CheckUP está rodando como Administrador.' }, exitCode: 6, elevated: false };
        recordAudit([{ ...res, routineKey: req.routineKey, modo: req.modo }], jobId);
        return res;
      }
      const res = await routines.runRoutine(req, {
        onProgress: (st) => sendEvent(event, jobId, 'onProgress', st),
        onStillRunning: (st) => sendEvent(event, jobId, 'onStillRunning', st)
      }, jobId, { appElevated, reservation });
      recordAudit([{ ...res, routineKey: req.routineKey, modo: req.modo }], jobId);
      return res;
    } finally {
      routines.releaseJob(jobId, reservation);
    }
  });

  // Várias rotinas selecionadas: um processo por trecho de mesma elevação (um UAC só para o
  // trecho elevado), progresso real (campo percent) e cancelamento pelo jobId.
  handle('routine:run-batch', async (event, jobId, list, ...rest) => {
    vNoArgs(rest);
    vJobId(jobId);
    let reqs;
    try {
      reqs = routines.validateBatchRequest(list);
    } catch (err) {
      throw new InvalidArg(err.message);
    }
    const reservation = reserveJobId(jobId);
    try {
      const appElevated = await ps.isAppElevated();
      const res = await routines.runBatch(reqs, {
        onProgress: (st) => sendEvent(event, jobId, 'onProgress', st),
        onStillRunning: (st) => sendEvent(event, jobId, 'onStillRunning', st)
      }, jobId, { appElevated, reservation });
      recordAudit(res.results, jobId);
      return res;
    } finally {
      routines.releaseJob(jobId, reservation);
    }
  });

  // Cancelar: só o jobId (nenhum caminho, PID ou nome de arquivo vem do renderer)
  handle('routine:cancel', (e, jobId, ...rest) => {
    vNoArgs(rest);
    return routines.cancelJob(vJobId(jobId));
  });

  // --- Auditoria (o que rodou, quando, resultado, MB) ---
  handle('audit:list', (e, limit, ...rest) => {
    vNoArgs(rest);
    return audit.list(limit === undefined ? 100 : vInt(limit, 1, audit.MAX_ENTRIES));
  });

  // --- Processos ---
  handle('process:list-top', (e, ...a) => operations.listTopProcesses({ fresh: vOptFresh(a) }));
  handle('process:inspect', (e, pid, ...a) => { vNoArgs(a); return operations.inspectProcess(vInt(pid, 1, 0x7fffffff)); });
  handle('process:kill', (e, pid, ...a) => { vNoArgs(a); return operations.killProcess(vInt(pid, 1, 0x7fffffff)); });

  // --- Inicialização ---
  handle('startup:list', (e, ...a) => operations.listStartupItems({ fresh: vOptFresh(a) }));
  handle('startup:toggle', (e, name, enabled, location, ...a) => {
    vNoArgs(a);
    return operations.toggleStartupItem(vText(name, 260), vBool(enabled), vText(location, 512, { allowEmpty: true }));
  });

  // --- Disco (TRIM/Defrag agora é a rotina 'trim') ---
  handle('disk:smart', (e, ...a) => { vNoArgs(a); return operations.getDiskSmart(); });
  handle('disk:benchmark', (e, ...a) => { vNoArgs(a); return operations.runDiskBenchmark(); });

  // --- Limpeza (a Limpeza Profunda é um lote de rotinas) ---
  handle('clean:wasted-space', (e, ...a) => operations.getWastedSpace({ fresh: vOptFresh(a) }));

  // --- Segurança (restaurar o Defender é a rotina 'shield') ---
  handle('security:status', (e, ...a) => operations.getSecurityStatus({ fresh: vOptFresh(a) }));
  handle('security:antivirus', (e, ...a) => operations.getAntivirusDetails({ fresh: vOptFresh(a) }));

  // --- Diagnóstico (checkup.ps1 elevado) ---
  // jobId reservado de forma síncrona (mesma reserva das rotinas); com a vigia tardia (lateWatch)
  // a reserva só é liberada quando ela termina, para os eventos não cruzarem com outro job.
  handle('diagnostics:run', async (event, jobId, ...a) => {
    vNoArgs(a);
    const reservation = reserveJobId(jobId);
    let lateWatch = false;
    try {
      const res = await elevatedOps.runDiagnostics({
        onLateImport: () => { routines.releaseJob(jobId, reservation); sendEvent(event, jobId, 'onLateImport', null); },
        onLateEnd: () => { routines.releaseJob(jobId, reservation); sendEvent(event, jobId, '__end', null); }
      });
      lateWatch = !!(res && res.lateWatch);
      return res;
    } finally {
      if (!lateWatch) routines.releaseJob(jobId, reservation);
    }
  });

  // --- Bateria ---
  handle('battery:charge', (e, ...a) => { vNoArgs(a); return operations.getBatteryCharge(); });
  handle('battery:details', (e, ...a) => { vNoArgs(a); return operations.getBatteryDetails(); });
  handle('battery:open-report', (e, ...a) => { vNoArgs(a); return operations.openBatteryReport(); });

  // --- Agendamento ---
  handle('schedule:status', (e, ...a) => { vNoArgs(a); return elevatedOps.getScheduleStatus(); });
  handle('schedule:detect-legacy', (e, ...a) => { vNoArgs(a); return elevatedOps.detectUnsafeLegacyTasks(); });
  handle('schedule:remove-legacy', (e, names, ...a) => {
    vNoArgs(a);
    if (!Array.isArray(names) || names.length === 0 || names.length > elevatedOps.KNOWN_CHECKUP_TASK_NAMES.length
      || !names.every((n) => elevatedOps.KNOWN_CHECKUP_TASK_NAMES.includes(n))) {
      throw new InvalidArg('nomes de tarefa fora da whitelist');
    }
    return elevatedOps.removeLegacyTasks(names);
  });
  handle('schedule:create', (e, day, time, ...a) => {
    vNoArgs(a);
    vInt(day, 1, 28);
    const m = typeof time === 'string' ? time.match(/^(\d{2}):(\d{2})$/) : null;
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new InvalidArg('horário inválido');
    return elevatedOps.createSchedule(day, time);
  });
  handle('schedule:delete', (e, ...a) => { vNoArgs(a); return elevatedOps.deleteSchedule(); });

  // --- Programas instalados ---
  handle('apps:list', (e, ...a) => { vNoArgs(a); return programs.listInstalledApps(); });
  handle('get-file-icon', (e, id, ...a) => { vNoArgs(a); return programs.getAppIcon(app, vAppId(id)); });
  handle('apps:plan-uninstall', (e, id, ...a) => { vNoArgs(a); return programs.planUninstall(vAppId(id)); });
  handle('apps:uninstall', (e, id, ...a) => { vNoArgs(a); return programs.uninstallApp(vAppId(id)); });

  // --- Relatório exportado ---
  handle('report:save-open', (e, html, ...a) => {
    vNoArgs(a);
    if (typeof html !== 'string' || !html.startsWith('<!DOCTYPE html>') || html.length > 5 * 1024 * 1024) throw new InvalidArg('relatório inválido');
    return operations.saveAndOpenReport(html);
  });

  // --- Relançar como Administrador ---
  handle('relaunch-as-admin', (e, ...a) => {
    vNoArgs(a);
    if (isPortableRun()) return { ok: false, portable: true, error: PORTABLE_RELAUNCH_HINT };
    return relaunchAsAdmin();
  });

  // Pré-carrega o cache de unidades de rede sem bloquear a inicialização
  programs.getNetworkDriveLetters();
  return Object.keys(CHANNELS);
}

module.exports = { registerIpcHandlers, EVENT_CHANNEL, PORTABLE_RELAUNCH_HINT, isPortableRun };
