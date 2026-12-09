'use strict';
// =====================================================================
// CheckUP Windows - Log de auditoria das rotinas
// O que rodou, quando, com que resultado e quantos MB (medidos pelo espaço livre antes/depois e
// contados pela rotina). Gravado pelo processo principal NÃO elevado em
// %LOCALAPPDATA%\CheckUP\auditoria.jsonl (uma linha JSON por rotina, últimas 500 entradas).
// Processo elevado nunca escreve no perfil: o resultado das rotinas elevadas chega pelo status da
// pasta protegida e é o main que grava aqui. Com o app inteiro elevado, o log fica só em memória
// nesta sessão (não grava no perfil) e entra igual no relatório exportado.
// =====================================================================
const path = require('path');
const fs = require('fs');
const os = require('os');

const MAX_ENTRIES = 500;
const memory = [];
let elevatedCheck = () => Promise.resolve(false);

function init({ isAppElevated } = {}) {
  if (typeof isAppElevated === 'function') elevatedCheck = isAppElevated;
}

function auditDir() {
  const base = process.env.LOCALAPPDATA && path.win32.isAbsolute(process.env.LOCALAPPDATA)
    ? process.env.LOCALAPPDATA
    : path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'CheckUP');
}

function auditFile() {
  return path.join(auditDir(), 'auditoria.jsonl');
}

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 100) / 100 : null; };
const text = (v, max) => String(v === undefined || v === null ? '' : v).replace(/[\r\n\0]+/g, ' ').slice(0, max);

// Normaliza a entrada (só campos conhecidos, tamanhos limitados)
function normalize(e) {
  return {
    time: (typeof e.time === 'string' && !Number.isNaN(Date.parse(e.time)))
      ? new Date(e.time).toISOString()
      : new Date(Number.isFinite(e.time) ? e.time : Date.now()).toISOString(),
    rotina: text(e.rotina, 32),
    modo: text(e.modo, 16),
    elevated: e.elevated === true,
    outcome: text(e.outcome, 16),
    status: text(e.status, 16),
    msg: text(e.msg, 300),
    measuredMB: num(e.measuredMB),
    countedMB: num(e.countedMB),
    items: Number.isInteger(e.items) ? e.items : null,
    durationMs: Number.isInteger(e.durationMs) ? e.durationMs : null,
    batchId: text(e.batchId, 40)
  };
}

function readFileEntries() {
  try {
    const raw = fs.readFileSync(auditFile(), 'utf8');
    return raw.split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
  } catch (_) {
    return [];
  }
}

// Grava as entradas (append; quando passa do limite, reescreve só as últimas MAX_ENTRIES)
async function record(entries) {
  const list = (Array.isArray(entries) ? entries : [entries]).filter(Boolean).map(normalize);
  if (!list.length) return { ok: true, written: 0 };
  memory.push(...list);
  while (memory.length > MAX_ENTRIES) memory.shift();
  if (await elevatedCheck().catch(() => true)) return { ok: true, written: 0, memoryOnly: true };
  try {
    const dir = auditDir();
    fs.mkdirSync(dir, { recursive: true });
    if (fs.lstatSync(dir).isSymbolicLink()) return { ok: false, error: 'pasta de auditoria é link' };
    const file = auditFile();
    fs.appendFileSync(file, list.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
    const all = readFileEntries();
    if (all.length > MAX_ENTRIES) {
      fs.writeFileSync(file, all.slice(-MAX_ENTRIES).map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
    }
    return { ok: true, written: list.length };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// Últimas `limit` entradas (arquivo; se o arquivo não puder ser lido, as da memória).
// Com o app elevado não lê o perfil: só a memória desta sessão.
async function list(limit = 100) {
  const elevated = await elevatedCheck().catch(() => true);
  const fromFile = elevated ? [] : readFileEntries();
  const src = fromFile.length ? fromFile : memory;
  return src.slice(-Math.max(1, Math.min(MAX_ENTRIES, limit))).map(normalize);
}

module.exports = { init, record, list, auditFile, normalize, MAX_ENTRIES };
