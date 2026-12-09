#!/usr/bin/env node
// Smoke test do CheckUP no Electron real, sem executar rotinas.
//  - Abre o app com --remote-debugging-port (CDP) e o perfil (TEMP/TMP/LOCALAPPDATA/APPDATA/USERPROFILE)
//    apontado para uma sandbox. A janela NUNCA aparece: o Electron roda pelo lançador
//    scripts/smoke-hidden-launcher.js (show:false + offscreen, show()/focus() neutralizados).
//  - Conta os processos powershell.exe / NETSTAT.EXE filhos do app (abertura, aba Otimização,
//    regime e minimizado), mede o tempo de abertura e coleta erros do console.
//  - Clica nas abas (sem clicar em botão de rotina), minimiza e restaura a janela (simulado pelo
//    lançador) e confere se a telemetria atualiza e pausa.
//  - Tempo limite global (-TimeoutSec, padrão 180): se estourar, mata a árvore de processos do app
//    (e filhos órfãos vistos pelo vigia), grava o relatório parcial e sai com código 1.
// Uso: node scripts/smoke-electron.js -SandboxRoot <pasta> [-Json <arquivo>] [-TimeoutSec <s>]
'use strict';

const path = require('path');
const fs = require('fs');
const http = require('http');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const argOf = (name) => { const i = argv.findIndex((a) => a.toLowerCase() === `-${name.toLowerCase()}` || a.toLowerCase() === `--${name.toLowerCase()}`); return i >= 0 ? argv[i + 1] : ''; };
const SANDBOX = argOf('SandboxRoot');
const JSON_OUT = argOf('Json');
if (!SANDBOX) { console.error('Informe -SandboxRoot <pasta>.'); process.exit(2); }
const TIMEOUT_MS = Math.max(30, Number(argOf('TimeoutSec')) || 180) * 1000;
const PORT = 9300 + Math.floor(Math.random() * 500);
const PS_EXE = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------------------------
// Vigia de processos: um PowerShell que lista powershell/netstat a cada 250 ms (JSON por linha)
// ---------------------------------------------------------------------------------------------
function startWatcher() {
  const script = [
    '$ErrorActionPreference = "SilentlyContinue"',
    'while ($true) {',
    '  $l = @(Get-CimInstance Win32_Process -Filter "Name=\'powershell.exe\' OR Name=\'NETSTAT.EXE\' OR Name=\'electron.exe\'" | ForEach-Object { @{ p = $_.ProcessId; pp = $_.ParentProcessId; n = $_.Name } })',
    '  [Console]::Out.WriteLine((ConvertTo-Json -Compress -InputObject @{ t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); l = $l }))',
    '  Start-Sleep -Milliseconds 250',
    '}'
  ].join('\n');
  const child = spawn(PS_EXE, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true });
  const seen = new Map(); // pid -> { name, parent, firstT, lastT }
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      try {
        const snap = JSON.parse(line);
        for (const p of [].concat(snap.l || [])) {
          if (!p || p.p === child.pid) continue;
          const cur = seen.get(p.p);
          if (cur) cur.lastT = snap.t; else seen.set(p.p, { name: p.n, parent: p.pp, firstT: snap.t, lastT: snap.t });
        }
        watcher.lastSnapT = snap.t;
      } catch (_) {}
    }
  });
  const watcher = { child, seen, lastSnapT: 0 };
  return watcher;
}

// Processos (powershell/netstat) descendentes do PID raiz do app
function appChildren(watcher, rootPid) {
  const isDesc = (pid, depth = 0) => {
    if (depth > 6) return false;
    const e = watcher.seen.get(pid);
    if (!e) return false;
    if (e.parent === rootPid) return true;
    return isDesc(e.parent, depth + 1);
  };
  const out = [];
  for (const [pid, e] of watcher.seen) {
    if (e.name.toLowerCase() === 'electron.exe') continue;
    if (isDesc(pid)) out.push({ pid, ...e });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// CDP mínimo (WebSocket global do Node 22+)
// ---------------------------------------------------------------------------------------------
function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => { let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => { try { resolve(JSON.parse(s)); } catch (e) { reject(e); } }); }).on('error', reject);
  });
}
async function connectCdp() {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const list = await getJson(`http://127.0.0.1:${PORT}/json/list`);
      const page = list.find((p) => p.type === 'page' && /index\.html/.test(p.url));
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
        let id = 0;
        const pending = new Map();
        const listeners = [];
        ws.onmessage = (m) => {
          const msg = JSON.parse(m.data);
          if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); } else listeners.forEach((fn) => fn(msg));
        };
        const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
        const evaluate = async (expr) => {
          const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
          if (r.result && r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
          return r.result && r.result.result ? r.result.result.value : undefined;
        };
        return { ws, send, evaluate, onEvent: (fn) => listeners.push(fn) };
      }
    } catch (_) {}
    await sleep(300);
  }
  throw new Error('CDP indisponível');
}

