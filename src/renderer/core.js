// =====================================================================
// CheckUP Windows - Renderer: núcleo (estado global, escapeHtml, toasts e fila de boot)
// Carregado primeiro. Cada área (src/renderer/*.js) registra seu boot em CK_BOOT; o último
// script (boot.js) executa todos, em ordem, no DOMContentLoaded.
// =====================================================================
const CK_BOOT = [];
// Renderer isolado (sandbox + contextIsolation, sem Node): DOM, gráficos e chamadas a
// window.checkupAPI (src/preload.js). Toda operação de sistema roda no processo principal.
// O contextBridge cria o global (não configurável) checkupAPI: usado direto, sem redeclarar.

let btnCheckup, btnFullMaintenance, logArea, sysChart, networkChart, btnSchedule;
let networkHistory = [0];
let previousNetworkBytes = null;
let previousNetworkSampleTime = null;
let diskCharts = [];
let realtimeMetricsRunning = false;
let isAppPaused = false; // <-- NOVA TRAVA GLOBAL
let smoothRealtimeValues = [0, 0, 0];
let uptimeChart, tempChart, diskTempChart, deepCleanChartInstance = null;
let installedProgramsList = [];

// Gráficos: atualiza a instância existente (updateOptions/updateSeries) em vez de destruir e
// recriar o SVG a cada atualização. Só recria se o elemento mudou ou saiu do DOM.
function ckUpsertChart(chart, el, options) {
    if (chart && chart.el === el && el.isConnected) {
        const { series, chart: _chartCfg, ...rest } = options;
        try {
            // updateOptions redesenha o SVG: só quando algo além da série mudou (ex.: cor do estado)
            const sig = JSON.stringify(rest, (k, v) => (typeof v === 'function' ? String(v) : v));
            if (sig !== chart.__ckSig) { chart.updateOptions(rest, false, false, false); chart.__ckSig = sig; }
            chart.updateSeries(series, false);
            return chart;
        } catch (_) { /* cai na recriação abaixo */ }
    }
    if (chart) { try { chart.destroy(); } catch (_) {} }
    const fresh = new ApexCharts(el, options);
    fresh.render();
    const { series: _s, chart: _c, ...restFresh } = options;
    fresh.__ckSig = JSON.stringify(restFresh, (k, v) => (typeof v === 'function' ? String(v) : v));
    return fresh;
}

// Tabela de discos com mini-gráfico por unidade: mesmas unidades = só atualiza texto e série
function ckRenderDiskTable(area, drives) {
    const sig = drives.map((d) => String(d.Drive)).join('|');
    const usageOf = (d) => parseFloat(String(d.Uso || '0').replace('%', '').replace(',', '.')) || 0;
    const sameLayout = area.dataset.diskSig === sig && diskCharts.length === drives.length && diskCharts.every((c) => c.el && c.el.isConnected);
    if (sameLayout) {
        const rows = area.querySelectorAll('tr[data-disk-row]');
        drives.forEach((d, i) => {
            const cells = rows[i] ? rows[i].children : null;
            if (cells) { cells[1].textContent = d.Uso; cells[2].textContent = d.Livre; cells[3].textContent = d.Total; }
            diskCharts[i].updateSeries([usageOf(d)], false);
        });
        return;
    }
    let html = '<table><tr><th>Drive</th><th>Uso</th><th>Livre</th><th>Total</th><th>Visual</th></tr>';
    if (drives.length) {
        drives.forEach((d, index) => {
            html += `<tr data-disk-row><td>${escapeHtml(d.Drive)}</td><td>${escapeHtml(d.Uso)}</td><td>${escapeHtml(d.Livre)}</td><td>${escapeHtml(d.Total)}</td><td><div class="disk-chart" id="diskChart${index}"></div></td></tr>`;
        });
    } else {
        html += '<tr><td colspan="5">Nenhum disco detectado</td></tr>';
    }
    html += '</table>';
    diskCharts.forEach((chart) => { try { chart.destroy(); } catch (_) {} });
    diskCharts = [];
    area.innerHTML = html;
    area.dataset.diskSig = sig;
    drives.forEach((disk, index) => {
        const el = document.getElementById(`diskChart${index}`);
        if (!el) return;
        const chart = new ApexCharts(el, {
            series: [usageOf(disk)],
            chart: { type: 'radialBar', width: 34, height: 34, sparkline: { enabled: true } },
            colors: ['#fbbf24'],
            plotOptions: { radialBar: { hollow: { size: '25%' }, track: { background: 'rgba(255,255,255,0.08)', strokeWidth: '100%' }, dataLabels: { show: false } } },
            stroke: { lineCap: 'round' }
        });
        chart.render();
        diskCharts.push(chart);
    });
}

function escapeHtml(text) {
    return String(text || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function showToast(type = 'info', title = '', message = '', durationMs = 4000) {
    const container = document.getElementById('toastContainer');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;

    let iconName = 'info';
    let iconColor = '#cf663f';
    if (type === 'success') {
        iconName = 'check_circle';
        iconColor = '#10b981';
    } else if (type === 'error') {
        iconName = 'error';
        iconColor = '#ef4444';
    } else if (type === 'warning') {
        iconName = 'warning';
        iconColor = '#fbbf24';
    }

    const titleHtml = title 
        ? `<div style="font-weight:700;margin-bottom:2px;color:var(--text-primary);font-size:13px;">${escapeHtml(title)}</div>` 
        : '';

    toast.innerHTML = `
        <span class="material-symbols-outlined toast-icon" style="color: ${iconColor};">${iconName}</span>
        <div class="toast-message">
            ${titleHtml}
            <div>${escapeHtml(message)}</div>
        </div>
    `;

    container.appendChild(toast);

    requestAnimationFrame(() => {
        toast.classList.add('toast-show');
    });

    setTimeout(() => {
        toast.classList.remove('toast-show');
        setTimeout(() => {
            if (toast.parentNode) toast.parentNode.removeChild(toast);
        }, 400);
    }, durationMs);
}
window.showToast = showToast;

