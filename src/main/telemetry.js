'use strict';
// =====================================================================
// CheckUP Windows - Telemetria em tempo real (processo principal)
// - CPU/RAM: os.cpus()/os.freemem() no próprio Node (sem processo externo).
// - Bytes de rede: UM powershell.exe persistente. O main escreve uma linha no stdin a cada tique
//   e o PowerShell responde uma linha JSON no stdout (NetworkInterface.GetIPStatistics, .NET).
//   Nada de netstat a cada 2 s (eram ~1.800 processos por hora).
// - Pausa: janela oculta ou minimizada -> o tique para (o PowerShell fica parado no ReadLine, sem
//   CPU e sem processo novo); restaurar/mostrar retoma.
// - Se o PowerShell morrer ou travar, reinicia com espera crescente (1 s, 2 s, 4 s... até 60 s),
//   só enquanto a janela estiver visível. Ao fechar o app: 'q' no stdin, fim do stdin e kill.
// - Envio ao renderer: canal fixo 'checkup:telemetry' (só números e dois textos curtos).
// =====================================================================
const os = require('os');
const { spawn } = require('child_process');
const ps = require('./ps');

const CHANNEL = 'checkup:telemetry';
const TICK_MS = 2000;
const REPLY_TIMEOUT_MS = 10000;
const BACKOFF_MAX_MS = 60000;

const NET_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  'while ($true) {',
  '    $cmd = [Console]::In.ReadLine()',
  "    if ($null -eq $cmd -or $cmd -eq 'q') { break }",
  '    $rx = [long]0; $tx = [long]0',
  '    foreach ($n in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {',
  "        if ($n.OperationalStatus -ne 'Up') { continue }",
  "        if ($n.NetworkInterfaceType -eq 'Loopback' -or $n.NetworkInterfaceType -eq 'Tunnel') { continue }",
  '        try { $s = $n.GetIPStatistics(); $rx += $s.BytesReceived; $tx += $s.BytesSent } catch {}',
  '    }',
  "    [Console]::Out.WriteLine('{\"rx\":' + $rx + ',\"tx\":' + $tx + ',\"t\":' + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + '}')",
  '    [Console]::Out.Flush()',
  '}'
].join('\n');

let prevCpu = null;
function cpuPercent() {
  try {
    const cpus = os.cpus();
    if (!cpus || !cpus.length) return 0;
    let idle = 0; let total = 0;
    for (const c of cpus) { for (const k in c.times) total += c.times[k]; idle += c.times.idle; }
    if (!prevCpu) { prevCpu = { idle, total }; return 0; }
    const di = idle - prevCpu.idle; const dt = total - prevCpu.total;
    prevCpu = { idle, total };
    if (dt <= 0) return 0;
    return Math.min(100, Math.max(0, Math.round((100 - (100 * di / dt)) * 10) / 10));
  } catch (_) { return 0; }
}

function connectionInfo() {
  try {
    let isUp = false; let connType = 'Desconectado';
    for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
      for (const a of addrs) {
        if (a.internal || a.family !== 'IPv4') continue;
        isUp = true;
        if (/wi-?fi|wireless|wlan/i.test(name)) connType = 'Wi-Fi';
        else if (connType === 'Desconectado') connType = 'Cabo (Ethernet)';
      }
    }
    return { isUp, connType };
  } catch (_) { return { isUp: false, connType: 'Desconectado' }; }
}

class TelemetryService {
  constructor({ log = () => {}, spawnFn = spawn, tickMs = TICK_MS } = {}) {
    this.log = log;
    this.spawnFn = spawnFn;
    this.tickMs = tickMs;
    this.win = null;
    this.child = null;
    this.buf = '';
    this.timer = null;
    this.waitingSince = 0;
    this.backoffMs = 1000;
    this.restartTimer = null;
    this.stopped = false;
    this.spawnCount = 0;
    this.lastNet = null;
  }