// Controle da janela invisível: comandos para o lançador (minimize | restore | quit)
let ctlSeq = 0;
function windowCtl(ctlFile, action) { fs.appendFileSync(ctlFile, `${++ctlSeq} ${action}
`); }

// Mata a árvore do app e qualquer filho (powershell/netstat) visto pelo vigia que ainda esteja vivo
function killAppTree(watcher, rootPid) {
  const out = { root: false, orphans: 0 };
  if (rootPid) {
    const r = spawnSync('taskkill', ['/PID', String(rootPid), '/T', '/F'], { windowsHide: true });
    out.root = r.status === 0;
  }
  if (watcher && rootPid) {
    for (const p of appChildren(watcher, rootPid)) {
      try { process.kill(p.pid, 0); } catch (_) { continue; }
      spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true });
      out.orphans++;
    }
  }
  return out;
}

const state = { report: null, watcher: null, rootPid: 0, cdp: null };
function writeReport() {
  if (!state.report) return;
  console.log(JSON.stringify(state.report, null, 2));
  if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify(state.report, null, 2));
}
const globalTimer = setTimeout(() => {
  const r = state.report || (state.report = { errors: [], steps: {} });
  r.timedOut = true;
  r.errors.push(`smoke: tempo limite global de ${TIMEOUT_MS / 1000} s estourado`);
  r.steps.timeoutKill = killAppTree(state.watcher, state.rootPid);
  try { state.watcher && state.watcher.child.kill(); } catch (_) {}
  try { state.cdp && state.cdp.ws.close(); } catch (_) {}
  writeReport();
  process.exit(1);
}, TIMEOUT_MS);

