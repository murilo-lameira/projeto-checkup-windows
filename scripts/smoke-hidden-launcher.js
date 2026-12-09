// Lançador invisível do smoke (scripts/smoke-electron.js). Não use direto: o smoke copia este arquivo
// para <SandboxRoot>/smoke-app/launcher.js (com um package.json próprio) e roda o Electron nessa pasta.
//  - Carrega o main.js do projeto (SMOKE_ROOT) com toda BrowserWindow forçada a show:false + offscreen,
//    fora da tela, sem foco e sem barra de tarefas. show()/focus()/maximize() nunca chegam ao Windows.
//  - Visibilidade simulada: show()/hide()/minimize()/restore() só mudam um estado interno e emitem o
//    evento correspondente, então a telemetria (src/main/telemetry.js) pausa e retoma como no app real.
//  - Controle pelo arquivo SMOKE_CTL: cada linha "<seq> <comando>" (minimize | restore | quit).
'use strict';

const Module = require('module');
const path = require('path');
const fs = require('fs');

const ROOT = process.env.SMOKE_ROOT;
const CTL = process.env.SMOKE_CTL || '';
const HARD_LIMIT_MS = Math.max(10000, Number(process.env.SMOKE_HARD_LIMIT_MS) || 180000);
if (!ROOT) { process.stderr.write('SMOKE_ROOT ausente\n'); process.exit(2); }

const realElectron = require('electron');
const RealBW = realElectron.BrowserWindow;
const NOOP_METHODS = ['focus', 'showInactive', 'moveTop', 'maximize', 'setFullScreen', 'setAlwaysOnTop', 'flashFrame', 'center', 'setPosition', 'setBounds'];
for (const m of NOOP_METHODS) RealBW.prototype[m] = function () {};
const windows = new Set();

class HiddenBW extends RealBW {
  constructor(opts = {}) {
    const o = { ...opts, show: false, focusable: false, skipTaskbar: true, x: -6000, y: -6000, paintWhenInitiallyHidden: true };
    o.webPreferences = { ...(opts.webPreferences || {}), offscreen: true, backgroundThrottling: false };
    super(o);
    let visible = false;
    let minimized = false;
    this.show = () => { if (!visible) { visible = true; this.emit('show'); } };
    this.hide = () => { if (visible) { visible = false; this.emit('hide'); } };
    this.isVisible = () => visible;
    this.isMinimized = () => minimized;
    this.minimize = () => { if (!minimized) { minimized = true; this.emit('minimize'); } };
    this.restore = () => { if (minimized) { minimized = false; this.emit('restore'); } };
    this.isFocused = () => visible && !minimized;
    windows.add(this);
    this.on('closed', () => windows.delete(this));
  }
}

const proxy = new Proxy(realElectron, { get: (t, p) => (p === 'BrowserWindow' ? HiddenBW : t[p]) });
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return proxy;
  if (req === 'electron-reloader') return () => {};
  return origLoad.call(this, req, ...rest);
};

// Controle por arquivo (o smoke escreve; aqui só se lê)
let lastSeq = 0;
function pollControl() {
  if (!CTL) return;
  let txt = '';
  try { txt = fs.readFileSync(CTL, 'utf8'); } catch (_) { return; }
  for (const line of txt.split(/\r?\n/)) {
    const m = /^(\d+)\s+(\w+)$/.exec(line.trim());
    if (!m || Number(m[1]) <= lastSeq) continue;
    lastSeq = Number(m[1]);
    const cmd = m[2];
    if (cmd === 'quit') { realElectron.app.quit(); continue; }
    for (const w of windows) {
      if (w.isDestroyed()) continue;
      if (cmd === 'minimize') w.minimize();
      else if (cmd === 'restore') w.restore();
    }
  }
}
setInterval(pollControl, 200).unref();

// Trava de segurança: o processo nunca sobrevive ao limite, mesmo se o smoke morrer.
setTimeout(() => { realElectron.app.exit(3); }, HARD_LIMIT_MS).unref();

require(path.join(ROOT, 'main.js'));