  // Liga a telemetria à janela: pausa/retoma pelos eventos do BrowserWindow
  attach(win) {
    this.win = win;
    const sync = () => this.syncState();
    for (const ev of ['hide', 'show', 'minimize', 'restore']) win.on(ev, sync);
    win.on('closed', () => this.stop());
    win.webContents.on('did-finish-load', sync);
    this.syncState();
  }

  isVisible() {
    const w = this.win;
    return !!(w && !w.isDestroyed() && w.isVisible() && !w.isMinimized());
  }

  syncState() {
    if (this.stopped) return;
    if (this.isVisible()) this.resume(); else this.pause();
  }

  get paused() { return !this.timer; }

  resume() {
    if (this.timer || this.stopped) return;
    if (!this.child && !this.restartTimer) this.startChild();
    this.timer = setInterval(() => this.tick(), this.tickMs);
    this.tick();
  }

  pause() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    // Reinício pendente fica para quando a janela voltar (nada de processo novo oculto)
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null; }
  }

  startChild() {
    if (this.child || this.stopped) return;
    let child;
    try {
      child = this.spawnFn(ps.POWERSHELL_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', ps.encodePs(NET_SCRIPT)], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch (err) {
      this.log(`Telemetria: falha ao iniciar o PowerShell (${err.message})`);
      this.scheduleRestart();
      return;
    }
    this.spawnCount++;
    this.child = child;
    this.buf = '';
    this.waitingSince = 0;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => this.onData(d));
    child.on('error', () => {});
    child.on('exit', (code) => {
      if (this.child !== child) return;
      this.child = null;
      if (!this.stopped) {
        this.log(`Telemetria: PowerShell encerrou (código ${code}); reiniciando em ${this.backoffMs} ms`);
        this.scheduleRestart();
      }
    });
    if (child.stdin) child.stdin.on('error', () => {});
  }

  scheduleRestart() {
    if (this.stopped || this.restartTimer) return;
    if (!this.isVisible()) return; // retoma no próximo show/restore
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, BACKOFF_MAX_MS);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.isVisible()) this.startChild();
    }, delay);
  }

  onData(d) {
    this.buf += d;
    let idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (!line) continue;
      try {
        const j = JSON.parse(line);
        if (Number.isFinite(j.rx) && Number.isFinite(j.tx)) {
          this.lastNet = { rx: j.rx, tx: j.tx, t: Number(j.t) || Date.now() };
          this.waitingSince = 0;
          this.backoffMs = 1000;
        }
      } catch (_) {}
    }
    if (this.buf.length > 65536) this.buf = '';
  }

  tick() {
    if (this.stopped) return;
    // PowerShell travado (sem resposta há 10 s): mata; o 'exit' agenda o reinício
    if (this.child && this.waitingSince && Date.now() - this.waitingSince > REPLY_TIMEOUT_MS) {
      this.log('Telemetria: PowerShell sem resposta; encerrando para reiniciar.');
      try { this.child.kill(); } catch (_) {}
    } else if (this.child && this.child.stdin && this.child.stdin.writable) {
      if (!this.waitingSince) this.waitingSince = Date.now();
      try { this.child.stdin.write('s\n'); } catch (_) {}
    }
    this.send();
  }

  send() {
    const w = this.win;
    if (!w || w.isDestroyed()) return;
    const payload = {
      cpu: cpuPercent(),
      totalMem: os.totalmem(),
      freeMem: os.freemem(),
      net: connectionInfo(),
      rx: this.lastNet ? this.lastNet.rx : null,
      tx: this.lastNet ? this.lastNet.tx : null,
      netTime: this.lastNet ? this.lastNet.t : null,
      time: Date.now()
    };
    try { w.webContents.send(CHANNEL, payload); } catch (_) {}
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.pause();
    const child = this.child;
    this.child = null;
    if (child) {
      try { child.stdin.write('q\n'); child.stdin.end(); } catch (_) {}
      setTimeout(() => { try { child.kill(); } catch (_) {} }, 1000).unref();
    }
  }
}

module.exports = { TelemetryService, CHANNEL, NET_SCRIPT };