async function main() {
  const report = { port: PORT, errors: [], steps: {} };
  state.report = report;
  const sbProfile = path.join(SANDBOX, 'smoke-profile');
  for (const d of ['Temp', 'AppData\\Local', 'AppData\\Roaming']) fs.mkdirSync(path.join(sbProfile, d), { recursive: true });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  Object.assign(env, {
    TEMP: path.join(sbProfile, 'Temp'), TMP: path.join(sbProfile, 'Temp'),
    LOCALAPPDATA: path.join(sbProfile, 'AppData', 'Local'), APPDATA: path.join(sbProfile, 'AppData', 'Roaming'),
    USERPROFILE: sbProfile
  });
  // App invisível: pasta própria com package.json + cópia do lançador (main relativo, mesmo drive)
  const appDir = path.join(SANDBOX, 'smoke-app');
  fs.mkdirSync(appDir, { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'smoke-hidden-launcher.js'), path.join(appDir, 'launcher.js'));
  fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: 'checkup-smoke', main: 'launcher.js' }));
  const ctlFile = path.join(appDir, 'ctl.txt');
  fs.writeFileSync(ctlFile, '');
  Object.assign(env, { SMOKE_ROOT: ROOT, SMOKE_CTL: ctlFile, SMOKE_HARD_LIMIT_MS: String(TIMEOUT_MS + 15000) });
  const electronBin = require(path.join(ROOT, 'node_modules', 'electron'));
  const watcher = startWatcher();
  state.watcher = watcher;
  await sleep(1500);

  const t0 = Date.now();
  const app = spawn(electronBin, [appDir, `--remote-debugging-port=${PORT}`], { cwd: ROOT, env, windowsHide: true, stdio: 'ignore' });
  const rootPid = app.pid;
  state.rootPid = rootPid;
  const cdp = await connectCdp();
  state.cdp = cdp;
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  cdp.onEvent((msg) => {
    if (msg.method === 'Runtime.exceptionThrown') report.errors.push(`exception: ${JSON.stringify(msg.params.exceptionDetails).slice(0, 300)}`);
    if (msg.method === 'Runtime.consoleAPICalled' && (msg.params.type === 'error' || msg.params.type === 'assert')) report.errors.push(`console.${msg.params.type}: ${msg.params.args.map((a) => a.value || a.description).join(' ').slice(0, 300)}`);
    if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') report.errors.push(`log: ${msg.params.entry.text.slice(0, 300)}`);
  });
  // Erros anteriores à conexão: a página guarda em window.__ckErrors (se existir)
  // Espera a página carregar
  let loadedAt = 0;
  for (let k = 0; k < 100; k++) {
    const st = await cdp.evaluate('document.readyState').catch(() => '');
    if (st === 'complete') { loadedAt = Date.now(); break; }
    await sleep(100);
  }
  await sleep(500);
  report.steps.pageLoadMs = loadedAt - t0;
  report.steps.navTiming = await cdp.evaluate('(() => { const n = performance.getEntriesByType("navigation")[0]; return n ? { dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd) } : null; })()');

  // Abertura: até nenhum processo filho novo aparecer por 4 s e só restar o PowerShell persistente
  // da telemetria (no máximo 1 filho vivo); máx. 30 s
  let lastNew = Date.now();
  let lastCount = 0;
  while (Date.now() - t0 < 30000) {
    const c = appChildren(watcher, rootPid);
    const active = c.filter((p) => watcher.lastSnapT - p.lastT < 400).length;
    if (c.length !== lastCount) { lastCount = c.length; lastNew = Date.now(); }
    if (Date.now() - lastNew > 4000 && active <= 1) break;
    await sleep(250);
  }
  const startup = appChildren(watcher, rootPid);
  const alive = startup.filter((p) => watcher.lastSnapT - p.lastT < 400);
  const exited = startup.filter((p) => watcher.lastSnapT - p.lastT >= 400);
  const lastExit = exited.reduce((m, p) => Math.max(m, p.lastT), 0);
  report.steps.startup = {
    powershell: startup.filter((p) => /powershell/i.test(p.name)).length,
    persistentAlive: alive.length,
    netstat: startup.filter((p) => /netstat/i.test(p.name)).length,
    untilLastChildExitMs: lastExit ? lastExit - t0 : 0,
    readyMs: Date.now() - t0 - 4000
  };

  const telemetryValue = () => cdp.evaluate('(() => { const ids = ["insightCpuValue","insightRamValue","radRamVal","valNetStatus"]; const o = {}; for (const id of ids) { const e = document.getElementById(id); if (e) o[id] = e.textContent; } o.__tick = window.__ckTelemetryTicks || 0; return o; })()');

  // Abas: clica em cada uma (só navegação)
  const tabs = await cdp.evaluate('Array.from(document.querySelectorAll(".nav-tab")).map(t => t.dataset.target)');
  report.steps.tabs = tabs;
  const countNow = () => appChildren(watcher, rootPid).length;
  const perTab = {};
  for (const target of tabs) {
    const before = countNow();
    await cdp.evaluate(`document.querySelector('.nav-tab[data-target="${target}"]').click()`);
    await sleep(target === 'otimizacaoPage' ? 6000 : 3000);
    perTab[target] = countNow() - before;
  }
  // Segundo clique na Otimização (cache)
  {
    await cdp.evaluate('document.querySelector(\'.nav-tab[data-target="dashboardPage"]\').click()');
    await sleep(500);
    const before = countNow();
    await cdp.evaluate('document.querySelector(\'.nav-tab[data-target="otimizacaoPage"]\').click()');
    await sleep(5000);
    perTab.otimizacaoPage_2 = countNow() - before;
  }
  report.steps.perTabNewProcesses = perTab;
  await cdp.evaluate('document.querySelector(\'.nav-tab[data-target="dashboardPage"]\').click()');

  // Regime: 20 s visível
  {
    const before = countNow();
    const tv1 = await telemetryValue();
    await sleep(20000);
    const tv2 = await telemetryValue();
    report.steps.steady20s = { newProcesses: countNow() - before, telemetryBefore: tv1, telemetryAfter: tv2 };
  }
  // Minimizado: 15 s sem processo novo e sem tick de telemetria
  {
    windowCtl(ctlFile, 'minimize');
    await sleep(1500);
    const before = countNow();
    const tv1 = await telemetryValue();
    await sleep(15000);
    const tv2 = await telemetryValue();
    report.steps.minimized15s = { newProcesses: countNow() - before, ticksBefore: tv1.__tick, ticksAfter: tv2.__tick };
    windowCtl(ctlFile, 'restore');
    await sleep(6000);
    const tv3 = await telemetryValue();
    report.steps.restored = { ticks: tv3.__tick, resumed: tv3.__tick > tv2.__tick };
  }

  // Fecha o app e confere filhos órfãos
  windowCtl(ctlFile, 'quit');
  await sleep(3000);
  try { process.kill(rootPid, 0); killAppTree(watcher, rootPid); report.steps.forcedKill = true; } catch (_) { report.steps.forcedKill = false; }
  await sleep(1500);
  const leftovers = appChildren(watcher, rootPid).filter((p) => watcher.lastSnapT - p.lastT < 400);
  report.steps.leftoverChildren = leftovers.length;
  watcher.child.kill();
  try { cdp.ws.close(); } catch (_) {}

  clearTimeout(globalTimer);
  writeReport();
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  try { killAppTree(state.watcher, state.rootPid); } catch (_) {}
  try { state.watcher && state.watcher.child.kill(); } catch (_) {}
  process.exit(1);
});
