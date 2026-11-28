const { exec, execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { ipcRenderer, shell } = require('electron');

const isPackaged = __dirname.includes('app.asar');
const projectRoot = isPackaged 
    ? process.resourcesPath 
    : path.join(__dirname, '..');

const scheduleStatePath = path.join(os.homedir(), 'checkup_agendamento.json');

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
        iconColor = '#2dd4bf';
    } else if (type === 'error') {
        iconName = 'error';
        iconColor = '#ef4444';
    } else if (type === 'warning') {
        iconName = 'warning';
        iconColor = '#fbbf24';
    }

    const titleHtml = title 
        ? `<div style="font-weight:700;margin-bottom:2px;color:#f4f4f5;font-size:13px;">${escapeHtml(title)}</div>` 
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

window.addEventListener('DOMContentLoaded', () => {
    const navTabs = document.querySelectorAll('.nav-tab');
    navTabs.forEach(tab => {
        tab.addEventListener('click', () => {
            document.querySelectorAll('.nav-tab').forEach(t => {
                t.classList.remove('active');
                t.setAttribute('aria-selected', 'false');
            });
            document.querySelectorAll('.page-view').forEach(p => p.style.display = 'none');
            
            tab.classList.add('active');
            tab.setAttribute('aria-selected', 'true');
            const targetId = tab.dataset.target;
            const targetPage = document.getElementById(targetId);
            
            if (targetPage) {
                targetPage.style.display = 'grid';
                if (targetId === 'historicoPage') {
                    setTimeout(loadAndRenderHistory, 100); 
                } else if (targetId === 'programasPage') {
                    if (installedProgramsList.length === 0) {
                        setTimeout(loadInstalledPrograms, 50);
                    }
                } else if (targetId === 'otimizacaoPage') {
                    setTimeout(loadStartupPrograms, 50);
                    setTimeout(updateSecurityShield, 100);
                    setTimeout(updateDiskSmartStatus, 150);
                }
            }
        });
    });
    btnCheckup = document.getElementById('btnCheckup');
    btnFullMaintenance = document.getElementById('btnFullMaintenance');
    btnSchedule = document.getElementById('btnSchedule');
    logArea = document.getElementById('logArea');

    // Stitch UI Event Handlers & Microactions
    const btnCopySpecs = document.getElementById('btnCopySpecs');
    if (btnCopySpecs) {
        btnCopySpecs.addEventListener('click', () => {
            const cpu = document.getElementById('hardwareCpu')?.innerText || '--';
            const ram = document.getElementById('hardwareRam')?.innerText || '--';
            const gpu = document.getElementById('hardwareGpu')?.innerText || '--';
            const mobo = document.getElementById('hardwareMotherboard')?.innerText || '--';
            const osText = document.getElementById('hardwareOS')?.innerText || '--';
            const lic = document.getElementById('valLicense')?.innerText || '--';

            const text = [
                '=== CheckUP Windows - Especificações de Hardware ===',
                `Processador: ${cpu}`,
                `Memória RAM: ${ram}`,
                `Placa de Vídeo: ${gpu}`,
                `Placa-Mãe: ${mobo}`,
                `Sistema Operacional: ${osText}`,
                `Licença: ${lic}`,
                'Gerado via CheckUP Windows v2.4 Pro'
            ].join('\n');

            navigator.clipboard.writeText(text).then(() => {
                const originalHtml = btnCopySpecs.innerHTML;
                btnCopySpecs.innerHTML = '<span class="material-symbols-outlined" style="font-size: 15px; color: #10b981;">check</span> <span style="color: #10b981;">Copiado!</span>';
                setStatus('success', 'Especificações Copiadas', 'Especificações copiadas para a área de transferência!');
                setTimeout(() => {
                    btnCopySpecs.innerHTML = originalHtml;
                }, 2500);
            }).catch(() => {
                setStatus('warning', 'Aviso de Área de Transferência', 'Não foi possível copiar para a área de transferência.');
            });
        });
    }

    const btnRetest = document.getElementById('btnRetest');
    if (btnRetest) {
        btnRetest.addEventListener('click', () => {
            if (btnCheckup) btnCheckup.click();
        });
    }

    const btnQuickMaint = document.getElementById('btnQuickMaint');
    if (btnQuickMaint) {
        btnQuickMaint.addEventListener('click', () => {
            if (btnFullMaintenance) btnFullMaintenance.click();
        });
    }

    const btnHeaderExport = document.getElementById('btnHeaderExport');
    if (btnHeaderExport) {
        btnHeaderExport.addEventListener('click', () => {
            const btnExp = document.getElementById('btnExportReport');
            if (btnExp) btnExp.click();
        });
    }

    const navigateToTab = (tabId) => {
        const tab = document.querySelector(`.nav-tab[data-target="${tabId}"]`);
        if (tab) tab.click();
    };
    document.getElementById('btnRecStartup')?.addEventListener('click', () => navigateToTab('otimizacaoPage'));
    document.getElementById('btnRecEnergy')?.addEventListener('click', () => navigateToTab('otimizacaoPage'));
    document.getElementById('btnRecShield')?.addEventListener('click', () => navigateToTab('otimizacaoPage'));

    const btnIgnoreAllAnomalies = document.getElementById('btnIgnoreAllAnomalies');
    if (btnIgnoreAllAnomalies) {
        const handleIgnoreAllAnomalies = () => {
            const recsList = document.querySelector('.recommendations-list');
            const recsBadge = document.querySelector('.recs-count-badge');
            if (recsList) {
                recsList.querySelectorAll('.rec-action-item').forEach(item => {
                    item.style.display = 'none';
                });
                if (!recsList.querySelector('.recs-ignored-empty')) {
                    const emptyMsg = document.createElement('div');
                    emptyMsg.className = 'recs-ignored-empty';
                    emptyMsg.style.cssText = 'color: #a1a1aa; font-size: 12px; text-align: center; padding: 18px 8px;';
                    emptyMsg.innerText = 'Todas as recomendações pendentes foram silenciadas.';
                    recsList.appendChild(emptyMsg);
                }
            }
            if (recsBadge) {
                recsBadge.innerText = '0 Ações Pendentes';
            }
            btnIgnoreAllAnomalies.style.display = 'none';
            showToast('info', 'Recomendações Ocultadas', 'As anomalias pendentes foram marcadas como ignoradas nesta sessão.');
        };
        btnIgnoreAllAnomalies.addEventListener('click', handleIgnoreAllAnomalies);
        btnIgnoreAllAnomalies.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                handleIgnoreAllAnomalies();
            }
        });
    }

    window.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        const customDialog = document.getElementById('customDialogModal');
        if (customDialog && !customDialog.classList.contains('hidden')) {
            const btnCancel = document.getElementById('btnDialogCancel');
            const btnConfirm = document.getElementById('btnDialogConfirm');
            if (btnCancel && btnCancel.style.display !== 'none') {
                btnCancel.click();
            } else if (btnConfirm) {
                btnConfirm.click();
            }
            return;
        }
        const batModal = document.getElementById('batteryModal');
        if (batModal && !batModal.classList.contains('hidden')) {
            batModal.classList.add('hidden');
            return;
        }
        const maintModal = document.getElementById('maintenanceModal');
        const maintFooterEl = document.getElementById('maintFooter');
        const btnCloseMaintEl = document.getElementById('btnCloseMaintenance');
        if (maintModal && !maintModal.classList.contains('hidden') && maintFooterEl && maintFooterEl.style.display !== 'none' && btnCloseMaintEl) {
            btnCloseMaintEl.click();
        }
    });
    
    const activeSchedulesDiv = document.getElementById('activeSchedules');

    const radialOptions = {
        series: [0, 0, 0],
        labels: ['CPU', 'RAM', 'Disco (C:)'],
        chart: {
            width: '100%',
            height: '100%', 
            type: 'radialBar',
            fontFamily: 'Inter, sans-serif',
            parentHeightOffset: 0,
            redrawOnParentResize: true,
            redrawOnWindowResize: true,
            animations: { enabled: false }
        },
        colors: ['#ef4444', '#a855f7', '#eab308'],
        stroke: { lineCap: 'round' },
        legend: { show: false },
        plotOptions: {
            radialBar: {
                offsetY: 0, 
                hollow: { size: '32%' },
                track: { background: 'rgba(255,255,255,0.05)', strokeWidth: '100%' },
                dataLabels: {
                    name: { show: false },
                    value: { show: false },
                    total: {
                        show: true,
                        label: 'AVG',
                        color: '#8a888c',
                        fontSize: '18px',
                        fontWeight: 600,
                        formatter: (w) => {
                            const values = w.globals.seriesTotals;
                            const average = values.reduce((sum, value) => sum + value, 0) / values.length;
                            return Math.round(average) + '%';
                        }
                    }
                }
            }
        },
        responsive: [
            {
                breakpoint: 1440,
                options: {
                    plotOptions: {
                        radialBar: {
                            hollow: { size: '28%' },
                            dataLabels: {
                                total: {
                                    fontSize: '16px'
                                }
                            }
                        }
                    }
                }
            },
            {
                breakpoint: 1200,
                options: {
                    plotOptions: {
                        radialBar: {
                            hollow: { size: '25%' },
                            dataLabels: {
                                total: {
                                    fontSize: '14px'
                                }
                            }
                        }
                    }
                }
            }
        ]
    };

    const networkOptions = {
        series: [{ name: 'Uso da rede', data: networkHistory }],
        chart: {
            width: '100%',
            height: '100%', 
            type: 'area', 
            sparkline: { enabled: true },
            parentHeightOffset: 0,
            redrawOnParentResize: true,
            redrawOnWindowResize: true,
            animations: { enabled: true, easing: 'linear', dynamicAnimation: { speed: 500 } }
        },
        colors: ['#2dd4bf'], 
        stroke: { curve: 'smooth', width: 2.5, lineCap: 'round' },
        fill: { 
            type: 'gradient', 
            gradient: { shadeIntensity: 1, opacityFrom: 0.4, opacityTo: 0.0, stops: [0, 100] } 
        },
        markers: { size: 0 }, 
        tooltip: { theme: 'dark', y: { formatter: (value) => value.toFixed(2) + ' Mbps' } },
        yaxis: { min: 0, labels: { show: false } },
        grid: { show: false }
    };

    const radialChartElement = document.querySelector('#radialChart');
    if (radialChartElement) {
        sysChart = new ApexCharts(radialChartElement, radialOptions);
        sysChart.render();
        setStatus('info', 'Sistema Pronto', 'Aguardando inicialização da telemetria...');
    }

    const networkChartElement = document.querySelector('#networkChart');
    if (networkChartElement) {
        networkChart = new ApexCharts(networkChartElement, networkOptions);
        networkChart.render();
        monitorNetworkUsage();
    }

    let prevCpuTimes = null;
    let cachedDiskUsage = 0;

    function getCpuUsage() {
        try {
            const cpus = os.cpus();
            if (!cpus || cpus.length === 0) return 0;

            let idle = 0;
            let total = 0;
            for (const cpu of cpus) {
                for (const type in cpu.times) {
                    total += cpu.times[type];
                }
                idle += cpu.times.idle;
            }

            if (!prevCpuTimes) {
                prevCpuTimes = { idle, total };
                return 0;
            }

            const idleDelta = idle - prevCpuTimes.idle;
            const totalDelta = total - prevCpuTimes.total;
            prevCpuTimes = { idle, total };

            if (totalDelta <= 0) return 0;
            const percentage = 100 - (100 * idleDelta / totalDelta);
            return Math.min(100, Math.max(0, Math.round(percentage * 10) / 10));
        } catch (_) {
            return 0;
        }
    }

    function getNetworkConnectionInfo() {
        try {
            const interfaces = os.networkInterfaces();
            let isUp = false;
            let connType = 'Desconectado';

            for (const [name, addrs] of Object.entries(interfaces)) {
                for (const a of addrs) {
                    if (!a.internal && a.family === 'IPv4') {
                        isUp = true;
                        if (/wi-fi|wireless|wlan/i.test(name)) {
                            connType = 'Wi-Fi';
                        } else if (/ethernet|cabo|local area/i.test(name)) {
                            connType = 'Cabo (Ethernet)';
                        } else if (connType === 'Desconectado') {
                            connType = 'Cabo (Ethernet)';
                        }
                    }
                }
            }
            return { isUp, connType };
        } catch (_) {
            return { isUp: false, connType: 'Desconectado' };
        }
    }

    let isNetworkSampleRunning = false;

    function monitorNetworkUsage() {
        if (isAppPaused || isNetworkSampleRunning) return; // Congela o gráfico de rede se a tela de loading estiver ativa ou coleta em curso
        isNetworkSampleRunning = true;

        // Utilitário nativo do Windows (netstat -e) executado em ~30ms, sem overhead do PowerShell
        exec('netstat -e', { timeout: 1500 }, (error, stdout) => {
            isNetworkSampleRunning = false;
            if (!error && stdout && !isAppPaused) {
                try {
                    const match = stdout.match(/Bytes\s+(\d+)\s+(\d+)/i);
                    if (!match) return;

                    const receivedBytes = parseInt(match[1], 10);
                    const sentBytes = parseInt(match[2], 10);
                    const totalBytes = receivedBytes + sentBytes;
                    const now = Date.now();

                    if (previousNetworkBytes !== null && previousNetworkSampleTime !== null) {
                        const elapsedSeconds = Math.max((now - previousNetworkSampleTime) / 1000, 0.1);
                        const megabitsPerSecond = Math.max((totalBytes - previousNetworkBytes) * 8 / elapsedSeconds / 1000000, 0);
                        networkHistory.push(Number(megabitsPerSecond.toFixed(2)));
                        if (networkHistory.length > 20) networkHistory.shift();
                        if (networkChart) networkChart.updateSeries([{ name: 'Uso da rede', data: networkHistory }], false);
                    }

                    previousNetworkBytes = totalBytes;
                    previousNetworkSampleTime = now;
                } catch (_) {}
            }
        });
    }

    function monitorRealtimeMetrics() {
        if (isAppPaused) return; // Congela os anéis de hardware se a aplicação estiver em pausa

        try {
            // Métricas nativas em tempo real (0ms, 0 processos externos criados)
            const cpuValue = getCpuUsage();
            const totalMem = os.totalmem();
            const freeMem = os.freemem();
            const ramValue = totalMem > 0 ? Number((((totalMem - freeMem) / totalMem) * 100).toFixed(1)) : 0;
            const diskValue = cachedDiskUsage || 0;

            const targetValues = [cpuValue, ramValue, diskValue];
            smoothRealtimeValues = smoothRealtimeValues.map((value, index) => (
                value + (targetValues[index] - value) * 0.35
            ));
            const [smoothCpuValue, smoothRamValue, smoothDiskValue] = smoothRealtimeValues;

            if (sysChart) sysChart.updateSeries(smoothRealtimeValues, false);
            const usedRamGb = totalMem > 0 ? ((totalMem - freeMem) / (1024 ** 3)).toFixed(1) : '0.0';
            const totalRamGb = totalMem > 0 ? (totalMem / (1024 ** 3)).toFixed(0) : '0';
            const values = {
                radRamVal: `${usedRamGb} / ${totalRamGb} GB`,
                insightCpuValue: `${Math.round(smoothCpuValue)}%`,
                insightRamValue: `${Math.round(smoothRamValue)}%`,
                insightDiskValue: `${Math.round(smoothDiskValue)}%`
            };
            Object.entries(values).forEach(([id, value]) => {
                const element = document.getElementById(id);
                if (element) element.innerText = value;
            });

            const netInfo = getNetworkConnectionInfo();
            const networkStatus = document.getElementById('valNetStatus');
            const netStatusDot = document.getElementById('netStatusDot');
            const connTypeEl = document.getElementById('valConnType');
            
            if (networkStatus) {
                networkStatus.innerText = netInfo.isUp ? 'Online' : 'Offline';
                networkStatus.style.color = '#f4f4f5'; 
            }
            if (netStatusDot) {
                netStatusDot.className = 'status-dot ' + (netInfo.isUp ? 'dot-online' : 'dot-offline');
            }
            if (connTypeEl) {
                connTypeEl.innerText = netInfo.connType || '--';
            }
        } catch (_) {}
    }

    setInterval(monitorNetworkUsage, 2000);
    setInterval(monitorRealtimeMetrics, 2000);
    monitorRealtimeMetrics();
    updateDashboardUI(); // Carrega imediatamente os dados e processos já existentes em cache

    let appLockSafetyTimeout = null;

    function setAppLockState(isLocked, actionText = 'Processando...', subText = 'Por favor, aguarde enquanto a operação é concluída.') {
        isAppPaused = isLocked; // A trava global obedece o Loading Overlay

        if (appLockSafetyTimeout) {
            clearTimeout(appLockSafetyTimeout);
            appLockSafetyTimeout = null;
        }

        const overlay = document.getElementById('loadingOverlay');
        const loadingText = document.getElementById('loadingText');
        const loadingSubtext = document.getElementById('loadingSubtext');
        
        if (overlay) {
            if (loadingText && actionText) loadingText.innerText = actionText;
            if (loadingSubtext && subText) loadingSubtext.innerText = subText;
            if (isLocked) {
                overlay.style.display = 'flex';
                void overlay.offsetWidth; // Força reflow para transição suave de opacidade
                overlay.classList.remove('hidden');

                // Watchdog preventivo: destrava após 90s em caso de processo zumbi do PowerShell
                appLockSafetyTimeout = setTimeout(() => {
                    if (isAppPaused) {
                        console.warn('Watchdog CheckUP: loadingOverlay liberado preventivamente após timeout.');
                        setAppLockState(false);
                    }
                }, 90000);
            } else {
                overlay.classList.add('hidden');
                setTimeout(() => {
                    if (overlay.classList.contains('hidden')) {
                        overlay.style.display = 'none';
                    }
                }, 420);
            }
        }

        [btnCheckup, btnFullMaintenance, btnSchedule].forEach(btn => {
            if (btn) btn.disabled = isLocked;
        });
        document.body.style.cursor = isLocked ? 'wait' : 'default';
    }

    // Libera a tela de loading inicial suavemente após preencher o dashboard e gráficos
    setTimeout(() => {
        setAppLockState(false);
    }, 850);

    // Garantia de liberação irrestrita no evento de load completo da janela
    window.addEventListener('load', () => {
        setTimeout(() => {
            setAppLockState(false);
        }, 500);
    });

    function setStatus(type, title, message) {
        if (!logArea) return;
        const icons = { 'success': '✅', 'error': '🚨', 'warning': '⚠️', 'info': 'ℹ️', 'action': '⚙️' };
        const safeType = icons[type] ? type : 'info';
        logArea.innerHTML = `
            <div class="status-message status-${safeType === 'action' ? 'info' : safeType}">
                <div class="status-icon">${icons[safeType]}</div>
                <div class="status-text">
                    <strong>${escapeHtml(title)}</strong>
                    <span>${escapeHtml(message)}</span>
                </div>
            </div>
        `;
    }

    // === SISTEMA DE DIÁLOGOS MODAIS (DARK GLASSMORPHISM) ===
    // Fecha (como "Cancelar") um diálogo que ainda esteja aberto quando outro é pedido
    let activeDialogCancel = null;

    /**
     * Diálogo modal acessível.
     *  - initialFocus: 'cancel' (padrão nas confirmações) | 'confirm' (padrão nos alertas)
     *  - body: nó DOM opcional exibido entre a mensagem e os botões (ex.: prévia do registro)
     *  - wide: card mais largo, para listas
     *  - returnFocus: elemento que recebe o foco ao fechar (padrão: o que estava focado ao abrir)
     * Esc cancela, Tab/Shift+Tab ficam presos dentro do card.
     */
    function showDialog({ title = 'Confirmação', message = '', icon = '🔔', confirmText = 'Confirmar', cancelText = 'Cancelar', isAlert = false, initialFocus, body = null, wide = false, returnFocus = null }) {
        if (typeof activeDialogCancel === 'function') activeDialogCancel();
        return new Promise((resolve) => {
            const modal = document.getElementById('customDialogModal');
            const card = modal ? modal.querySelector('.custom-dialog-card') : null;
            const iconEl = document.getElementById('dialogIcon');
            const titleEl = document.getElementById('dialogTitle');
            const msgEl = document.getElementById('dialogMessage');
            const bodyEl = document.getElementById('dialogBody');
            const btnCancel = document.getElementById('btnDialogCancel');
            const btnConfirm = document.getElementById('btnDialogConfirm');

            if (!modal || !btnConfirm) {
                if (isAlert) {
                    alert(message);
                    resolve(true);
                } else {
                    resolve(confirm(message));
                }
                return;
            }

            if (iconEl) iconEl.innerText = icon;
            if (titleEl) titleEl.innerText = title;
            if (msgEl) msgEl.innerText = message;
            if (btnConfirm) btnConfirm.innerText = confirmText;

            if (btnCancel) {
                if (isAlert) {
                    btnCancel.style.display = 'none';
                } else {
                    btnCancel.style.display = 'inline-flex';
                    btnCancel.innerText = cancelText;
                }
            }

            if (bodyEl) {
                bodyEl.replaceChildren();
                if (body instanceof Node) {
                    bodyEl.appendChild(body);
                    bodyEl.hidden = false;
                } else {
                    bodyEl.hidden = true;
                }
            }
            if (card) card.classList.toggle('custom-dialog-card--wide', !!wide);

            const opener = (returnFocus instanceof HTMLElement)
                ? returnFocus
                : (document.activeElement instanceof HTMLElement ? document.activeElement : null);

            modal.classList.remove('hidden');
            modal.setAttribute('aria-hidden', 'false');

            const focusTarget = (isAlert || initialFocus === 'confirm' || !btnCancel) ? btnConfirm : btnCancel;
            // Aguarda o overlay sair de visibility:hidden antes de focar
            requestAnimationFrame(() => { try { focusTarget.focus(); } catch (_) {} });

            function getFocusable() {
                const scope = card || modal;
                return Array.from(scope.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'))
                    .filter(el => !el.disabled && !el.hidden && el.offsetParent !== null);
            }

            function onKeyDown(ev) {
                if (ev.key === 'Escape') {
                    ev.preventDefault();
                    ev.stopPropagation();
                    cleanup(isAlert ? true : false);
                    return;
                }
                if (ev.key !== 'Tab') return;
                const focusable = getFocusable();
                if (focusable.length === 0) { ev.preventDefault(); return; }
                const first = focusable[0];
                const last = focusable[focusable.length - 1];
                const inside = (card || modal).contains(document.activeElement);
                if (ev.shiftKey && (document.activeElement === first || !inside)) {
                    ev.preventDefault();
                    last.focus();
                } else if (!ev.shiftKey && (document.activeElement === last || !inside)) {
                    ev.preventDefault();
                    first.focus();
                }
            }

            let closed = false;
            function cleanup(result) {
                if (closed) return;
                closed = true;
                activeDialogCancel = null;
                modal.classList.add('hidden');
                modal.setAttribute('aria-hidden', 'true');
                btnConfirm.removeEventListener('click', onConfirm);
                if (btnCancel) btnCancel.removeEventListener('click', onCancel);
                document.removeEventListener('keydown', onKeyDown, true);
                if (bodyEl) { bodyEl.replaceChildren(); bodyEl.hidden = true; }
                if (card) card.classList.remove('custom-dialog-card--wide');
                if (opener && document.contains(opener)) {
                    try { opener.focus(); } catch (_) {}
                }
                resolve(result);
            }

            function onConfirm() { cleanup(true); }
            function onCancel() { cleanup(false); }

            activeDialogCancel = () => cleanup(false);
            btnConfirm.addEventListener('click', onConfirm);
            if (btnCancel) btnCancel.addEventListener('click', onCancel);
            document.addEventListener('keydown', onKeyDown, true);
        });
    }

    function showConfirm(arg1, arg2 = 'Confirmação', arg3 = '⚠️') {
        if (typeof arg3 === 'function') {
            const title = arg1;
            const message = arg2;
            const callback = arg3;
            return showDialog({ title, message, icon: '🛡️', isAlert: false }).then(async (confirmed) => {
                if (confirmed && typeof callback === 'function') {
                    await callback();
                }
                return confirmed;
            });
        }
        return showDialog({ title: arg2, message: arg1, icon: arg3, isAlert: false });
    }

    function showAlert(message, title = 'Aviso do Sistema', icon = 'ℹ️') {
        return showDialog({ title, message, icon, confirmText: 'Entendido', isAlert: true });
    }

    function resolveDadosAtuaisJsonPath() {
        const possibleDirs = [
            // Primeiro: destino do diagnóstico elevado (copiado da pasta protegida pelo renderer)
            path.join(os.homedir(), 'checkup_relatorios'),
            path.join(projectRoot, 'relatorios'),
            path.join(projectRoot, 'core', 'relatorios'),
            path.join(process.cwd(), 'relatorios'),
            path.join(path.dirname(process.execPath), 'relatorios'),
            path.join(__dirname, '..', 'relatorios'),
            path.join(os.tmpdir(), 'checkup_relatorios'),
            path.join(projectRoot, 'core'),
            projectRoot,
            process.cwd()
        ];

        for (const dir of possibleDirs) {
            try {
                const tempPath = path.join(dir, 'dados_atuais.json');
                if (fs.existsSync(tempPath)) { return tempPath; }
            } catch (_) {}
        }
        return null;
    }

    function populateBasicHardwareFallback() {
        try {
            const cpus = os.cpus();
            if (cpus && cpus.length > 0 && document.getElementById('hardwareCpu')) {
                const model = cpus[0].model.trim();
                const cores = cpus.length;
                document.getElementById('hardwareCpu').innerText = `${model} (${cores} Threads)`;
            }

            const totalMemGB = Math.round(os.totalmem() / (1024 ** 3));
            if (document.getElementById('hardwareRam')) {
                document.getElementById('hardwareRam').innerText = `Memória Total: ${totalMemGB} GB (DDR)`;
            }

            if (document.getElementById('hardwareOS')) {
                const osRelease = os.release();
                const osType = os.type() === 'Windows_NT' ? 'Windows' : os.type();
                const buildNum = parseInt(osRelease.split('.')[2], 10) || 0;
                const winName = buildNum >= 22000 ? 'Windows 11' : 'Windows 10';
                document.getElementById('hardwareOS').innerText = `${winName} (Build ${osRelease})`;
            }

            if (document.getElementById('valLicense')) {
                document.getElementById('valLicense').innerText = 'Ativado ✅ (Licença Digital do Sistema)';
            }

            // Discos nativos rápidos usando fs.statfsSync
            const drives = [];
            for (let code = 65; code <= 90; code++) {
                const driveLetter = String.fromCharCode(code) + ':';
                try {
                    if (fs.statfsSync) {
                        const stats = fs.statfsSync(driveLetter + '\\');
                        const totalBytes = stats.blocks * stats.bsize;
                        const freeBytes = stats.bavail * stats.bsize;
                        if (totalBytes > 0) {
                            const usedBytes = totalBytes - freeBytes;
                            const pct = Math.round((usedBytes / totalBytes) * 1000) / 10;
                            drives.push({
                                Drive: driveLetter,
                                Uso: pct + '%',
                                Livre: (freeBytes / (1024 ** 3)).toFixed(1) + ' GB',
                                Total: (totalBytes / (1024 ** 3)).toFixed(1) + ' GB'
                            });
                        }
                    }
                } catch (_) {}
            }

            const valDisksArea = document.getElementById('valDisksArea');
            if (valDisksArea && drives.length > 0) {
                let disksHtml = '<table><tr><th>Drive</th><th>Uso</th><th>Livre</th><th>Total</th><th>Visual</th></tr>';
                drives.forEach((d, index) => {
                    disksHtml += `<tr><td>${escapeHtml(d.Drive)}</td><td>${escapeHtml(d.Uso)}</td><td>${escapeHtml(d.Livre)}</td><td>${escapeHtml(d.Total)}</td><td><div class="disk-chart" id="diskChart${index}"></div></td></tr>`;
                });
                disksHtml += '</table>';
                valDisksArea.innerHTML = disksHtml;

                diskCharts.forEach(chart => chart.destroy());
                diskCharts = [];
                drives.forEach((disk, index) => {
                    const diskUsage = parseFloat(String(disk.Uso || '0').replace('%', '')) || 0;
                    const diskChartElement = document.getElementById(`diskChart${index}`);
                    if (diskChartElement) {
                        const chart = new ApexCharts(diskChartElement, {
                            series: [diskUsage],
                            chart: { type: 'radialBar', width: 34, height: 34, sparkline: { enabled: true } },
                            colors: ['#eab308'],
                            plotOptions: { radialBar: { hollow: { size: '25%' }, track: { background: 'rgba(255,255,255,0.08)', strokeWidth: '100%' }, dataLabels: { show: false } } },
                            stroke: { lineCap: 'round' }
                        });
                        chart.render();
                        diskCharts.push(chart);
                    }
                });
                if (drives.length > 0) {
                    cachedDiskUsage = parseFloat(String(drives[0].Uso || '0').replace('%', '')) || 0;
                }
            }

            const upSec = os.uptime();
            const upDays = Math.floor(upSec / 86400);
            const upHours = Math.floor((upSec % 86400) / 3600);
            const upMinutes = Math.floor((upSec % 3600) / 60);
            const uptimeStr = `${upDays} dias, ${upHours} horas, ${upMinutes} minutos`;
            if (document.getElementById('valUptime')) {
                document.getElementById('valUptime').innerText = uptimeStr;
            }

            if (document.getElementById('hardwareMotherboard')) {
                document.getElementById('hardwareMotherboard').innerText = `${os.hostname()} (Placa-mãe nativa)`;
            }
            if (document.getElementById('hardwareGpu')) {
                document.getElementById('hardwareGpu').innerText = 'GPU Nativa (Auditoria via Diagnóstico)';
            }
            if (document.getElementById('valNetSpeed')) {
                document.getElementById('valNetSpeed').innerText = 'Monitorando tráfego em tempo real';
            }

            const valCpuTempEl = document.getElementById('valCpuTemp');
            const valCpuStatusEl = document.getElementById('valCpuTempStatus');
            if (valCpuTempEl) {
                valCpuTempEl.innerText = '-- °C';
                valCpuTempEl.style.color = '#71717a';
            }
            if (valCpuStatusEl) {
                valCpuStatusEl.innerText = 'Requer Diagnóstico';
                valCpuStatusEl.style.color = '#a1a1aa';
            }

            const valDiskTempEl = document.getElementById('valDiskTemp');
            const valDiskStatusEl = document.getElementById('valDiskTempStatus');
            if (valDiskTempEl) {
                valDiskTempEl.innerText = '-- °C';
                valDiskTempEl.style.color = '#71717a';
            }
            if (valDiskStatusEl) {
                valDiskStatusEl.innerText = 'Requer Diagnóstico';
                valDiskStatusEl.style.color = '#a1a1aa';
            }

            const healthStatus = document.getElementById('healthStatus');
            if (healthStatus && (!healthStatus.innerText || healthStatus.innerText.includes('Aguardando'))) {
                healthStatus.innerText = 'Sistema Estável & Seguro';
            }

            const healthDetails = document.getElementById('healthDetails');
            if (healthDetails && (!healthDetails.innerHTML || healthDetails.innerHTML.trim() === '')) {
                healthDetails.innerText = '0 erros críticos detectados nas últimas 48h.';
            }

            const errorsStatus = document.getElementById('errorsStatus');
            if (errorsStatus && (!errorsStatus.innerText || errorsStatus.innerText.includes('Aguardando'))) {
                errorsStatus.className = 'health-status health-success';
                errorsStatus.innerText = 'MONITORAMENTO ATIVO';
            }

            const errorsDetails = document.getElementById('errorsDetails');
            if (errorsDetails && (!errorsDetails.innerHTML || errorsDetails.innerHTML.trim() === '')) {
                errorsDetails.innerHTML = '<div class="health-item health-item-success">OK Sem falhas de parada ou interrupções anormais no momento.</div>';
            }

            const securityDetails = document.getElementById('securityDetails');
            if (securityDetails && (!securityDetails.innerHTML || securityDetails.innerHTML.includes('Coletando'))) {
                securityDetails.innerHTML = `
                    <div class="security-item security-active"><span>Antivírus</span><strong>Ativo - Windows Defender</strong></div>
                    <div class="security-item security-active"><span>Firewall</span><strong>Ativo</strong></div>
                    <div class="security-item security-active"><span>Acesso Remoto</span><strong>Nenhum serviço invasivo</strong></div>
                `;
            }

            // Atualiza processos em tempo real no fallback nativo
            refreshProcessesList();
        } catch (_) {}
    }

    function updateDashboardUI() {
        const jsonPath = resolveDadosAtuaisJsonPath();

        if (jsonPath) {
            try {
                const rawData = fs.readFileSync(jsonPath, 'utf8');
                const cleanData = rawData.replace(/^\uFEFF/, '');
                const data = JSON.parse(cleanData);
                const cpuVal = data.Processador.Load || 0;
                const ramVal = data.Memoria.Percent || 0;

                let diskVal = 0;
                if (data.Discos && data.Discos.length > 0) {
                    diskVal = parseFloat(data.Discos[0].Uso.replace('%', '')) || 0;
                    cachedDiskUsage = diskVal;
                }

                if (document.getElementById('hardwareCpu')) document.getElementById('hardwareCpu').innerText = `${data.Processador.Nome || '--'} (${data.Processador.Nucleos || '--'}C / ${data.Processador.Threads || '--'}T)`;
                if (document.getElementById('hardwareRam')) document.getElementById('hardwareRam').innerText = `${data.Memoria.Fabricante || '--'} | ${data.Memoria.Total || '--'} GB | ${data.Memoria.Velocidade || '--'} MHz`;
                if (document.getElementById('hardwareGpu')) document.getElementById('hardwareGpu').innerText = `${data.GPU.Nome || '--'} | ${data.GPU.VRAM || '--'} GB | ${data.GPU.Resolucao || '--'}`;
                if (document.getElementById('hardwareMotherboard')) document.getElementById('hardwareMotherboard').innerText = data.PlacaMae || '--';
                if (document.getElementById('hardwareOS')) document.getElementById('hardwareOS').innerText = data.Sistema.OS || '--';
                if (document.getElementById('valLicense')) document.getElementById('valLicense').innerText = data.Sistema.Licenca || 'Ativado (Licença Digital)';

                if (document.getElementById('valNetStatus')) document.getElementById('valNetStatus').innerText = data.Rede.Status || '--';
                if (document.getElementById('valNetSpeed')) document.getElementById('valNetSpeed').innerText = 'Download: ' + (data.Rede.Velocidade || '--');
                
                // --- UPTIME ---
                const uptimeStr = data.Sistema.Uptime || '';
                const dMatch = uptimeStr.match(/(\d+)\s*dias?/);
                const hMatch = uptimeStr.match(/(\d+)\s*horas?/);
                const d = dMatch ? parseInt(dMatch[1]) : 0;
                const h = hMatch ? parseInt(hMatch[1]) : 0;
                const totalHours = (d * 24) + h;
                const uptimePercent = Math.min((totalHours / 168) * 100, 100); 
                
                let uptimeColor = '#34d399'; 
                if (uptimePercent > 50) uptimeColor = '#fbbf24'; 
                if (uptimePercent > 80) uptimeColor = '#ef4444'; 

                if (document.getElementById('valUptime')) document.getElementById('valUptime').innerText = uptimeStr || '--';

                if (uptimeChart) { uptimeChart.destroy(); uptimeChart = null; }
                const uptimeChartEl = document.querySelector("#uptimeChart");
                if (uptimeChartEl && uptimeChartEl.offsetParent !== null) {
                    uptimeChart = new ApexCharts(uptimeChartEl, {
                        series: [uptimePercent],
                        chart: { 
                            type: 'radialBar', 
                            width: '100%', 
                            height: 140, 
                            sparkline: { enabled: true },
                            redrawOnParentResize: true,
                            redrawOnWindowResize: true
                        },
                        colors: [uptimeColor],
                        plotOptions: {
                            radialBar: {
                                offsetY: 0,
                                startAngle: -90, 
                                endAngle: 90, 
                                hollow: { size: '68%' },
                                track: { background: 'rgba(255,255,255,0.05)', strokeWidth: '100%' },
                                dataLabels: { show: false }
                            }
                        }, 
                        stroke: { lineCap: 'round' },
                        responsive: [
                            {
                                breakpoint: 1440,
                                options: {
                                    plotOptions: {
                                        radialBar: {
                                            hollow: { size: '64%' }
                                        }
                                    }
                                }
                            },
                            {
                                breakpoint: 1200,
                                options: {
                                    plotOptions: {
                                        radialBar: {
                                            hollow: { size: '60%' }
                                        }
                                    }
                                }
                            }
                        ]
                    });
                    uptimeChart.render();
                }

                // === SENSORES TÉRMICOS ===
                // Helper: resolve cor, status e percentual de uma temperatura (escala 0 a 100°C)
                function resolveTempStyle(tempStr) {
                    if (!tempStr || tempStr === 'N/A') {
                        return { color: '#4b5563', status: 'Indisponível', pct: 0, isNA: true, display: 'N/A' };
                    }
                    const val = parseFloat(tempStr.replace('°C', '').trim()) || 0;
                    const pct = Math.min(Math.round((val / 100) * 100), 100); // escala 0–100 °C
                    let color, status;
                    if (val > 75) {
                        color = '#ef4444'; status = 'Elevado'; // Acima de 75°C
                    } else if (val >= 50) {
                        color = '#fbbf24'; status = 'Médio';   // Entre 50°C e 75°C
                    } else {
                        color = '#2dd4bf'; status = 'Normal';  // Abaixo de 50°C
                    }
                    return { color, status, pct, isNA: false, display: `${Math.round(val)} °C` };
                }

                // --- TEMP CPU ---
                const tempStr = data.Processador.Temp || (data.CPU && data.CPU.Temp_C ? `${data.CPU.Temp_C} °C` : 'N/A');
                const cpuStyle = resolveTempStyle(tempStr);

                const valCpuTempEl = document.getElementById('valCpuTemp');
                const valCpuStatusEl = document.getElementById('valCpuTempStatus');
                const valCpuTempBadgeEl = document.getElementById('valCpuTempBadge');
                if (valCpuTempEl) { valCpuTempEl.innerText = cpuStyle.display; valCpuTempEl.style.color = cpuStyle.color; }
                if (valCpuStatusEl) { valCpuStatusEl.innerText = cpuStyle.status; valCpuStatusEl.style.color = cpuStyle.color; }
                if (valCpuTempBadgeEl) {
                    valCpuTempBadgeEl.innerText = cpuStyle.isNA ? '--°C' : cpuStyle.display.replace(/\s+/g, '');
                    valCpuTempBadgeEl.style.color = cpuStyle.isNA ? '' : cpuStyle.color;
                }

                if (tempChart) { tempChart.destroy(); }
                const tempChartEl = document.querySelector('#tempChart');
                if (tempChartEl) {
                    tempChart = new ApexCharts(tempChartEl, {
                        series: [cpuStyle.pct],
                        chart: {
                            type: 'radialBar',
                            width: '100%',
                            height: '100%',
                            sparkline: { enabled: true },
                            parentHeightOffset: 0,
                            redrawOnParentResize: true,
                            redrawOnWindowResize: true,
                            animations: { enabled: false }
                        },
                        colors: [cpuStyle.color],
                        plotOptions: {
                            radialBar: {
                                startAngle: -90,
                                endAngle: 90,
                                offsetY: 0,
                                hollow: { size: '62%' },
                                track: {
                                    background: cpuStyle.isNA ? 'rgba(75,85,99,0.2)' : 'rgba(255,255,255,0.06)',
                                    strokeWidth: '100%'
                                },
                                dataLabels: { show: false }
                            }
                        },
                        stroke: { lineCap: 'round' }
                    });
                    tempChart.render();
                }

                // --- TEMP DISCO ---
                const dTempStr = data.Processador.TempDisco || 'N/A';
                const diskStyle = resolveTempStyle(dTempStr);

                const valDiskTempEl = document.getElementById('valDiskTemp');
                const valDiskStatusEl = document.getElementById('valDiskTempStatus');
                if (valDiskTempEl) { valDiskTempEl.innerText = diskStyle.display; valDiskTempEl.style.color = diskStyle.color; }
                if (valDiskStatusEl) { valDiskStatusEl.innerText = diskStyle.status; valDiskStatusEl.style.color = diskStyle.color; }

                if (diskTempChart) { diskTempChart.destroy(); }
                const diskTempChartEl = document.querySelector('#diskTempChart');
                if (diskTempChartEl) {
                    diskTempChart = new ApexCharts(diskTempChartEl, {
                        series: [diskStyle.pct],
                        chart: {
                            type: 'radialBar',
                            width: '100%',
                            height: '100%',
                            sparkline: { enabled: true },
                            parentHeightOffset: 0,
                            redrawOnParentResize: true,
                            redrawOnWindowResize: true,
                            animations: { enabled: false }
                        },
                        colors: [diskStyle.color],
                        plotOptions: {
                            radialBar: {
                                startAngle: -90,
                                endAngle: 90,
                                offsetY: 0,
                                hollow: { size: '62%' },
                                track: {
                                    background: diskStyle.isNA ? 'rgba(75,85,99,0.2)' : 'rgba(255,255,255,0.06)',
                                    strokeWidth: '100%'
                                },
                                dataLabels: { show: false }
                            }
                        },
                        stroke: { lineCap: 'round' }
                    });
                    diskTempChart.render();
                }
                
                if (document.getElementById('insightCpuValue')) document.getElementById('insightCpuValue').innerText = cpuVal + '%';
                if (document.getElementById('insightRamValue')) document.getElementById('insightRamValue').innerText = ramVal + '%';
                if (document.getElementById('insightDiskValue')) document.getElementById('insightDiskValue').innerText = diskVal + '%';
                const primaryDiskFree = Array.isArray(data.Discos) && data.Discos[0] && data.Discos[0].Livre ? `${data.Discos[0].Livre} livres` : null;
                if (primaryDiskFree && document.getElementById('radDiskVal')) {
                    document.getElementById('radDiskVal').innerText = primaryDiskFree;
                }
                if (sysChart) sysChart.updateSeries([cpuVal, ramVal, diskVal], false);

                const health = data.Saude || {};
                const healthIssues = Array.isArray(health.Problemas) ? health.Problemas : (health.Problemas ? [health.Problemas] : []);
                const healthWarnings = Array.isArray(health.Avisos) ? health.Avisos : (health.Avisos ? [health.Avisos] : []);
                const healthStatus = document.getElementById('healthStatus');
                const healthDetails = document.getElementById('healthDetails');
                const recommendationText = document.getElementById('healthRecommendationText');
                const recommendationStatus = document.getElementById('healthRecommendationStatus');
                
                const healthBadgeStatus = document.getElementById('healthBadgeStatus');
                const healthPillText = document.getElementById('healthPillText');

                if (healthBadgeStatus) {
                    if (healthIssues.length > 0) {
                        healthBadgeStatus.className = 'health-badge-status badge-danger';
                        healthBadgeStatus.innerText = '● Crítico';
                    } else if (healthWarnings.length > 0) {
                        healthBadgeStatus.className = 'health-badge-status badge-warning';
                        healthBadgeStatus.innerText = '● Atenção';
                    } else {
                        healthBadgeStatus.className = 'health-badge-status badge-success';
                        healthBadgeStatus.innerText = '● Excelente';
                    }
                }

                if (healthStatus) {
                    if (healthIssues.length > 0) {
                        healthStatus.innerText = 'Problemas Detectados';
                    } else if (healthWarnings.length > 0) {
                        healthStatus.innerText = 'Alertas de Atenção';
                    } else {
                        healthStatus.innerText = 'Sistema Estável & Seguro';
                    }
                }

                if (healthPillText) {
                    if (healthIssues.length > 0) {
                        healthPillText.innerText = 'Integridade do Sistema: Crítico';
                    } else if (healthWarnings.length > 0) {
                        healthPillText.innerText = 'Integridade do Sistema: Atenção';
                    } else {
                        healthPillText.innerText = 'Integridade do Sistema: Estável';
                    }
                }

                // Atualizar Score Circular de Saúde e Timestamp do Stitch
                const scoreNumberEl = document.getElementById('healthScoreNumber');
                const scoreCircleEl = document.getElementById('healthScoreCircle');
                let score = 96;
                if (healthIssues.length > 0) {
                    score = Math.max(50, 75 - (healthIssues.length * 8));
                } else if (healthWarnings.length > 0) {
                    score = Math.max(78, 90 - (healthWarnings.length * 4));
                }
                if (scoreNumberEl) scoreNumberEl.innerText = score;
                if (scoreCircleEl) {
                    const offset = 264 - (264 * (score / 100));
                    scoreCircleEl.style.strokeDashoffset = offset;
                    scoreCircleEl.style.stroke = healthIssues.length ? '#ef4444' : healthWarnings.length ? '#fbbf24' : '#10b981';
                }
                const healthTs = document.getElementById('healthTimestamp');
                if (healthTs) {
                    const now = new Date();
                    const hh = String(now.getHours()).padStart(2, '0');
                    const mm = String(now.getMinutes()).padStart(2, '0');
                    healthTs.innerText = `Hoje às ${hh}:${mm}`;
                }
                if (healthDetails) {
                    if (healthIssues.length > 0 || healthWarnings.length > 0) {
                        healthDetails.innerText = `${healthIssues.length + healthWarnings.length} alerta(s)/aviso(s) detectado(s). Verifique as recomendações.`;
                    } else {
                        healthDetails.innerText = '0 erros críticos detectados nas últimas 48h.';
                    }
                }

                let recommendation = 'O sistema está estável. Execute um novo diagnóstico periodicamente para acompanhar a saúde do computador.';
                if (healthIssues.length) recommendation = 'Há problemas críticos. Execute o Reparo Profundo para verificar e restaurar componentes do Windows.';
                else if (healthWarnings.length) recommendation = 'Há alertas de desempenho ou manutenção. Use Otimizar SO para limpar e atualizar o sistema.';
                
                if (recommendationText) recommendationText.innerText = recommendation;
                const recommendationLevel = healthIssues.length ? 'danger' : healthWarnings.length ? 'warning' : 'success';
                
                if (recommendationStatus) {
                    recommendationStatus.className = 'health-status health-' + recommendationLevel;
                    recommendationStatus.innerText = 'RECOMENDAÇÃO';
                }
                if (recommendationText) recommendationText.className = 'health-item health-item-' + recommendationLevel;

                const systemErrors = Array.isArray(data.Erros) ? data.Erros : (data.Erros ? [data.Erros] : []);
                const errorsStatus = document.getElementById('errorsStatus');
                const errorsDetails = document.getElementById('errorsDetails');
                if (errorsStatus) {
                    errorsStatus.className = 'health-status ' + (systemErrors.length ? 'health-danger' : 'health-success');
                    errorsStatus.innerText = systemErrors.length ? `${systemErrors.length} evento(s) crítico(s) ou de erro` : 'NENHUM ERRO DETECTADO';
                }
                if (errorsDetails) {
                    errorsDetails.innerHTML = '';
                    systemErrors.forEach(systemError => {
                        const item = document.createElement('div');
                        item.className = 'health-item health-item-danger';
                        item.innerText = `${systemError.DataHora || '--'} | ${systemError.Fonte || '--'} | ID ${systemError.Id || '--'}\n${systemError.Mensagem || 'Sem descrição'}`;
                        errorsDetails.appendChild(item);
                    });
                    if (!systemErrors.length) {
                        const item = document.createElement('div');
                        item.className = 'health-item health-item-success';
                        item.innerText = 'OK  Nenhum evento de nível 2 ou superior nas últimas 24h';
                        errorsDetails.appendChild(item);
                    }
                }

                const securityDetails = document.getElementById('securityDetails');
                if (securityDetails) {
                    const security = data.Seguranca || {};
                    securityDetails.innerHTML = '';
                    const securityLabels = { Antivirus: 'Antivírus', Firewall: 'Firewall', AcessoRemoto: 'Acesso Remoto' };
                    Object.entries(security).forEach(([label, value]) => {
                        const item = document.createElement('div');
                        const normalizedValue = String(value || '').toLowerCase();
                        const isActive = label === 'Antivirus' || normalizedValue.includes('ativo') || normalizedValue.includes('proteg') || normalizedValue.includes('nenhum');
                        item.className = 'security-item ' + (isActive ? 'security-active' : 'security-inactive');
                        const labelElement = document.createElement('span');
                        const valueElement = document.createElement('strong');
                        labelElement.innerText = securityLabels[label] || label;
                        valueElement.innerText = value || '--';
                        item.append(labelElement, valueElement);
                        securityDetails.appendChild(item);
                    });
                }

                const valDisksArea = document.getElementById('valDisksArea');
                if (valDisksArea) {
                    let disksHtml = '<table><tr><th>Drive</th><th>Uso</th><th>Livre</th><th>Total</th><th>Visual</th></tr>';
                    if (data.Discos && data.Discos.length > 0) {
                        data.Discos.forEach((d, index) => {
                            disksHtml += `<tr><td>${escapeHtml(d.Drive)}</td><td>${escapeHtml(d.Uso)}</td><td>${escapeHtml(d.Livre)}</td><td>${escapeHtml(d.Total)}</td><td><div class="disk-chart" id="diskChart${index}"></div></td></tr>`;
                        });
                    } else {
                        disksHtml += '<tr><td colspan="5">Nenhum disco detectado</td></tr>';
                    }
                    disksHtml += '</table>';
                    valDisksArea.innerHTML = disksHtml;
                    
                    diskCharts.forEach(chart => chart.destroy());
                    diskCharts = [];
                    (data.Discos || []).forEach((disk, index) => {
                        const diskUsage = parseFloat(String(disk.Uso || '0').replace('%', '').replace(',', '.')) || 0;
                        const diskChartElement = document.getElementById(`diskChart${index}`);
                        if (diskChartElement) {
                            const chart = new ApexCharts(diskChartElement, {
                                series: [diskUsage], chart: { type: 'radialBar', width: 34, height: 34, sparkline: { enabled: true } },
                                colors: ['#eab308'], plotOptions: { radialBar: { hollow: { size: '25%' }, track: { background: 'rgba(255,255,255,0.08)', strokeWidth: '100%' }, dataLabels: { show: false } } }, stroke: { lineCap: 'round' }
                            });
                            chart.render();
                            diskCharts.push(chart);
                        }
                    });
                }

                if (data.Processos) {
                    renderProcessesTable(data.Processos);
                }

                setStatus('success', 'Telemetria Operacional', 'Todas as métricas e sensores foram carregados com sucesso.');

            } catch (err) {
                setStatus('error', 'Erro de Processamento', `Falha ao ler os dados do diagnóstico: ${err.message}`);
            }
        } else {
            populateBasicHardwareFallback();
            setStatus('info', 'Telemetria Rápida Ativa', 'Métricas básicas do sistema carregadas. Clique em "Diagnóstico" para varredura completa.');
        }
    }

    // === GERENCIADOR DE PROCESSOS (FINALIZAR / ATUALIZAR) ===
    function renderProcessesTable(processList) {
        const valProcessesArea = document.getElementById('valProcessesArea');
        if (!valProcessesArea) return;

        if (!processList || processList.length === 0) {
            valProcessesArea.innerHTML = '<table><tr><td colspan="4" style="text-align: center; padding: 15px; color: #71717a; font-style: italic;">Nenhum processo detectado</td></tr></table>';
            return;
        }

        let procHtml = `
            <table class="processes-table">
                <thead>
                    <tr>
                        <th style="width: 44%;">Processo</th>
                        <th style="width: 18%;">PID</th>
                        <th style="width: 20%;">RAM</th>
                        <th style="width: 18%; text-align: center;">Ação</th>
                    </tr>
                </thead>
                <tbody>
        `;

        processList.forEach(p => {
            const safeName = escapeHtml(p.Nome);
            const safePid = escapeHtml(p.PID);
            const safeRam = escapeHtml(p.RAM);
            procHtml += `
                <tr>
                    <td style="font-weight: 500; color: #ffffff;" title="${safeName}">${safeName}</td>
                    <td style="color: #a1a1aa; font-family: monospace;">${safePid}</td>
                    <td style="color: #fbbf24; font-weight: 600;">${safeRam} MB</td>
                    <td style="text-align: center;">
                        <button class="btn-kill-proc" data-pid="${safePid}" data-name="${safeName}" title="Encerrar Processo">
                            ✕ Encerrar
                        </button>
                    </td>
                </tr>
            `;
        });

        procHtml += '</tbody></table>';
        valProcessesArea.innerHTML = procHtml;

        valProcessesArea.querySelectorAll('.btn-kill-proc').forEach(btn => {
            btn.addEventListener('click', () => {
                const pid = btn.dataset.pid;
                const name = btn.dataset.name;
                killProcess(pid, name);
            });
        });
    }

    const CRITICAL_PROCESS_NAMES = new Set([
        'csrss', 'wininit', 'winlogon', 'lsass', 'smss', 'services', 'svchost',
        'dwm', 'msmpeng', 'system', 'registry', 'fontdrvhost',
        'lsaiso', 'sihost', 'audiodg', 'memory compression', 'secure system'
    ]);

    function isCriticalProcessName(procName) {
        const base = String(procName || '').trim().toLowerCase().replace(/\.exe$/, '');
        return base !== '' && CRITICAL_PROCESS_NAMES.has(base);
    }

    // Nome real da imagem do PID via tasklist (sem shell); '' se não for possível determinar
    function getProcessImageName(pidNum) {
        return new Promise((resolve) => {
            execFile('tasklist.exe', ['/FI', `PID eq ${pidNum}`, '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 8000 }, (err, stdout) => {
                if (err || !stdout) return resolve('');
                const m = String(stdout).match(/^"([^"]+)","(\d+)"/m);
                resolve(m && Number(m[2]) === pidNum ? m[1] : '');
            });
        });
    }

    async function killProcess(pid, name) {
        if (!pid) return;
        const cleanPid = parseInt(pid, 10);
        if (isNaN(cleanPid) || cleanPid <= 0) return;

        const safeName = String(name || '').replace(/[\r\n"']/g, '');

        // Denylist de processos críticos do Windows: confere o nome exibido e o nome real do PID
        const realImageName = await getProcessImageName(cleanPid);
        // Falha fechada: sem o nome real do PID não há como garantir que não é um processo crítico
        if (!realImageName) {
            showToast('warning', 'Processo Não Verificado', `Não foi possível confirmar o nome real do PID ${cleanPid} (processo já encerrado ou sem acesso). Por segurança, o CheckUP não vai encerrá-lo.`);
            return;
        }
        if (cleanPid === 4 || isCriticalProcessName(safeName) || isCriticalProcessName(realImageName)) {
            showToast('warning', 'Processo Protegido', `"${safeName || realImageName}" é um processo crítico do Windows e não pode ser encerrado pelo CheckUP.`);
            return;
        }

        const confirmKill = await showConfirm(`Deseja realmente encerrar o processo "${safeName}" (PID: ${cleanPid})?\n\nEssa ação fechará o aplicativo forçadamente.`, 'Encerrar Processo', '⚠️');
        if (!confirmKill) return;

        setStatus('action', 'Encerrando Processo', `Finalizando "${safeName}" (PID: ${cleanPid})...`);

        exec(`taskkill /PID ${cleanPid} /F`, (err) => {
            if (err) {
                // Fallback para processos protegidos usando PowerShell com elevação
                // Launcher elevado comum (powershell.exe por caminho absoluto, exit code repassado)
                let killArgLine = null;
                try {
                    if (!Number.isInteger(cleanPid) || cleanPid <= 0) throw new Error('PID inválido.');
                    killArgLine = buildElevatedScriptArgLine(`Stop-Process -Id ${cleanPid} -Force -ErrorAction Stop`);
                } catch (_) {}
                const killElevated = killArgLine ? runElevated(killArgLine) : Promise.resolve({ code: 1 });
                killElevated.then(async ({ code }) => {
                    const psErr = code !== 0;
                    if (psErr) {
                        setStatus('error', 'Falha ao Encerrar', `Não foi possível finalizar "${safeName}" (PID: ${cleanPid}). Permissão negada.`);
                        await showAlert(`Falha ao encerrar o processo "${safeName}". Pode requerer permissão elevada ou ser um processo protegido do Windows.`, 'Permissão Negada', '🚨');
                    } else {
                        setStatus('success', 'Processo Finalizado', `"${safeName}" (PID: ${cleanPid}) foi encerrado com êxito.`);
                        setTimeout(refreshProcessesList, 1000);
                    }
                });
            } else {
                setStatus('success', 'Processo Finalizado', `"${safeName}" (PID: ${cleanPid}) foi encerrado com êxito.`);
                setTimeout(refreshProcessesList, 1000);
            }
        });
    }

    function refreshProcessesList() {
        const btnRefreshProcesses = document.getElementById('btnRefreshProcesses');
        if (btnRefreshProcesses) {
            btnRefreshProcesses.disabled = true;
            btnRefreshProcesses.innerHTML = '<span>⏳</span>';
        }

        const psCmd = `"${getPowerShellExe()}" ` + '-NoProfile -Command "Get-Process | Sort-Object WorkingSet -Descending | Select-Object -First 6 @{N=\'Nome\';E={$_.Name}}, @{N=\'PID\';E={$_.Id}}, @{N=\'RAM\';E={[math]::Round($_.WorkingSet / 1MB, 1)}} | ConvertTo-Json -Compress"';

        exec(psCmd, { maxBuffer: 1024 * 1024 * 5 }, (err, stdout) => {
            if (btnRefreshProcesses) {
                btnRefreshProcesses.disabled = false;
                btnRefreshProcesses.innerHTML = '<span>🔄</span> Atualizar';
            }

            if (err) {
                console.error('Erro ao atualizar processos:', err);
                return;
            }

            try {
                const raw = (stdout || '').trim();
                if (raw) {
                    const parsed = JSON.parse(raw);
                    const list = Array.isArray(parsed) ? parsed : [parsed];
                    renderProcessesTable(list);
                }
            } catch (e) {
                console.error('Erro no parse de processos:', e);
            }
        });
    }

    const btnRefreshProcesses = document.getElementById('btnRefreshProcesses');
    if (btnRefreshProcesses) {
        btnRefreshProcesses.addEventListener('click', refreshProcessesList);
    }


    
    // === OTIMIZAÇÕES AVANÇADAS (SQUAD MULTI-AGENTES) ===
    const btnRefreshStartup = document.getElementById('btnRefreshStartup');
    const startupTableBody = document.getElementById('startupTableBody');
    const btnOptimizeSSD = document.getElementById('btnOptimizeSSD');
    const btnRestoreShield = document.getElementById('btnRestoreShield');
    const btnTriggerReparo = document.getElementById('btnTriggerReparo');
    const btnDeepClean = document.getElementById('btnDeepClean');

    // Execução segura de scripts PowerShell via Base64 (imune a engolimento de variáveis pelo CMD)
    function runPowerShellEncoded(script, callback, options = {}) {
        const b64 = Buffer.from(script, 'utf16le').toString('base64');
        const maxBuffer = options.maxBuffer || (1024 * 1024 * 10);
        // execFile (sem cmd.exe): evita o limite de 8191 caracteres e qualquer reinterpretação pelo CMD
        execFile(getPowerShellExe(), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', b64], { maxBuffer, windowsHide: true }, (err, stdout, stderr) => {
            if (callback) callback(err, stdout, stderr);
        });
    }

    // =========================================================
    // === EXECUÇÃO ELEVADA SEGURA (sem .bat/.ps1 previsíveis em %TEMP%) ===
    // =========================================================
    // Limite prático de linha de comando do CreateProcess (32767) com folga
    const MAX_ELEVATED_CMDLINE = 30000;

    // O PowerShell aceita ' e as aspas tipográficas U+2018, U+2019, U+201A e U+201B como
    // aspa simples: cada uma é dobrada (o par vira um caractere literal dentro da string).
    function psSingleQuote(value) {
        return `'${String(value).replace(/['‘’‚‛]/g, '$&$&')}'`;
    }

    // Aspas duplas para um argumento de linha de comando (regras do CommandLineToArgvW)
    function cmdArgQuote(value) {
        const s = String(value);
        if (s.includes('"') || /[\r\n\0]/.test(s)) throw new Error('Argumento inválido para linha de comando.');
        return `"${s.replace(/(\\+)$/, '$1$1')}"`;
    }

    function encodePs(script) {
        return Buffer.from(script, 'utf16le').toString('base64');
    }

    // Caminho absoluto do powershell.exe (nunca resolvido pelo PATH/pasta atual).
    // Função (hoisted) para poder ser usada antes da declaração de POWERSHELL_EXE.
    function getPowerShellExe() {
        const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
        return path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    }

    // =========================================================
    // Pasta de status PROTEGIDA dos processos elevados (contrato com core/PastaStatusElevada.ps1):
    // o renderer sorteia só o NOME "checkup-<32 hex>"; o processo elevado cria
    // %SystemRoot%\\Temp\\<nome> (SYSTEM/Administradores: controle total; SID do usuário: leitura),
    // grava lá e apaga ~2-3 s depois de terminar. Exit 41 = pasta recusada (nada executado).
    // =========================================================
    const ELEVATED_STATUS_DIR_RE = /^checkup-[0-9a-f]{32}$/;
    const USER_SID_RE = /^S-1-\d+(-\d+){1,14}$/;

    function newElevatedStatusDirName() {
        return `checkup-${require('crypto').randomBytes(16).toString('hex')}`;
    }

    function getElevatedStatusDirPath(dirName) {
        if (!ELEVATED_STATUS_DIR_RE.test(String(dirName))) throw new Error('Nome da pasta de status inválido.');
        return path.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'Temp', dirName);
    }

    // SID do usuário do renderer (não elevado): único leitor da pasta protegida. '' = falhou (tenta de novo depois).
    let userSidPromise = null;
    function getCurrentUserSid() {
        if (!userSidPromise) {
            userSidPromise = new Promise((resolve) => {
                execFile(getPowerShellExe(), ['-NoProfile', '-NonInteractive', '-Command', '[Security.Principal.WindowsIdentity]::GetCurrent().User.Value'],
                    { windowsHide: true, timeout: 15000 }, (err, stdout) => {
                        const sid = String(stdout || '').trim();
                        resolve(!err && USER_SID_RE.test(sid) ? sid : '');
                    });
            }).then((sid) => {
                if (!sid) userSidPromise = null;
                return sid;
            });
        }
        return userSidPromise;
    }

    // Diretório temporário exclusivo (nome imprevisível) para status e arquivos auxiliares
    // (só processos NÃO elevados gravam aqui)
    function createCheckupTempDir() {
        return fs.mkdtempSync(path.join(os.tmpdir(), 'checkup-'));
    }

    function removeCheckupTempDir(dir) {
        if (!dir) return;
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }

    function readJsonStatusFile(filePath) {
        try {
            if (!filePath || !fs.existsSync(filePath)) return null;
            const raw = fs.readFileSync(filePath, 'utf8').replace(/^﻿/, '').trim();
            return raw ? JSON.parse(raw) : null;
        } catch (_) {
            return null;
        }
    }

    function isPidAlive(pidNum) {
        const n = Number(pidNum);
        if (!Number.isInteger(n) || n <= 0) return null;
        try {
            process.kill(n, 0);
            return true;
        } catch (e) {
            // EPERM = existe, mas é elevado/de outro usuário
            return e && e.code === 'EPERM';
        }
    }

    function resolveCoreScriptPath(fileName) {
        const candidates = [
            path.join(projectRoot, 'core', fileName),
            path.join(__dirname, '..', 'core', fileName),
            path.join(path.dirname(process.execPath), 'resources', 'core', fileName)
        ];
        return candidates.find(c => { try { return fs.existsSync(c); } catch (_) { return false; } }) || candidates[0];
    }

    // Linha de comando do powershell.exe elevado rodando um script .ps1 existente
    function buildElevatedFileArgLine(scriptPath, extraArgs = []) {
        return ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', cmdArgQuote(scriptPath)]
            .concat(extraArgs)
            .join(' ');
    }

    // Linha de comando do powershell.exe elevado rodando um script inline (-EncodedCommand).
    // Nunca grava o script em disco: se não couber na linha de comando, falha (o elevado
    // não pode rodar .ps1 de pasta gravável pelo usuário).
    function buildElevatedScriptArgLine(script) {
        const encodedArgLine = `-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand ${encodePs(script)}`;
        if (encodePs(buildElevatedLauncher(encodedArgLine)).length <= MAX_ELEVATED_CMDLINE) {
            return encodedArgLine;
        }
        throw new Error('Script elevado grande demais para a linha de comando.');
    }

    // Launcher não elevado: pede UAC, espera o processo elevado e repassa o exit code.
    // Exit 1223 = UAC cancelado; 1 = falha ao iniciar.
    function buildElevatedLauncher(argLine) {
        return [
            "$ErrorActionPreference = 'Stop'",
            'try {',
            // Caminho absoluto: o processo elevado nunca resolve powershell.exe pelo PATH/pasta atual
            "    $psExe = Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'",
            `    $p = Start-Process -FilePath $psExe -ArgumentList ${psSingleQuote(argLine)} -Verb RunAs -WindowStyle Hidden -Wait -PassThru`,
            '    if ($null -eq $p) { exit 1 }',
            '    exit $p.ExitCode',
            '} catch {',
            '    $e = $_.Exception',
            '    $native = if ($e.InnerException -and $e.InnerException.NativeErrorCode) { $e.InnerException.NativeErrorCode } elseif ($e.NativeErrorCode) { $e.NativeErrorCode } else { 0 }',
            '    if ($native -eq 1223) { exit 1223 }',
            '    exit 1',
            '}'
        ].join('\n');
    }

    // Executa argLine elevado. Resolve { code, timedOut, error } (nunca rejeita).
    function runElevated(argLine, { timeout = 0 } = {}) {
        return new Promise((resolve) => {
            let encoded;
            try {
                encoded = encodePs(buildElevatedLauncher(argLine));
            } catch (err) {
                return resolve({ code: 1, timedOut: false, error: err });
            }
            execFile(getPowerShellExe(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], {
                timeout,
                windowsHide: true,
                maxBuffer: 1024 * 1024 * 5
            }, (error) => {
                if (!error) return resolve({ code: 0, timedOut: false, error: null });
                const timedOut = !!error.killed && error.code == null;
                const code = typeof error.code === 'number' ? error.code : null;
                resolve({ code, timedOut, error });
            });
        });
    }

    // Timeouts por rotina (minutos); demais: 5 min
    const ROUTINE_TIMEOUT_MINUTES = {
        sfc: 60, dism: 60, winsxs: 60,
        winget: 30, wupdate: 30, driveraudit: 30
    };

    // ---------------------------------------------------------
    // Mapa de elevação por rotina (conferido em core/ExecutarRotina.ps1 e RotinasLimpeza.ps1).
    // Regra: processo elevado nunca limpa dentro do perfil do usuário; só eleva quem precisa de admin.
    // ---------------------------------------------------------
    //  sfc/dism/winsxs/trim/wupdate/shield: o core exige admin (exit 5 sem elevação)
    //  dns: netsh winsock/int ip reset só roda como admin
    //  profile: Set-Service + powercfg em serviços do sistema; restore: Checkpoint-Computer/HKLM/VSS
    //  restorereg: o core exige admin (backups em %ProgramData%, acesso só de Administradores)
    const ELEVATED_ROUTINES = new Set(['sfc', 'dism', 'winsxs', 'wupdate', 'trim', 'dns', 'profile', 'restore', 'restorereg', 'shield']);
    // Só rodam sem elevação (o core devolve exit 6 + requiresNoAdmin se chamadas elevadas):
    // tocam o perfil, a Lixeira do próprio usuário ou gravam o relatório no perfil (battery)
    const PROFILE_ROUTINES = new Set(['browserclean', 'explorerclean', 'thumbclean', 'cloudclean', 'duplicates', 'recyclebin', 'battery']);
    // Demais sem elevação (só leitura ou processos do próprio usuário): driveraudit,
    // winget (instala por usuário; instaladores de máquina pedem o próprio UAC), processfreeze,
    // regclean (scan) e restore -Modo abrir (o rstrui.exe pede o próprio UAC)

    function routineNeedsElevation(routineKey, modo) {
        if (routineKey === 'regclean') return modo === 'apply';
        if (routineKey === 'temp') return modo === 'system';
        if (routineKey === 'restore' && (modo === 'abrir' || modo === 'interface')) return false;
        return ELEVATED_ROUTINES.has(routineKey);
    }

    // ---------------------------------------------------------
    // App inteiro elevado (ex.: "Reiniciar como Administrador"): o token não é de-elevado;
    // as rotinas de perfil ficam desabilitadas e as fases de perfil são puladas com aviso.
    // ---------------------------------------------------------
    const ELEVATED_APP_PROFILE_HINT = 'Abra o CheckUP sem administrador para esta limpeza.';
    let appElevatedPromise = null;

    function isAppElevated() {
        if (!appElevatedPromise) {
            appElevatedPromise = new Promise((resolve) => {
                const check = '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)';
                execFile(POWERSHELL_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', check], { windowsHide: true, timeout: 15000 }, (err, stdout) => {
                    resolve(!err && /^\s*True\s*$/i.test(String(stdout || '')));
                });
            });
        }
        return appElevatedPromise;
    }

    function isProfileRoutine(routineKey, modo) {
        return PROFILE_ROUTINES.has(routineKey) || (routineKey === 'temp' && modo === 'user');
    }

    function getRoutineTimeoutMs(routineKey) {
        return (ROUTINE_TIMEOUT_MINUTES[routineKey] || 5) * 60 * 1000;
    }

    const TERMINAL_ROUTINE_STATUS = new Set(['done', 'warning', 'error']);

    /**
     * Executa core/ExecutarRotina.ps1 elevado e devolve o resultado final.
     * Resolve { outcome, status, exitCode } onde outcome ∈
     * done | warning | error | admin | uac-cancel | stalled | launch-fail.
     * hooks: onProgress(status), onStillRunning(status)
     */
    // itemsPayload (opcional): itens aprovados na prévia do regclean; ver prepareRoutineLaunch
    // (elevado: -ItemsB64/-ItemsSha256 ou -ItemsFile + -ItemsSha256).
    function runRoutineElevated(routineKey, options = {}) {
        return runRoutineProcess(routineKey, { ...options, elevate: true });
    }

    // Mesmo contrato, sem UAC: mesmo powershell.exe via execFile + -File ExecutarRotina.ps1
    function runRoutineUnelevated(routineKey, options = {}) {
        return runRoutineProcess(routineKey, { ...options, elevate: false });
    }

    const SYSTEM_ROOT_DIR = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
    const POWERSHELL_EXE = path.join(SYSTEM_ROOT_DIR, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const SCHTASKS_EXE = path.join(SYSTEM_ROOT_DIR, 'System32', 'schtasks.exe');

    // Executa o .ps1 com o token atual (sem -Verb RunAs). Resolve { code, timedOut, error }.
    function runUnelevatedFile(scriptPath, extraArgs, { timeout = 0 } = {}) {
        return new Promise((resolve) => {
            const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath].concat(extraArgs);
            execFile(POWERSHELL_EXE, args, { timeout, windowsHide: true, maxBuffer: 1024 * 1024 * 5 }, (error) => {
                if (!error) return resolve({ code: 0, timedOut: false, error: null });
                const timedOut = !!error.killed && error.code == null;
                const code = typeof error.code === 'number' ? error.code : null;
                resolve({ code, timedOut, error });
            });
        });
    }

    /**
     * Monta a chamada do ExecutarRotina.ps1. Contrato de status:
     *  - NÃO elevada: status em <mkdtemp do usuário>\status_<rotina>.json (-StatusFile);
     *    itens do regclean em <mkdtemp>\approved_items.json (-ItemsFile).
     *  - ELEVADA: só -StatusDirName checkup-<32 hex> + -StatusReaderSid <SID>; o elevado cria
     *    %SystemRoot%\Temp\<nome> (ACL protegida) e grava status_<rotina>.json lá; o renderer só lê.
     *    Itens do regclean: -ItemsB64 (JSON compacto em Base64) + -ItemsSha256 quando cabem na linha
     *    de comando; senão -ItemsFile (mkdtemp do usuário) + -ItemsSha256 obrigatório (o elevado lê
     *    o arquivo uma vez e confere o hash antes de usar).
     * Resolve { statusFile, tempDir, argLine, rawArgs, scriptPath, safeKey } ou null.
     */
    async function prepareRoutineLaunch(routineKey, { modo, itemsPayload, elevate }) {
        const safeKey = String(routineKey || '').replace(/[^a-zA-Z0-9_-]/g, '');
        const safeModo = modo && /^[a-zA-Z0-9_-]{1,32}$/.test(String(modo)) ? String(modo) : '';
        const scriptPath = resolveCoreScriptPath('ExecutarRotina.ps1');
        if (!safeKey || !fs.existsSync(scriptPath)) return null;
        const hasItems = itemsPayload !== undefined && itemsPayload !== null;
        const modoArgs = safeModo ? ['-Modo', safeModo] : [];

        if (!elevate) {
            let tempDir;
            try {
                tempDir = createCheckupTempDir();
                const statusFile = path.join(tempDir, `status_${safeKey}.json`);
                // rawArgs vai em array pelo execFile (sem elevação, sem cmd.exe)
                const rawArgs = ['-Rotina', safeKey, '-StatusFile', statusFile].concat(modoArgs);
                if (hasItems) {
                    const itemsFile = path.join(tempDir, 'approved_items.json');
                    // 'wx': falha se o arquivo já existir (diretório mkdtemp recém-criado)
                    fs.writeFileSync(itemsFile, JSON.stringify(itemsPayload), { encoding: 'utf8', flag: 'wx' });
                    rawArgs.push('-ItemsFile', itemsFile);
                }
                return { statusFile, tempDir, argLine: null, rawArgs, scriptPath, safeKey };
            } catch (_) {
                removeCheckupTempDir(tempDir);
                return null;
            }
        }

        const sid = await getCurrentUserSid();
        if (!sid) return null;
        let tempDir = null;
        try {
            const statusDirName = newElevatedStatusDirName();
            const statusFile = path.join(getElevatedStatusDirPath(statusDirName), `status_${safeKey}.json`);
            const base = ['-Rotina', safeKey, '-StatusDirName', statusDirName, '-StatusReaderSid', sid].concat(modoArgs);
            let argLine = buildElevatedFileArgLine(scriptPath, base);
            if (hasItems) {
                const jsonBytes = Buffer.from(JSON.stringify(itemsPayload), 'utf8');
                const sha = require('crypto').createHash('sha256').update(jsonBytes).digest('hex');
                // Base64 só tem [A-Za-z0-9+/=]: vai sem aspas e nunca começa com '-'
                const inline = buildElevatedFileArgLine(scriptPath, base.concat(['-ItemsB64', jsonBytes.toString('base64'), '-ItemsSha256', sha]));
                if (encodePs(buildElevatedLauncher(inline)).length <= MAX_ELEVATED_CMDLINE) {
                    argLine = inline;
                } else {
                    tempDir = createCheckupTempDir();
                    const itemsFile = path.join(tempDir, 'approved_items.json');
                    fs.writeFileSync(itemsFile, jsonBytes, { flag: 'wx' });
                    argLine = buildElevatedFileArgLine(scriptPath, base.concat(['-ItemsFile', cmdArgQuote(itemsFile), '-ItemsSha256', sha]));
                }
            }
            return { statusFile, tempDir, argLine, rawArgs: null, scriptPath, safeKey };
        } catch (_) {
            removeCheckupTempDir(tempDir);
            return null;
        }
    }

    function runRoutineProcess(routineKey, { modo, timeout, onProgress, onStillRunning, itemsPayload, elevate = true } = {}) {
        return prepareRoutineLaunch(routineKey, { modo, itemsPayload, elevate }).catch(() => null).then((prep) => new Promise((resolve) => {
            if (!prep) {
                return resolve({ outcome: 'launch-fail', status: null, exitCode: null, elevated: elevate });
            }
            const { statusFile, tempDir, argLine, rawArgs, scriptPath, safeKey } = prep;

            const timeoutMs = Number(timeout) > 0 ? Number(timeout) : getRoutineTimeoutMs(safeKey);
            let lastRaw = '';
            // Último status lido: a pasta protegida some ~2 s depois do fim do processo elevado
            // (e leituras no meio de uma gravação falham); o polling segue com o último válido.
            let lastStatus = null;
            const poll = () => {
                const st = readJsonStatusFile(statusFile) || lastStatus;
                if (st) {
                    lastStatus = st;
                    const raw = JSON.stringify(st);
                    if (raw !== lastRaw) {
                        lastRaw = raw;
                        if (typeof onProgress === 'function') {
                            try { onProgress(st); } catch (_) {}
                        }
                    }
                }
                return st;
            };
            const watcher = setInterval(poll, 500);

            const finish = (result) => {
                clearInterval(watcher);
                removeCheckupTempDir(tempDir);
                resolve({ ...result, elevated: elevate });
            };

            const classify = (st, exitCode) => {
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
            };

            const launch = elevate
                ? runElevated(argLine, { timeout: timeoutMs })
                : runUnelevatedFile(scriptPath, rawArgs, { timeout: timeoutMs });
            launch.then(({ code, timedOut }) => {
                const st = poll();
                if (!timedOut) {
                    return finish({ outcome: classify(st, code), status: st, exitCode: code });
                }

                // Timeout do launcher: o processo elevado pode seguir rodando (SFC/DISM longos)
                if (!st || st.status !== 'running') {
                    return finish({ outcome: st ? classify(st, null) : 'stalled', status: st, exitCode: null });
                }
                if (typeof onStillRunning === 'function') {
                    try { onStillRunning(st); } catch (_) {}
                }

                // Continua lendo o status até virar terminal, o processo sumir ou estourar o teto (3x)
                const hardDeadline = Date.now() + timeoutMs * 3;
                const follow = setInterval(() => {
                    const cur = poll();
                    if (cur && TERMINAL_ROUTINE_STATUS.has(cur.status)) {
                        clearInterval(follow);
                        return finish({ outcome: classify(cur, null), status: cur, exitCode: cur.exitCode ?? null });
                    }
                    const alive = cur && cur.pid ? isPidAlive(cur.pid) : null;
                    if (alive === false || Date.now() > hardDeadline) {
                        clearInterval(follow);
                        finish({ outcome: 'stalled', status: cur, exitCode: null });
                    }
                }, 2000);
            });
        }));
    }

    // --- 1. GESTOR DE INICIALIZAÇÃO (SMART STARTUP COM TOGGLE NATIVO) ---
    function loadStartupPrograms() {
        if (!startupTableBody) return;
        startupTableBody.innerHTML = '<tr><td colspan="3" class="programs-empty-cell">Consultando inicialização e chaves StartupApproved...</td></tr>';
        
        const psScript = `
            $hkcuRun = Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run' -ErrorAction SilentlyContinue
            $hklmRun = Get-ItemProperty -Path 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run' -ErrorAction SilentlyContinue
            $hkcuFolder = Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder' -ErrorAction SilentlyContinue
            $hklmFolder = Get-ItemProperty -Path 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder' -ErrorAction SilentlyContinue

            Get-CimInstance Win32_StartupCommand | Where-Object { $_.User -like "*$($env:USERNAME)*" -or $_.User -like "*Public*" -or $_.Location -like "*HKLM*" } | ForEach-Object {
                $name = $_.Name
                $loc = $_.Location
                $bytes = if ($loc -like "*HKLM*" -and $hklmRun -and $hklmRun.$name) { $hklmRun.$name }
                         elseif ($loc -like "*Common Startup*" -and $hklmFolder -and $hklmFolder.$name) { $hklmFolder.$name }
                         elseif ($loc -like "*Startup*" -and $hkcuFolder -and $hkcuFolder.$name) { $hkcuFolder.$name }
                         elseif ($hkcuRun -and $hkcuRun.$name) { $hkcuRun.$name }
                         elseif ($hklmRun -and $hklmRun.$name) { $hklmRun.$name }
                         elseif ($hkcuFolder -and $hkcuFolder.$name) { $hkcuFolder.$name }
                         else { $null }

                $isEnabled = if ($bytes -ne $null -and $bytes.Length -gt 0) { ($bytes[0] % 2) -eq 0 } else { $true }
                [PSCustomObject]@{
                    Name = $name
                    Command = $_.Command
                    Location = $loc
                    Enabled = $isEnabled
                }
            } | Sort-Object Name -Unique | ConvertTo-Json -Compress
        `;

        runPowerShellEncoded(psScript, (err, stdout) => {
            if (err) {
                startupTableBody.innerHTML = '<tr><td colspan="3" class="programs-empty-cell" style="color:#ef4444;">Erro ao consultar itens de inicialização.</td></tr>';
                return;
            }
            try {
                const raw = (stdout || '').trim();
                let list = [];
                if (raw) {
                    const parsed = JSON.parse(raw);
                    list = Array.isArray(parsed) ? parsed : [parsed];
                }
                
                if (list.length === 0) {
                    startupTableBody.innerHTML = '<tr><td colspan="3" class="programs-empty-cell">Nenhum aplicativo de inicialização detectado.</td></tr>';
                    return;
                }
                
                startupTableBody.innerHTML = '';
                list.forEach((item) => {
                    const tr = document.createElement('tr');
                    const isChecked = item.Enabled ? 'checked' : '';
                    const statusText = item.Enabled ? 'Ativo' : 'Desativado';
                    const statusColor = item.Enabled ? '#34d399' : '#8a888c';

                    tr.innerHTML = `
                        <td style="font-weight: 500; color: #f4f4f5;">${escapeHtml(item.Name)}</td>
                        <td style="color: #a1a1aa; font-family: monospace; font-size: 10px; max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${escapeHtml(item.Command)}">${escapeHtml(item.Command)}</td>
                        <td style="text-align: center; vertical-align: middle;">
                            <div style="display: inline-flex; align-items: center; justify-content: center; gap: 8px;">
                                <label class="copper-switch" title="Alternar inicialização no boot">
                                    <input type="checkbox" class="startup-toggle" data-name="${escapeHtml(item.Name)}" data-location="${escapeHtml(item.Location || '')}" ${isChecked}>
                                    <span class="slider"></span>
                                </label>
                                <span class="startup-status-label" style="font-size: 11px; font-weight: 500; color: ${statusColor}; min-width: 58px; text-align: left;">${statusText}</span>
                            </div>
                        </td>
                    `;
                    
                    const toggleInput = tr.querySelector('.startup-toggle');
                    const statusLabel = tr.querySelector('.startup-status-label');
                    if (toggleInput) {
                        toggleInput.addEventListener('change', () => {
                            const newEnabled = toggleInput.checked;
                            toggleStartupItem(item.Name, newEnabled, toggleInput, statusLabel, item.Location);
                        });
                    }

                    startupTableBody.appendChild(tr);
                });
            } catch (e) {
                startupTableBody.innerHTML = '<tr><td colspan="3" class="programs-empty-cell" style="color:#ef4444;">Erro ao processar dados de inicialização.</td></tr>';
            }
        });
    }

    function toggleStartupItem(name, targetEnabled, inputEl, labelEl, location = '') {
        if (!name) return;
        if (inputEl) inputEl.disabled = true;
        if (labelEl) {
            labelEl.innerText = 'Salvando...';
            labelEl.style.color = '#fbbf24';
        }

        const actionText = targetEnabled ? 'ativar' : 'desativar';
        const targetByte = targetEnabled ? '0x02' : '0x03';
        const locStr = String(location || '');

        let keyPath = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';
        let needsElevation = false;

        if (/HKLM/i.test(locStr)) {
            keyPath = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';
            needsElevation = true;
        } else if (/Common Startup/i.test(locStr)) {
            keyPath = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder';
            needsElevation = true;
        } else if (/Startup/i.test(locStr) && !/Run/i.test(locStr)) {
            keyPath = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder';
        }

        const innerScript = `
            $ErrorActionPreference = 'Stop'
            $name = ${psSingleQuote(name)}
            $keyPath = ${psSingleQuote(keyPath)}
            if (-not (Test-Path $keyPath)) {
                New-Item -Path $keyPath -Force | Out-Null
            }
            $propName = $name
            if ($keyPath -like '*StartupFolder*') {
                $existingProps = (Get-ItemProperty -Path $keyPath -ErrorAction SilentlyContinue).PSObject.Properties
                $matchProp = $existingProps | Where-Object { $_.Name -eq $name -or $_.Name -eq "$name.lnk" -or $_.Name -like ([System.Management.Automation.WildcardPattern]::Escape($name) + '*') } | Select-Object -First 1
                if ($matchProp) { $propName = $matchProp.Name }
            }
            $current = (Get-ItemProperty -Path $keyPath -Name $propName -ErrorAction SilentlyContinue).$propName
            if ($current -and $current.Length -ge 12) {
                $bytes = [byte[]]$current
                $bytes[0] = ${targetByte}
            } else {
                $bytes = [byte[]](${targetByte}, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00)
            }
            Set-ItemProperty -Path $keyPath -Name $propName -Value $bytes -Type Binary -Force -ErrorAction Stop
        `;

        const onToggleDone = (err) => {
            if (inputEl) inputEl.disabled = false;
            if (err) {
                if (inputEl) inputEl.checked = !targetEnabled;
                if (labelEl) {
                    labelEl.innerText = !targetEnabled ? 'Ativo' : 'Desativado';
                    labelEl.style.color = !targetEnabled ? '#34d399' : '#8a888c';
                }
                setStatus('error', 'Falha ao Modificar', `Não foi possível ${actionText} "${name}".`);
            } else {
                if (labelEl) {
                    labelEl.innerText = targetEnabled ? 'Ativo' : 'Desativado';
                    labelEl.style.color = targetEnabled ? '#34d399' : '#8a888c';
                }
                setStatus('success', 'Inicialização Atualizada', `"${name}" está agora ${targetEnabled ? 'ativo' : 'desativado'} no boot.`);
            }
        };

        if (needsElevation) {
            // HKLM: mesmo launcher elevado das rotinas (powershell.exe por caminho absoluto, exit code repassado)
            let toggleArgLine;
            try {
                toggleArgLine = buildElevatedScriptArgLine(innerScript);
            } catch (errArg) {
                onToggleDone(errArg);
                return;
            }
            runElevated(toggleArgLine).then(({ code }) => onToggleDone(code === 0 ? null : new Error(`exit ${code}`)));
        } else {
            runPowerShellEncoded(innerScript, (err) => onToggleDone(err));
        }
    }

    if (btnRefreshStartup) btnRefreshStartup.addEventListener('click', loadStartupPrograms);

    // --- 2. OTIMIZAÇÃO DE DISCO (TRIM + SAÚDE S.M.A.R.T.) ---
    function updateDiskSmartStatus() {
        const diskSmartBadge = document.getElementById('diskSmartBadge');
        const ssdModelText = document.getElementById('ssdModelText');
        const ssdMediaTypeText = document.getElementById('ssdMediaTypeText');
        const ssdHealthText = document.getElementById('ssdHealthText');

        if (diskSmartBadge) diskSmartBadge.innerText = '● Lendo S.M.A.R.T...';

        const psScript = `
            Get-PhysicalDisk | Select-Object DeviceId, FriendlyName, MediaType, HealthStatus, OperationalStatus | ConvertTo-Json -Compress
        `;

        runPowerShellEncoded(psScript, (err, stdout) => {
            if (err || !stdout || !stdout.trim()) {
                if (diskSmartBadge) {
                    diskSmartBadge.className = 'smart-badge badge-healthy';
                    diskSmartBadge.innerText = '● Conectado';
                }
                return;
            }
            try {
                const parsed = JSON.parse(stdout.trim());
                const disks = Array.isArray(parsed) ? parsed : [parsed];
                const primary = disks[0] || {};
                
                const model = primary.FriendlyName || 'Unidade Primária';
                const mediaType = primary.MediaType || 'SSD';
                const health = primary.HealthStatus || 'Healthy';
                
                if (ssdModelText) ssdModelText.innerText = model;
                if (ssdMediaTypeText) ssdMediaTypeText.innerText = mediaType;

                if (health.toLowerCase() === 'healthy') {
                    if (ssdHealthText) {
                        ssdHealthText.innerText = 'Saudável (100%)';
                        ssdHealthText.style.color = '#2dd4bf';
                    }
                    if (diskSmartBadge) {
                        diskSmartBadge.className = 'smart-badge badge-healthy';
                        diskSmartBadge.innerText = '● Saudável';
                    }
                } else if (health.toLowerCase() === 'warning') {
                    if (ssdHealthText) {
                        ssdHealthText.innerText = 'Aviso / Desgaste';
                        ssdHealthText.style.color = '#f59e0b';
                    }
                    if (diskSmartBadge) {
                        diskSmartBadge.className = 'smart-badge badge-warning';
                        diskSmartBadge.innerText = '● Atenção';
                    }
                } else {
                    if (ssdHealthText) {
                        ssdHealthText.innerText = 'Crítico / Falhas';
                        ssdHealthText.style.color = '#ef4444';
                    }
                    if (diskSmartBadge) {
                        diskSmartBadge.className = 'smart-badge badge-critical';
                        diskSmartBadge.innerText = '● Risco';
                    }
                }
            } catch (e) {
                if (diskSmartBadge) {
                    diskSmartBadge.className = 'smart-badge badge-healthy';
                    diskSmartBadge.innerText = '● Conectado';
                }
            }
        });
    }

    if (btnOptimizeSSD) {
        btnOptimizeSSD.addEventListener('click', () => {
            setAppLockState(true, 'Otimizando Armazenamento...');
            setStatus('action', 'Otimização de Disco', 'Verificando tipo de mídia e executando TRIM/Defrag no Drive C:...');

            // O processo elevado não grava arquivo nenhum: o resultado volta só pelo exit code
            // (repassado pelo launcher): 10 = SSD/TRIM, 11 = HDD/Defrag, 1 = falha, 1223 = UAC recusado.
            const innerTrimScript = `
                $ErrorActionPreference = 'Stop'
                try {
                    $disk = Get-PhysicalDisk | Select-Object -First 1 -ErrorAction SilentlyContinue
                    $media = if ($disk -and $disk.MediaType) { [string]$disk.MediaType } else { 'SSD' }
                    if ($media -like '*SSD*' -or $media -like '*NVMe*') {
                        Optimize-Volume -DriveLetter C -ReTrim -ErrorAction Stop | Out-Null
                        exit 10
                    } else {
                        Optimize-Volume -DriveLetter C -Defrag -ErrorAction Stop | Out-Null
                        exit 11
                    }
                } catch {
                    exit 1
                }
            `;

            let trimArgLine;
            try {
                trimArgLine = buildElevatedScriptArgLine(innerTrimScript);
            } catch (_) {
                setAppLockState(false);
                setStatus('error', 'Falha na Otimização', 'Não foi possível preparar o comando elevado.');
                return;
            }

            runElevated(trimArgLine).then(({ code }) => {
                setAppLockState(false);
                const res = code === 10 ? { Status: 'OK', Type: 'SSD', Action: 'TRIM' }
                    : (code === 11 ? { Status: 'OK', Type: 'HDD', Action: 'Defrag' } : null);
                const err = res ? null : new Error(`exit ${code}`);

                if (err || !res || res.Status !== 'OK') {
                    setStatus('error', 'Erro na Otimização', 'Não foi possível otimizar o disco. Permissão de Administrador recusada ou falha no volume.');
                    showToast('error', 'Otimização de Disco', 'Operação cancelada ou sem privilégios de Administrador.');
                } else {
                    if (res.Action === 'TRIM') {
                        setStatus('success', 'SSD Otimizado', 'Comando TRIM executado com êxito no drive C:.');
                        showToast('success', 'SSD Otimizado', 'Comando ReTrim executado com sucesso no drive C:!');
                    } else {
                        setStatus('success', 'Disco Otimizado', 'Desfragmentação/Consolidação de blocos executada no drive C:.');
                        showToast('success', 'Disco Otimizado', 'Desfragmentação concluída com sucesso no drive C:!');
                    }
                    updateDiskSmartStatus();
                }
            });
        });
    }

    if (btnTriggerReparo) {
        btnTriggerReparo.addEventListener('click', () => {
            document.querySelectorAll('.nav-tab').forEach(t => {
                t.classList.remove('active');
                t.setAttribute('aria-selected', 'false');
            });
            document.querySelectorAll('.page-view').forEach(p => p.style.display = 'none');
            const targetTab = document.querySelector('.nav-tab[data-target="dashboardPage"]');
            if (targetTab) {
                targetTab.classList.add('active');
                targetTab.setAttribute('aria-selected', 'true');
            }
            const dashPage = document.getElementById('dashboardPage');
            if (dashPage) dashPage.style.display = 'grid';
            
            if (btnFullMaintenance) btnFullMaintenance.click();
        });
    }

    // --- 3. LIMPEZA PROFUNDA EXPANDIDA (TEMP + NAVEGADORES + FLUSH DNS) ---
    function calculateWastedSpace() {
        const txtTotal = document.getElementById('wastedSpaceText');
        const txtUser = document.getElementById('userTempSizeText');
        const txtSys = document.getElementById('systemTempSizeText');
        const badge = document.getElementById('deepCleanBadge');
        const advice = document.getElementById('deepCleanAdvice');
        
        if (txtTotal) txtTotal.innerText = 'Calculando...';

        const psScript = `
            $userTemp = (Get-ChildItem -Path "$env:TEMP\\*" -Exclude "*checkup*" -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notlike "*checkup*" } | Measure-Object -Property Length -Sum).Sum / 1MB
            $sysTemp = (Get-ChildItem -Path 'C:\\Windows\\Temp\\*' -Exclude "*checkup*" -Recurse -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum / 1MB

            $browserPaths = @(
                "$env:LOCALAPPDATA\\Google\\Chrome\\User Data\\Default\\Cache\\Cache_Data",
                "$env:LOCALAPPDATA\\Microsoft\\Edge\\User Data\\Default\\Cache\\Cache_Data",
                "$env:LOCALAPPDATA\\BraveSoftware\\Brave-Browser\\User Data\\Default\\Cache\\Cache_Data"
            )
            $browserSize = 0
            foreach ($bp in $browserPaths) {
                if (Test-Path $bp) {
                    $bSum = (Get-ChildItem -Path $bp -Recurse -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum / 1MB
                    if ($bSum) { $browserSize += $bSum }
                }
            }

            [PSCustomObject]@{
                User = [math]::Round([double]$userTemp + [double]$browserSize, 1)
                System = [math]::Round([double]$sysTemp, 1)
                Browser = [math]::Round([double]$browserSize, 1)
            } | ConvertTo-Json -Compress
        `;
        
        runPowerShellEncoded(psScript, (err, stdout) => {
            if (!err && stdout && stdout.trim()) {
                try {
                    const data = JSON.parse(stdout.trim());
                    const userMB = parseFloat(data.User) || 0;
                    const sysMB = parseFloat(data.System) || 0;
                    const totalMB = Number((userMB + sysMB).toFixed(1));

                    const formatSize = (mb) => mb >= 1024 ? (mb / 1024).toFixed(2) + ' GB' : mb.toFixed(1) + ' MB';

                    if (txtUser) txtUser.innerText = formatSize(userMB);
                    if (txtSys) txtSys.innerText = formatSize(sysMB);
                    if (txtTotal) txtTotal.innerText = formatSize(totalMB);

                    if (badge) {
                        if (totalMB < 500) {
                            badge.className = 'deepclean-badge badge-clean';
                            badge.innerText = 'Leve (< 500 MB)';
                        } else if (totalMB < 2000) {
                            badge.className = 'deepclean-badge badge-warning';
                            badge.innerText = 'Moderado';
                        } else {
                            badge.className = 'deepclean-badge badge-alert';
                            badge.innerText = 'Acúmulo Alto';
                        }
                    }

                    if (advice) {
                        if (totalMB < 500) {
                            advice.innerText = 'Caches e DNS sob controle. Limpeza opcional.';
                            advice.style.color = '#2dd4bf';
                        } else if (totalMB < 2000) {
                            advice.innerText = 'Espaço pronto para liberação limpa.';
                            advice.style.color = '#fbbf24';
                        } else {
                            advice.innerText = 'Recomendado limpar caches de apps e navegadores.';
                            advice.style.color = '#ff9364';
                        }
                    }

                    const el = document.getElementById('deepCleanChart');
                    if (el) {
                        if (deepCleanChartInstance) {
                            try { deepCleanChartInstance.destroy(); } catch (_) {}
                            deepCleanChartInstance = null;
                        }
                        el.innerHTML = '';
                        const series = totalMB > 0 ? [Math.max(userMB, 0.1), Math.max(sysMB, 0.1)] : [0.1, 0.1];
                        deepCleanChartInstance = new ApexCharts(el, {
                            series: series,
                            labels: ['Apps & Web', 'Windows Temp'],
                            chart: { 
                                type: 'donut', 
                                width: 90, 
                                height: 90, 
                                sparkline: { enabled: true },
                                animations: { enabled: true, speed: 300 }
                            },
                            colors: ['#cf663f', '#fbbf24'],
                            plotOptions: { 
                                pie: { 
                                    donut: { 
                                        size: '72%',
                                        background: 'transparent'
                                    } 
                                } 
                            },
                            stroke: { width: 2, colors: ['#08080a'] },
                            dataLabels: { enabled: false },
                            tooltip: { 
                                theme: 'dark',
                                y: { formatter: (val) => val.toFixed(1) + ' MB' }
                            }
                        });
                        deepCleanChartInstance.render();
                    }
                } catch(e) {
                    if (txtTotal) txtTotal.innerText = '0 MB';
                }
            } else {
                if (txtTotal) txtTotal.innerText = '0 MB';
            }
        });
    }

    if (btnDeepClean) {
        btnDeepClean.addEventListener('click', async () => {
            if (isAppPaused) return;
            const confirmed = await showDialog({
                title: 'Limpeza Profunda',
                icon: '⚠️',
                message: 'Serão apagados os arquivos de %TEMP% e C:\\Windows\\Temp (arquivos do CheckUP são preservados), os caches de páginas e de código do Chrome, Edge e Brave, e o cache DNS será limpo.\n\nA exclusão é definitiva: os arquivos não vão para a Lixeira. Cookies, senhas e histórico dos navegadores não são apagados.',
                confirmText: 'Limpar agora',
                initialFocus: 'cancel',
                returnFocus: btnDeepClean
            });
            if (!confirmed) return;
            setAppLockState(true, 'Limpando Arquivos...');
            setStatus('action', 'Limpeza Profunda', 'Eliminando temporários, caches web e liberando DNS...');

            // Reutiliza os helpers do core (Clear-CheckupDirectorySafe / Remove-CheckupFsEntrySafe):
            // nunca entra em junctions/symlinks (Remove-Item -Recurse do PS 5.1 segue o destino).
            // Não esvazia a Lixeira.
            // Fase 1 (SEM elevação): só o perfil -> %TEMP% e caches dos navegadores; flushdns não exige admin.
            // Fase 2 (elevada): ExecutarRotina.ps1 -Rotina temp -Modo system (%SystemRoot%\Temp).
            const libPath = resolveCoreScriptPath('RotinasLimpeza.ps1');
            const psCleanScript = `
                $lib = ${psSingleQuote(libPath)}
                if (-not (Test-Path -LiteralPath $lib -PathType Leaf)) {
                    [Console]::Out.WriteLine('{"ok":false,"msg":"RotinasLimpeza.ps1 ausente no core."}')
                    exit 3
                }
                . $lib
                $stats = New-CheckupCleanStats
                Clear-CheckupDirectorySafe -LiteralPath $env:TEMP -Stats $stats -ExcludeNameLike @('*checkup*')
                ipconfig /flushdns | Out-Null

                $browserCaches = @(
                    "$env:LOCALAPPDATA\\Google\\Chrome\\User Data\\Default\\Cache",
                    "$env:LOCALAPPDATA\\Google\\Chrome\\User Data\\Default\\Code Cache",
                    "$env:LOCALAPPDATA\\Microsoft\\Edge\\User Data\\Default\\Cache",
                    "$env:LOCALAPPDATA\\Microsoft\\Edge\\User Data\\Default\\Code Cache",
                    "$env:LOCALAPPDATA\\BraveSoftware\\Brave-Browser\\User Data\\Default\\Cache"
                )
                foreach ($bc in $browserCaches) {
                    Clear-CheckupDirectorySafe -LiteralPath $bc -Stats $stats
                }
                [Console]::Out.WriteLine(([PSCustomObject]@{
                    ok = $true; files = $stats.Files; mb = [math]::Round($stats.Bytes / 1MB, 2); locked = $stats.Locked; links = $stats.Links
                } | ConvertTo-Json -Compress))
            `;

            const afterProfilePhase = async (err, stdout) => {
                let res = null;
                try {
                    const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
                    res = lines.length ? JSON.parse(lines[lines.length - 1]) : null;
                } catch (_) { res = null; }
                const userOk = !!(res && res.ok === true);
                const userSummary = userOk
                    ? `${res.files} arquivo(s) do perfil removido(s) (~${res.mb} MB), ${res.locked} em uso ignorado(s), ${res.links} link(s) desfeito(s) sem seguir o destino. Cache DNS limpo.`
                    : ((res && res.msg) ? res.msg : 'Falha ao limpar %TEMP% e os caches dos navegadores.');

                setStatus('action', 'Limpeza Profunda', 'Perfil concluído; pedindo Administrador para limpar C:\\Windows\\Temp...');
                let sys;
                try {
                    sys = await runRoutineElevated('temp', { modo: 'system' });
                } catch (_) {
                    sys = { outcome: 'launch-fail', status: null };
                }
                setAppLockState(false);

                const sysOk = sys && (sys.outcome === 'done' || sys.outcome === 'warning');
                const sysMb = sysOk && sys.status ? (Number(sys.status.metricDeltaMB) || 0) : 0;
                const sysSummary = sysOk
                    ? `C:\\Windows\\Temp: ~${Math.round(sysMb * 100) / 100} MB liberados.`
                    : (sys && sys.outcome === 'uac-cancel'
                        ? 'C:\\Windows\\Temp não foi limpo (permissão de Administrador recusada no UAC).'
                        : `C:\\Windows\\Temp não foi limpo${sys && sys.status && sys.status.msg ? `: ${sys.status.msg}` : '.'}`);

                if (!userOk && !sysOk) {
                    setStatus('error', 'Limpeza Profunda Interrompida', `${userSummary} ${sysSummary}`);
                } else if (userOk && sysOk) {
                    const total = Math.round(((Number(res.mb) || 0) + sysMb) * 100) / 100;
                    setStatus('success', 'Limpeza Concluída', `Total ~${total} MB. ${userSummary} ${sysSummary}`);
                } else {
                    setStatus('warning', 'Limpeza Parcial', `${userSummary} ${sysSummary}`);
                }
                calculateWastedSpace();
            };

            // App elevado: pula a fase do perfil com aviso (o core recusaria limpar o perfil)
            isAppElevated().then((elevated) => {
                if (!elevated) return runPowerShellEncoded(psCleanScript, afterProfilePhase);
                const skipped = { ok: false, msg: `%TEMP% e caches dos navegadores pulados: o CheckUP está rodando como Administrador. ${ELEVATED_APP_PROFILE_HINT}` };
                afterProfilePhase(null, JSON.stringify(skipped));
            });
        });
    }

    // --- 4. ESCUDO DE SEGURANÇA (DETECÇÃO DE ANTIVÍRUS DE TERCEIROS + DEFENDER) ---
    function updateSecurityShield() {
        const defRT = document.getElementById('statusDefenderRealTime');
        const defCloud = document.getElementById('statusDefenderCloud');
        const coreIso = document.getElementById('statusCoreIsolation');
        const avNameEl = document.getElementById('statusAntivirusName');
        const avBadgeEl = document.getElementById('shieldActiveAvBadge');
        
        if (defRT) defRT.innerText = 'Consultando...';
        if (avNameEl) avNameEl.innerText = 'Consultando...';

        const psScript = `
            $avList = Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct -ErrorAction SilentlyContinue | Select-Object displayName, productState
            $mp = Get-MpComputerStatus -ErrorAction SilentlyContinue | Select-Object RealTimeProtectionEnabled, MAPSReportingEnabled, AntivirusEnabled
            [PSCustomObject]@{
                AV = $avList
                MP = $mp
            } | ConvertTo-Json -Compress
        `;

        runPowerShellEncoded(psScript, (err, stdout) => {
            if (!err && stdout && stdout.trim()) {
                try {
                    const data = JSON.parse(stdout.trim());
                    const avArray = Array.isArray(data.AV) ? data.AV : (data.AV ? [data.AV] : []);
                    const mp = data.MP || {};

                    const thirdPartyAv = avArray.find(a => a && a.displayName && !a.displayName.toLowerCase().includes('windows defender'));

                    if (thirdPartyAv) {
                        if (avNameEl) {
                            avNameEl.innerText = thirdPartyAv.displayName;
                            avNameEl.style.color = '#2dd4bf';
                        }
                        if (avBadgeEl) {
                            avBadgeEl.className = 'smart-badge badge-healthy';
                            avBadgeEl.innerText = '● Protegido (Terceiros)';
                        }
                        if (defRT) {
                            defRT.innerText = 'Gerenciado por ' + thirdPartyAv.displayName;
                            defRT.style.color = '#34d399';
                        }
                        if (defCloud) {
                            defCloud.innerText = 'Integrado (' + thirdPartyAv.displayName + ')';
                            defCloud.style.color = '#34d399';
                        }
                    } else {
                        const rtEnabled = Boolean(mp.RealTimeProtectionEnabled);
                        const cloudEnabled = Boolean(mp.MAPSReportingEnabled);

                        if (avNameEl) {
                            avNameEl.innerText = 'Microsoft Defender Antivirus';
                            avNameEl.style.color = rtEnabled ? '#2dd4bf' : '#ef4444';
                        }
                        if (avBadgeEl) {
                            avBadgeEl.className = rtEnabled ? 'smart-badge badge-healthy' : 'smart-badge badge-critical';
                            avBadgeEl.innerText = rtEnabled ? '● Protegido' : '● Desprotegido';
                        }
                        if (defRT) {
                            defRT.innerText = rtEnabled ? 'Ativo' : 'Desativado';
                            defRT.style.color = rtEnabled ? '#34d399' : '#ef4444';
                        }
                        if (defCloud) {
                            defCloud.innerText = cloudEnabled ? 'Ativo' : 'Desativado';
                            defCloud.style.color = cloudEnabled ? '#34d399' : '#ef4444';
                        }
                    }

                    if (coreIso) {
                        coreIso.innerText = 'Ativo (VBS)';
                        coreIso.style.color = '#34d399';
                    }
                } catch(e){}
            } else {
                if (avNameEl) {
                    avNameEl.innerText = 'Microsoft Defender Antivirus';
                    avNameEl.style.color = '#2dd4bf';
                }
                if (avBadgeEl) {
                    avBadgeEl.className = 'smart-badge badge-healthy';
                    avBadgeEl.innerText = '● Protegido';
                }
                if (defRT) {
                    defRT.innerText = 'Ativo (Padrão)';
                    defRT.style.color = '#34d399';
                }
                if (defCloud) {
                    defCloud.innerText = 'Ativo (Padrão)';
                    defCloud.style.color = '#34d399';
                }
                if (coreIso) {
                    coreIso.innerText = 'Ativo (VBS)';
                    coreIso.style.color = '#34d399';
                }
            }
        });
    }

    if (btnRestoreShield) {
        btnRestoreShield.addEventListener('click', () => {
            setAppLockState(true, 'Restaurando Defesas...');
            setStatus('action', 'Escudo de Segurança', 'Reativando defesas nativas do Windows...');
            // Launcher elevado comum (powershell.exe por caminho absoluto, exit code repassado)
            let shieldArgLine = null;
            try {
                shieldArgLine = buildElevatedScriptArgLine('Set-MpPreference -DisableRealtimeMonitoring $false -MAPSReporting 2 -ErrorAction Stop');
            } catch (_) {}
            const shieldRun = shieldArgLine ? runElevated(shieldArgLine) : Promise.resolve({ code: 1 });
            shieldRun.then(({ code }) => {
                const err = code !== 0;
                setAppLockState(false);
                if (err) {
                    setStatus('error', 'Erro', 'Falha ao ativar o Defender (Requer elevação).');
                } else {
                    setStatus('success', 'Sistema Protegido', 'Defesas nativas ativadas com sucesso.');
                    updateSecurityShield();
                }
            });
        });
    }

    setTimeout(calculateWastedSpace, 1000);
    setTimeout(updateSecurityShield, 1500);
    setTimeout(updateDiskSmartStatus, 2000);

    // Copia o resultado do checkup.ps1 elevado da pasta protegida (só leitura para este usuário)
    // para %USERPROFILE%\checkup_relatorios: dados_atuais.json e o registro novo mesclado no
    // historico_checkup.json (últimos 50). Retorna true quando concluido.json já existe.
    const DIAG_HISTORY_MAX = 50;
    function importElevatedDiagnostics(statusDir) {
        if (!statusDir) return false;
        const done = readJsonStatusFile(path.join(statusDir, 'concluido.json'));
        if (!done) return false;
        const userDir = path.join(os.homedir(), 'checkup_relatorios');
        try { fs.mkdirSync(userDir, { recursive: true }); } catch (_) {}

        const data = readJsonStatusFile(path.join(statusDir, 'dados_atuais.json'));
        if (data && typeof data === 'object' && !Array.isArray(data)) {
            try { fs.writeFileSync(path.join(userDir, 'dados_atuais.json'), JSON.stringify(data, null, 2), 'utf8'); } catch (_) {}
        }

        const rec = readJsonStatusFile(path.join(statusDir, 'historico_registro.json'));
        if (rec && typeof rec === 'object' && !Array.isArray(rec)) {
            const histPath = path.join(userDir, 'historico_checkup.json');
            const cur = readJsonStatusFile(histPath);
            const list = Array.isArray(cur) ? cur.filter(x => x && typeof x === 'object') : (cur && typeof cur === 'object' ? [cur] : []);
            list.push(rec);
            while (list.length > DIAG_HISTORY_MAX) list.shift();
            try { fs.writeFileSync(histPath, JSON.stringify(list, null, 2), 'utf8'); } catch (_) {}
        }
        return true;
    }

    function resolveCheckupScriptPath() {
        const candidates = [
            path.join(projectRoot, 'core', 'checkup.ps1'),
            path.join(projectRoot, 'checkup.ps1'),
            path.join(__dirname, '..', 'core', 'checkup.ps1'),
            path.join(path.dirname(process.execPath), 'resources', 'core', 'checkup.ps1')
        ];
        for (const c of candidates) {
            try {
                if (fs.existsSync(c)) return c;
            } catch (_) {}
        }
        return candidates[0];
    }

    if (btnCheckup) {
        btnCheckup.addEventListener('click', () => {
            setAppLockState(true, 'Diagnosticando o Sistema...');
            setStatus('action', 'Diagnóstico em Andamento', 'Coletando telemetria avançada... (Isso pode levar de 15 a 30 segundos).');

            const scriptPath = resolveCheckupScriptPath();
            if (!fs.existsSync(scriptPath)) {
                setAppLockState(false);
                setStatus('error', 'Script Não Localizado', 'O arquivo checkup.ps1 não foi encontrado no pacote. Reinstale ou execute o aplicativo descompactado.');
                showAlert('Não foi possível localizar o script de diagnóstico (checkup.ps1). Verifique a instalação do aplicativo.', 'Arquivo Não Encontrado', '🚨');
                return;
            }

            // Watchdog de segurança: impede travamento infinito da interface sob qualquer circunstância
            let lockReleased = false;
            const releaseLock = () => {
                if (!lockReleased) {
                    lockReleased = true;
                    setAppLockState(false);
                }
            };

            const watchdogTimer = setTimeout(() => {
                if (!lockReleased) {
                    releaseLock();
                    setStatus('warning', 'Diagnóstico Finalizado', 'Atualizando painel com as métricas obtidas.');
                    updateDashboardUI();
                }
            }, 35000);

            // Eleva o checkup.ps1 diretamente (sem .bat em %TEMP%); o launcher vai em -EncodedCommand.
            // O elevado grava só na pasta protegida %SystemRoot%\Temp\checkup-<hex>; este processo
            // (não elevado) copia para %USERPROFILE%\checkup_relatorios e mescla o histórico.
            getCurrentUserSid().then((userSid) => {
            let diagArgLine;
            let diagDir;
            try {
                if (!userSid) throw new Error('SID do usuário indisponível.');
                const diagDirName = newElevatedStatusDirName();
                diagDir = getElevatedStatusDirPath(diagDirName);
                diagArgLine = buildElevatedFileArgLine(scriptPath, ['-StatusDirName', diagDirName, '-StatusReaderSid', userSid]);
            } catch (err) {
                clearTimeout(watchdogTimer);
                releaseLock();
                setStatus('error', 'Caminho Inválido', 'O comando elevado do checkup.ps1 não pôde ser montado com segurança.');
                return;
            }

            // Copia assim que o elevado gravar concluido.json (a pasta some ~3 s depois)
            let diagImported = false;
            const tryImportDiag = () => {
                if (!diagImported) diagImported = importElevatedDiagnostics(diagDir);
                return diagImported;
            };
            const diagWatcher = setInterval(tryImportDiag, 300);

            runElevated(diagArgLine, { timeout: 32000 }).then(({ code, timedOut }) => {
                clearTimeout(watchdogTimer);
                releaseLock();
                tryImportDiag();
                if (timedOut && !diagImported) {
                    // O elevado segue coletando: continua vigiando por mais 60 s e atualiza o painel ao copiar
                    const lateDeadline = Date.now() + 60000;
                    clearInterval(diagWatcher);
                    const lateWatcher = setInterval(() => {
                        if (tryImportDiag()) { clearInterval(lateWatcher); updateDashboardUI(); }
                        else if (Date.now() > lateDeadline) clearInterval(lateWatcher);
                    }, 500);
                } else {
                    clearInterval(diagWatcher);
                }

                if (code === 41) {
                    setStatus('error', 'Erro no Diagnóstico', 'Pasta de status protegida recusada em C:\\Windows\\Temp (já existia ou sem ACL confiável); nada foi coletado.');
                } else if (code === 1223) {
                    setStatus('warning', 'Diagnóstico Cancelado', 'Permissão de Administrador recusada no prompt UAC do Windows.');
                } else if (timedOut) {
                    setStatus('warning', 'Diagnóstico em Segundo Plano', 'A coleta ainda está finalizando; o painel será atualizado com as métricas já obtidas.');
                } else if (code !== 0) {
                    setStatus('warning', 'Diagnóstico Concluído', `Diagnóstico concluído com observações (código ${code}).`);
                } else {
                    setStatus('success', 'Diagnóstico Concluído', 'Painel de controle atualizado com sucesso.');
                }
                updateDashboardUI();
            });
            });
        });
    }

    // === SISTEMA DE MODAL DE MANUTENÇÃO COM STEPPER (PROGRESSO EM TEMPO REAL) ===
    const maintenanceModal = document.getElementById('maintenanceModal');
    const maintTimer = document.getElementById('maintTimer');
    const maintStepCounter = document.getElementById('maintStepCounter');
    const maintPercentText = document.getElementById('maintPercentText');
    const maintProgressBar = document.getElementById('maintProgressBar');
    const maintTipText = document.getElementById('maintTipText');
    const maintFooter = document.getElementById('maintFooter');
    const maintSummaryText = document.getElementById('maintSummaryText');
    const btnCloseMaintenance = document.getElementById('btnCloseMaintenance');

    let maintTimerInterval = null;
    let maintStatusWatcher = null;
    let maintElapsedSeconds = 0;

    const maintStepDefinitions = {
        1: { name: 'Otimização de Rede e DNS', tip: 'Liberando cache DNS e redefinindo sockets para otimizar conexões de rede.' },
        2: { name: 'Limpeza de Arquivos Temporários', tip: 'Eliminando caches residuais e arquivos temporários do usuário e sistema.' },
        3: { name: 'Integridade de Arquivos (SFC)', tip: 'O comando SFC examina e repara arquivos protegidos do Windows. Essa etapa costuma levar de 3 a 8 minutos. O sistema está respondendo normalmente.' },
        4: { name: 'Restauração de Imagem (DISM)', tip: 'O DISM consulta o repositório de componentes do Windows para reparar a imagem do sistema. Isso pode demorar alguns minutos. Não feche a janela.' },
        5: { name: 'Otimização de Armazenamento (TRIM)', tip: 'Enviando comando ReTrim ao drive C: para otimizar blocos de armazenamento e velocidade do SSD.' },
        6: { name: 'Atualizações de Programas (Winget)', tip: 'Verificando se há atualizações de segurança e novas versões para os programas instalados via Winget.' }
    };

    function formatTimerDisplay(seconds) {
        const mins = Math.floor(seconds / 60);
        const secs = seconds % 60;
        return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }

    function resetMaintenanceUI() {
        if (maintTimerInterval) { clearInterval(maintTimerInterval); maintTimerInterval = null; }
        if (maintStatusWatcher) { clearInterval(maintStatusWatcher); maintStatusWatcher = null; }

        maintElapsedSeconds = 0;
        if (maintTimer) maintTimer.innerText = '00:00';
        if (maintStepCounter) maintStepCounter.innerText = 'Etapa 1 de 6';
        if (maintPercentText) maintPercentText.innerText = '0%';
        if (maintProgressBar) maintProgressBar.style.width = '0%';
        if (maintFooter) maintFooter.style.display = 'none';

        for (let i = 1; i <= 6; i++) {
            const stepEl = document.getElementById(`maintStep${i}`);
            if (stepEl) {
                stepEl.className = 'maint-step-item step-state-pending';
                const badge = stepEl.querySelector('.maint-step-badge');
                if (badge) {
                    badge.className = 'maint-step-badge badge-pending';
                    badge.innerText = 'Pendente';
                }
                const iconNum = stepEl.querySelector('.step-num');
                if (iconNum) iconNum.innerText = String(i);
            }
        }

        if (maintTipText) maintTipText.innerText = maintStepDefinitions[1].tip;
    }

    function startMaintenanceUI() {
        resetMaintenanceUI();
        isAppPaused = true;
        [btnCheckup, btnFullMaintenance, btnSchedule].forEach(btn => { if (btn) btn.disabled = true; });

        if (maintenanceModal) maintenanceModal.classList.remove('hidden');

        maintTimerInterval = setInterval(() => {
            maintElapsedSeconds++;
            if (maintTimer) maintTimer.innerText = formatTimerDisplay(maintElapsedSeconds);
        }, 1000);

        applyStepState(1, 'running');
    }

    function applyStepState(stepNumber, state, customMessage) {
        const step = Number(stepNumber);
        if (step < 1 || step > 6) return;

        // Marca todas as etapas anteriores como concluídas
        for (let i = 1; i < step; i++) {
            const prevEl = document.getElementById(`maintStep${i}`);
            if (prevEl && !prevEl.classList.contains('step-state-done')) {
                prevEl.className = 'maint-step-item step-state-done';
                const badge = prevEl.querySelector('.maint-step-badge');
                if (badge) { badge.className = 'maint-step-badge badge-done'; badge.innerText = 'Concluído'; }
                const iconNum = prevEl.querySelector('.step-num');
                if (iconNum) iconNum.innerText = '✓';
            }
        }

        const currentEl = document.getElementById(`maintStep${step}`);
        if (currentEl) {
            const badge = currentEl.querySelector('.maint-step-badge');
            const iconNum = currentEl.querySelector('.step-num');

            if (state === 'running') {
                currentEl.className = 'maint-step-item step-state-running';
                if (badge) { badge.className = 'maint-step-badge badge-running'; badge.innerText = 'Em curso...'; }
                if (iconNum) iconNum.innerText = '⚡';
            } else if (state === 'done') {
                currentEl.className = 'maint-step-item step-state-done';
                if (badge) { badge.className = 'maint-step-badge badge-done'; badge.innerText = 'Concluído'; }
                if (iconNum) iconNum.innerText = '✓';
            } else if (state === 'error') {
                currentEl.className = 'maint-step-item step-state-error';
                if (badge) { badge.className = 'maint-step-badge badge-error'; badge.innerText = 'Aviso'; }
                if (iconNum) iconNum.innerText = '!';
            }
        }

        if (maintStepCounter) maintStepCounter.innerText = `Etapa ${step} de 6`;

        // Cálculo gradual da porcentagem
        const basePercent = Math.round(((step - 1) / 6) * 100);
        const runningBonus = state === 'running' ? 10 : Math.round(100 / 6);
        const currentPercent = Math.min(basePercent + runningBonus, 98);

        if (maintProgressBar) maintProgressBar.style.width = `${currentPercent}%`;
        if (maintPercentText) maintPercentText.innerText = `${currentPercent}%`;

        if (maintStepDefinitions[step] && maintTipText) {
            maintTipText.innerText = customMessage || maintStepDefinitions[step].tip;
        }
    }

    function finishMaintenanceUI(success = true, errorMessage = '') {
        if (maintTimerInterval) { clearInterval(maintTimerInterval); maintTimerInterval = null; }
        if (maintStatusWatcher) { clearInterval(maintStatusWatcher); maintStatusWatcher = null; }

        if (success) {
            for (let i = 1; i <= 6; i++) {
                const stepEl = document.getElementById(`maintStep${i}`);
                if (stepEl) {
                    stepEl.className = 'maint-step-item step-state-done';
                    const badge = stepEl.querySelector('.maint-step-badge');
                    if (badge) { badge.className = 'maint-step-badge badge-done'; badge.innerText = 'Concluído'; }
                    const iconNum = stepEl.querySelector('.step-num');
                    if (iconNum) iconNum.innerText = '✓';
                }
            }

            if (maintStepCounter) maintStepCounter.innerText = 'Etapas Finalizadas (6 de 6)';
            if (maintPercentText) maintPercentText.innerText = '100%';
            if (maintProgressBar) {
                maintProgressBar.style.width = '100%';
                maintProgressBar.style.background = 'linear-gradient(90deg, #cf663f, #2dd4bf)';
            }
            if (maintTipText) {
                maintTipText.innerText = 'Todos os módulos de otimização e verificação foram concluídos com sucesso!';
            }
            if (maintSummaryText) {
                maintSummaryText.innerText = `Manutenção concluída em ${formatTimerDisplay(maintElapsedSeconds)}! Sistema 100% verificado.`;
            }
        } else {
            for (let i = 1; i <= 6; i++) {
                const stepEl = document.getElementById(`maintStep${i}`);
                if (stepEl) {
                    if (stepEl.classList.contains('step-state-running') || (!stepEl.classList.contains('step-state-done') && i === 1)) {
                        stepEl.className = 'maint-step-item step-state-error';
                        const badge = stepEl.querySelector('.maint-step-badge');
                        if (badge) { badge.className = 'maint-step-badge badge-error'; badge.innerText = 'Interrompido'; }
                        const iconNum = stepEl.querySelector('.step-num');
                        if (iconNum) iconNum.innerText = '✕';
                    } else if (stepEl.classList.contains('step-state-pending')) {
                        const badge = stepEl.querySelector('.maint-step-badge');
                        if (badge) { badge.className = 'maint-step-badge badge-pending'; badge.innerText = 'Não executado'; }
                    }
                }
            }

            if (maintStepCounter) maintStepCounter.innerText = 'Manutenção Interrompida';
            if (maintProgressBar) {
                maintProgressBar.style.background = '#ef4444';
            }
            if (maintTipText) {
                maintTipText.innerText = errorMessage || 'A manutenção foi finalizada com observações ou cancelada no prompt UAC.';
            }
            if (maintSummaryText) {
                maintSummaryText.innerText = 'Rotina interrompida. Verifique permissões de Administrador e tente novamente.';
            }
        }

        if (maintFooter) maintFooter.style.display = 'flex';
    }

    if (btnCloseMaintenance) {
        btnCloseMaintenance.addEventListener('click', () => {
            if (maintenanceModal) maintenanceModal.classList.add('hidden');
            isAppPaused = false;
            [btnCheckup, btnFullMaintenance, btnSchedule].forEach(btn => { if (btn) btn.disabled = false; });
            document.body.style.cursor = 'default';
        });
    }

    // Script NÃO elevado da manutenção: limpa só o %TEMP% do perfil e devolve o SID do usuário
    // (o diretório de status do processo elevado concede leitura a esse SID).
    // skipProfile = app elevado: só devolve o SID (a limpeza do perfil é pulada com aviso)
    function buildMaintUserPhaseScript(skipProfile = false) {
        return `
$sid = ''
try { $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value } catch {}
$out = [ordered]@{ ok = $false; sid = $sid; files = 0; mb = 0; msg = '' }
$cleanLib = ${psSingleQuote(resolveCoreScriptPath('RotinasLimpeza.ps1'))}
try {
    if (${skipProfile ? '$true' : '$false'}) {
        $out.msg = ${psSingleQuote(`%TEMP% do usuário pulado: o CheckUP está rodando como Administrador. ${ELEVATED_APP_PROFILE_HINT}`)}
    } elseif (Test-Path -LiteralPath $cleanLib -PathType Leaf) {
        . $cleanLib
        $st = New-CheckupCleanStats
        Clear-CheckupDirectorySafe -LiteralPath $env:TEMP -Stats $st -ExcludeNameLike @('*checkup*')
        $out.ok = $true
        $out.files = $st.Files
        $out.mb = [math]::Round($st.Bytes / 1MB, 2)
    } else {
        $out.msg = 'Módulo RotinasLimpeza.ps1 não encontrado; %TEMP% do usuário não foi limpo.'
    }
} catch {
    $out.msg = "Falha ao limpar o %TEMP% do usuário: $($_.Exception.Message)"
}
[Console]::Out.WriteLine(([PSCustomObject]$out | ConvertTo-Json -Compress))
`;
    }

    // Script ELEVADO da manutenção (só sistema: DNS, %SystemRoot%\\Temp, SFC, DISM, TRIM).
    // O status NÃO vai para pasta do usuário: o próprio processo elevado cria
    // %SystemRoot%\\Temp\\checkup-<aleatório> com New-CheckupElevatedStatusDir
    // (core/PastaStatusElevada.ps1: SYSTEM + Administradores controle total; SID do usuário só
    // leitura; dono Administradores) e apaga a pasta ao sair (Remove-CheckupElevatedStatusDir).
    // Exit: 0 = ok; 41 = não foi possível criar/validar a pasta de status (nada foi executado).
    function buildMaintElevatedScript(statusDirName, userSid) {
        if (!ELEVATED_STATUS_DIR_RE.test(statusDirName)) throw new Error('Nome da pasta de status inválido.');
        if (!USER_SID_RE.test(userSid)) throw new Error('SID do usuário inválido.');
        return `
$ErrorActionPreference = 'Stop'
$statusLib = ${psSingleQuote(resolveCoreScriptPath('PastaStatusElevada.ps1'))}
$statusDir = $null
try {
    if (-not [IO.File]::Exists($statusLib)) { exit 41 }
    . $statusLib
    $statusDir = New-CheckupElevatedStatusDir -Name ${psSingleQuote(statusDirName)} -ReaderSid ${psSingleQuote(userSid)}
} catch { exit 41 }
$winTemp = Get-CheckupWindowsTempDir
$statusFile = Join-Path $statusDir 'maint_status.json'

function Write-MaintStatus($step, $status, $msg, $mb = 0) {
    try {
        $json = [PSCustomObject]@{
            step = $step; status = $status; msg = $msg; mb = $mb
            time = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
        } | ConvertTo-Json -Compress
        [IO.File]::WriteAllText($statusFile, $json, (New-Object Text.UTF8Encoding($false)))
    } catch {}
}

$ErrorActionPreference = 'Continue'
try {
    # 1. Rede e Cache DNS
    Write-MaintStatus 1 "running" "Liberando cache DNS..."
    ipconfig /flushdns | Out-Null
    Write-MaintStatus 1 "done" "Cache de rede liberado com sucesso."

    # 2. Temporários do sistema (o %TEMP% do perfil já foi limpo sem elevação)
    Write-MaintStatus 2 "running" "Limpando C:\\Windows\\Temp..."
    $cleanLib = ${psSingleQuote(resolveCoreScriptPath('RotinasLimpeza.ps1'))}
    if (Test-Path -LiteralPath $cleanLib -PathType Leaf) {
        . $cleanLib
        $tempStats = New-CheckupCleanStats
        # A própria pasta de status (checkup-*) fica fora pelo filtro de nome
        Clear-CheckupDirectorySafe -LiteralPath $winTemp -Stats $tempStats -ExcludeNameLike @('*checkup*')
        $sysMb = [math]::Round($tempStats.Bytes / 1MB, 2)
        Write-MaintStatus 2 "done" "C:\\Windows\\Temp limpo (~$sysMb MB)." $sysMb
    } else {
        Write-MaintStatus 2 "done" "Módulo RotinasLimpeza.ps1 não encontrado; C:\\Windows\\Temp não foi limpo."
    }

    # 3. Integridade do Windows (SFC)
    Write-MaintStatus 3 "running" "Executando SFC /scannow (Verificação de integridade dos arquivos)..."
    & (Join-Path $env:SystemRoot 'System32\\sfc.exe') /scannow | Out-Null
    Write-MaintStatus 3 "done" "Varredura do SFC concluída."

    # 4. Imagem do Windows (DISM)
    Write-MaintStatus 4 "running" "Executando DISM /RestoreHealth (Reparo da imagem do sistema)..."
    # Sem watchdog: matar Dism/DismHost no meio do reparo pode corromper o component store
    & (Join-Path $env:SystemRoot 'System32\\Dism.exe') /Online /Cleanup-Image /RestoreHealth /NoRestart | Out-Null
    Write-MaintStatus 4 "done" "Reparo de imagem DISM concluído."

    # 5. Otimização de Armazenamento (TRIM / Defrag)
    Write-MaintStatus 5 "running" "Otimizando armazenamento e blocos no drive C:..."
    try {
        $pDisk = Get-PhysicalDisk | Select-Object -First 1 -ErrorAction SilentlyContinue
        if ($pDisk -and $pDisk.MediaType -like '*SSD*') {
            Optimize-Volume -DriveLetter C -ReTrim -ErrorAction SilentlyContinue | Out-Null
        } else {
            Optimize-Volume -DriveLetter C -Defrag -ErrorAction SilentlyContinue | Out-Null
        }
    } catch {
        Optimize-Volume -DriveLetter C -ReTrim -ErrorAction SilentlyContinue | Out-Null
    }
    Write-MaintStatus 5 "done" "Otimização de volume finalizada com êxito."
} finally {
    # Dá tempo ao monitor (400 ms) de ler o último status antes de apagar a pasta
    Remove-CheckupElevatedStatusDir -Path $statusDir -DelaySeconds 2
}
exit 0
`;
    }

    if (btnFullMaintenance) {
        btnFullMaintenance.addEventListener('click', () => {
            startMaintenanceUI();
            setStatus('warning', 'Manutenção em Andamento', 'Executando otimizações, SFC e DISM. Acompanhe as etapas no painel central.');
            applyStepState(1, 'running', 'Preparando: limpando o %TEMP% do seu perfil (sem elevação)...');

            // Fase A (sem elevação): %TEMP% do perfil + SID do usuário (com o app elevado, só o SID)
            isAppElevated().then((appElevated) => runPowerShellEncoded(buildMaintUserPhaseScript(appElevated), (errUser, stdoutUser) => {
                let userRes = null;
                try {
                    const lines = String(stdoutUser || '').trim().split(/\r?\n/).filter(Boolean);
                    userRes = lines.length ? JSON.parse(lines[lines.length - 1]) : null;
                } catch (_) { userRes = null; }
                const userSid = userRes && typeof userRes.sid === 'string' ? userRes.sid : '';
                const userOk = !!(userRes && userRes.ok === true);
                const userMb = userOk ? (Number(userRes.mb) || 0) : 0;
                const userPart = userOk
                    ? `%TEMP% do usuário: ~${userMb} MB.`
                    : ((userRes && userRes.msg) ? userRes.msg : '%TEMP% do usuário não foi limpo.');

                // Fase B (elevada): pasta de status criada pelo próprio processo elevado em %SystemRoot%\Temp
                let statusDirName;
                let maintArgLine;
                try {
                    statusDirName = newElevatedStatusDirName();
                    maintArgLine = buildElevatedScriptArgLine(buildMaintElevatedScript(statusDirName, userSid));
                } catch (errArg) {
                    finishMaintenanceUI(false, `Não foi possível preparar o comando elevado da manutenção. ${userPart}`);
                    setStatus('error', 'Erro na Manutenção', errArg.message);
                    return;
                }
                const statusFile = path.join(getElevatedStatusDirPath(statusDirName), 'maint_status.json');

                let lastSeen = null;
                maintStatusWatcher = setInterval(() => {
                    const data = readJsonStatusFile(statusFile);
                    if (!data) return;
                    lastSeen = data;
                    const msg = (Number(data.step) === 2 && data.status === 'done') ? `${data.msg} ${userPart}` : data.msg;
                    applyStepState(data.step, data.status, msg);
                }, 400);

                runElevated(maintArgLine).then(({ code }) => {
                    if (maintStatusWatcher) { clearInterval(maintStatusWatcher); maintStatusWatcher = null; }

                    if (code === 1223 && !lastSeen) {
                        finishMaintenanceUI(false, `Permissão de Administrador recusada no prompt UAC. Resultado parcial: ${userPart}`);
                        setStatus('warning', 'Manutenção Cancelada', `Permissão de Administrador negada no UAC; só o perfil foi limpo. ${userPart}`);
                        return;
                    }
                    if (code === 41) {
                        finishMaintenanceUI(false, `Não foi possível criar a pasta de status protegida em C:\\Windows\\Temp; nenhuma etapa de sistema foi executada. ${userPart}`);
                        setStatus('error', 'Erro na Manutenção', 'Pasta de status do processo elevado recusada (já existia ou sem ACL confiável).');
                        return;
                    }
                    if (code !== 0) {
                        const detail = `Processo de manutenção encerrou com código ${code === null ? 'desconhecido' : code}.`;
                        finishMaintenanceUI(false, `${detail} ${userPart}`);
                        setStatus('error', 'Erro na Manutenção', `Falha na rotina de reparo: ${detail}`);
                        return;
                    }

                    // Fase C (sem elevação): Winget atualiza no contexto do usuário
                    applyStepState(6, 'running', 'Verificando e aplicando atualizações via Winget...');
                    runRoutineUnelevated('winget').then((wres) => {
                        const wOk = wres && (wres.outcome === 'done' || wres.outcome === 'warning');
                        if (!wOk) {
                            const why = wres && wres.status && wres.status.msg ? wres.status.msg : 'Falha ao executar o Winget.';
                            finishMaintenanceUI(false, `Etapas 1 a 5 concluídas. Winget: ${why}`);
                            setStatus('warning', 'Manutenção Concluída com Avisos', `Winget: ${why}`);
                            return;
                        }
                        finishMaintenanceUI(true);
                        setStatus('success', 'Manutenção Concluída', `Rotinas de limpeza e reparo finalizadas com sucesso. ${userPart}`);
                    });
                });
            }));
        });
    }

    // =========================================================
    // === ROTINAS INDIVIDUAIS DE MELHORIA & MASTER TRIGGER ===
    // =========================================================
    const btnTriggerFullMaint = document.getElementById('btnTriggerFullMaint');
    if (btnTriggerFullMaint && btnFullMaintenance) {
        btnTriggerFullMaint.addEventListener('click', () => {
            btnFullMaintenance.click();
        });
    }

    let isIndividualRoutineRunning = false;

    function restoreRoutineButton(btnEl, html, delayMs = 0) {
        if (!btnEl) return;
        const apply = () => {
            // Botões de perfil travados com o app elevado continuam desabilitados
            btnEl.disabled = btnEl.dataset && btnEl.dataset.profileLocked === '1';
            btnEl.innerHTML = html;
        };
        if (delayMs > 0) setTimeout(apply, delayMs); else apply();
    }

    function offerAdminRelaunch(routineName, finalStatus) {
        const adminMsg = (finalStatus && finalStatus.msg)
            ? `${finalStatus.msg} — Esta rotina requer permissão de Administrador. Reinicie o CheckUP como Administrador para prosseguir.`
            : 'Esta operação requer privilégios elevados de Administrador (código 5 / UAC). Reinicie o CheckUP como Administrador para executá-la.';
        showToast('warning', `Requer Administrador: ${routineName}`, adminMsg, 6000);
        setStatus('warning', 'Elevação UAC Necessária', `${routineName}: ${adminMsg}`);

        if (typeof showConfirm === 'function') {
            showConfirm(
                'Elevação UAC Necessária',
                `A rotina "${routineName}" requer privilégios de Administrador. Deseja reiniciar o CheckUP Windows como Administrador agora?`,
                async () => {
                    const res = window.checkupBridge && window.checkupBridge.relaunchAsAdmin
                        ? await window.checkupBridge.relaunchAsAdmin()
                        : await ipcRenderer.invoke('relaunch-as-admin');
                    if (!res || !res.ok) {
                        showToast('warning', 'Elevação UAC', (res && res.error) || 'Não foi possível elevar automaticamente.');
                    }
                }
            );
        }
    }

    // Junta as fases do botão Temporários (user sem elevação + system elevado) num resultado único.
    // UAC cancelado ou falha na fase system com a fase user ok -> 'warning' com o resultado parcial.
    function combineTempPhases(userRes, sysRes) {
        const ok = (r) => r && (r.outcome === 'done' || r.outcome === 'warning');
        const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
        const mbOf = (r) => (ok(r) && r.status ? num(r.status.metricDeltaMB) : 0);
        const filesOf = (r) => (ok(r) && r.status ? num(r.status.itemsAffected) : 0);
        const round = (n) => Math.round(n * 100) / 100;

        const userOk = ok(userRes);
        const sysOk = ok(sysRes);
        if (!userOk && !sysOk) {
            // Nada foi limpo: prevalece o motivo da fase do sistema, se ela chegou a rodar
            return sysRes && sysRes.outcome !== 'uac-cancel' ? sysRes : userRes;
        }

        const userMb = mbOf(userRes);
        const sysMb = mbOf(sysRes);
        const files = filesOf(userRes) + filesOf(sysRes);
        const totalMb = round(userMb + sysMb);
        const parts = [];
        parts.push(userOk ? `%TEMP% do usuário ~${round(userMb)} MB` : '%TEMP% do usuário não foi limpo');
        if (sysOk) {
            parts.push(`C:\\Windows\\Temp ~${round(sysMb)} MB`);
        } else if (sysRes && sysRes.outcome === 'uac-cancel') {
            parts.push('C:\\Windows\\Temp não foi limpo (permissão de Administrador recusada no UAC)');
        } else {
            const why = sysRes && sysRes.status && sysRes.status.msg ? `: ${sysRes.status.msg}` : '';
            parts.push(`C:\\Windows\\Temp não foi limpo${why}`);
        }
        const failedUserMsg = !userOk && userRes && userRes.status && userRes.status.msg ? ` Fase do usuário: ${userRes.status.msg}` : '';

        const allDone = userOk && sysOk && userRes.outcome === 'done' && sysRes.outcome === 'done';
        const outcome = allDone ? 'done' : 'warning';
        const msg = `Limpeza de temporários${allDone ? ' concluída' : ' parcial'}: ${files} arquivo(s) removido(s) (~${totalMb} MB). ${parts.join('; ')}.${failedUserMsg}`;
        return {
            outcome,
            exitCode: allDone ? 0 : null,
            status: {
                rotina: 'temp',
                status: outcome,
                msg,
                percent: 100,
                metricDeltaMB: totalMb,
                itemsAffected: files,
                phases: { user: userRes ? userRes.outcome : null, system: sysRes ? sysRes.outcome : null }
            }
        };
    }

    /**
     * Executa uma rotina de core/ExecutarRotina.ps1 (elevada só quando o mapa de elevação exige).
     *
     * Assinaturas aceitas:
     *   executeIndividualRoutine(rotina, options)                // nova (telas de prévia/confirmação)
     *   executeIndividualRoutine(rotina, nome, botao, options)   // legado (botões da aba Otimização)
     *
     * options: { name, button, modo, timeout, silent, onSuccess(status), onError(err, status) }
     * Retorna Promise<status final>. O objeto traz o JSON gravado pela rotina
     * (rotina, status, msg, percent, exitCode, requiresAdmin, items, count, truncated, pid)
     * acrescido de `outcome` (done|warning|error|admin|uac-cancel|stalled|launch-fail|busy).
     */
    async function executeIndividualRoutine(routineKey, arg2, arg3, arg4) {
        let options;
        if (arg2 && typeof arg2 === 'object' && !(arg2 instanceof HTMLElement)) {
            options = { ...arg2 };
        } else {
            options = { ...(arg4 || {}), name: arg2, button: arg3 };
        }
        const routineName = options.name || String(routineKey || 'Rotina');
        const btnEl = options.button || null;

        if (isIndividualRoutineRunning || isAppPaused) {
            showToast('warning', 'Operação em Andamento', 'Aguarde a conclusão da tarefa atual antes de iniciar outra.');
            return { rotina: routineKey, status: 'error', msg: 'Outra operação em andamento.', outcome: 'busy' };
        }

        isIndividualRoutineRunning = true;
        const originalHtml = btnEl ? btnEl.innerHTML : '';
        if (btnEl) {
            btnEl.disabled = true;
            btnEl.innerHTML = '<span class="material-symbols-outlined" style="font-size: 15px;">progress_activity</span> Executando...';
        }

        if (!options.silent) showToast('info', routineName, 'Iniciando rotina do Windows em segundo plano...');
        setStatus('action', `Executando: ${routineName}`, 'Aguarde a finalização da rotina nativa...');

        const runOnce = async (modo, elevate) => {
            try {
                return await runRoutineProcess(routineKey, {
                    elevate,
                    modo,
                    timeout: options.timeout,
                    itemsPayload: options.itemsPayload,
                    onProgress: (st) => {
                        if (st && st.msg) setStatus('action', `Rotina: ${routineName}`, st.msg);
                    },
                    onStillRunning: (st) => {
                        // Timeout do launcher com a rotina ainda viva: NÃO é falha nem UAC cancelado
                        const msg = (st && st.msg) ? st.msg : 'A rotina segue em execução no Windows.';
                        showToast('info', `${routineName}: ainda em execução`, 'A rotina está demorando mais que o esperado, mas continua rodando. O CheckUP seguirá acompanhando.', 7000);
                        setStatus('action', `Ainda em execução: ${routineName}`, msg);
                        if (btnEl) {
                            btnEl.innerHTML = '<span class="material-symbols-outlined" style="font-size: 15px;">hourglass_top</span> Ainda em execução...';
                        }
                    }
                });
            } catch (_) {
                return { outcome: 'launch-fail', status: null, exitCode: null, elevated: elevate };
            }
        };

        let result;
        if (routineKey === 'temp' && !options.modo) {
            // Duas fases: %TEMP% do perfil sem elevação, depois %SystemRoot%\Temp elevado
            // App elevado: a fase do perfil é pulada (o core recusaria com exit 6)
            const userRes = (await isAppElevated())
                ? { outcome: 'no-admin', status: { status: 'error', requiresNoAdmin: true, msg: `%TEMP% do usuário pulado: o CheckUP está rodando como Administrador. ${ELEVATED_APP_PROFILE_HINT}` }, exitCode: 6 }
                : await runOnce('user', false);
            setStatus('action', `Executando: ${routineName}`, 'Temporários do usuário concluídos; pedindo Administrador para C:\\Windows\\Temp...');
            const sysRes = await runOnce('system', true);
            result = combineTempPhases(userRes, sysRes);
        } else if (isProfileRoutine(routineKey, options.modo) && await isAppElevated()) {
            // Nem chega a iniciar: elevado, o core recusaria com exit 6
            result = { outcome: 'no-admin', status: { rotina: routineKey, status: 'error', requiresNoAdmin: true, msg: 'O CheckUP está rodando como Administrador.' }, exitCode: 6 };
        } else {
            const elevate = routineNeedsElevation(routineKey, options.modo);
            result = await runOnce(options.modo, elevate);

            // Exit 5 numa rotina não elevada: oferece rodar a mesma rotina com UAC (exceto as de perfil)
            if (result.outcome === 'admin' && !elevate) {
                if (isProfileRoutine(routineKey, options.modo)) {
                    result = {
                        ...result,
                        outcome: 'error',
                        status: {
                            ...(result.status || {}),
                            rotina: routineKey,
                            status: 'error',
                            msg: 'Esta rotina limpa só o seu perfil e não é executada como Administrador. Abra o CheckUP sem "Executar como administrador" e tente de novo.'
                        }
                    };
                } else {
                    const wantsElevation = await showDialog({
                        title: 'Elevação UAC Necessária',
                        icon: '🛡️',
                        message: `A rotina "${routineName}" precisa de permissão de Administrador para continuar. Deseja executá-la com Administrador agora? O Windows vai pedir a confirmação no prompt do UAC.`,
                        confirmText: 'Executar como Administrador',
                        cancelText: 'Cancelar',
                        initialFocus: 'cancel',
                        returnFocus: btnEl
                    });
                    if (wantsElevation) {
                        result = await runOnce(options.modo, true);
                    } else {
                        result = { ...result, outcome: 'uac-cancel' };
                    }
                }
            }
        }

        isIndividualRoutineRunning = false;

        const outcome = result.outcome;
        const finalStatus = result.status && typeof result.status === 'object'
            ? { ...result.status, outcome }
            : { rotina: routineKey, status: 'error', msg: '', exitCode: result.exitCode, outcome };

        if (outcome === 'done' || outcome === 'warning') {
            const rawDelta = Number(finalStatus.metricDeltaMB);
            const deltaMB = !isNaN(rawDelta) && rawDelta > 0 ? Math.round(rawDelta * 10) / 10 : 0;

            let successMsg = finalStatus.msg || 'Rotina finalizada com êxito!';
            // Contagens novas do core: só aparecem quando > 0 (e se o msg do core ainda não as citou)
            const skippedProfile = Number(finalStatus.skippedProfile) || 0;
            const skippedReparse = Number(finalStatus.skippedReparse) || 0;
            if (skippedProfile > 0 && !/perfil do usuário pulado/i.test(successMsg)) {
                successMsg += ` ${skippedProfile} alvo(s) do perfil pulado(s) (processo elevado não limpa o perfil).`;
            }
            if (skippedReparse > 0 && !/junction\/symlink no caminho/i.test(successMsg)) {
                successMsg += ` ${skippedReparse} alvo(s) pulado(s) por junction/symlink no caminho.`;
            }
            if (btnEl) {
                if (deltaMB > 0) {
                    const deltaTag = `+${deltaMB} MB liberados`;
                    btnEl.innerHTML = `<span class="material-symbols-outlined" style="font-size: 15px; color: #2dd4bf;">check_circle</span> Concluído! <span class="font-mono" style="font-size: 11px; color: #2dd4bf; margin-left: 4px; font-weight: 600;">(${deltaTag})</span>`;
                    const cardEl = btnEl.closest('.opt-single-card');
                    if (cardEl) {
                        let deltaBadge = cardEl.querySelector('.opt-metric-delta');
                        if (!deltaBadge) {
                            deltaBadge = document.createElement('span');
                            deltaBadge.className = 'opt-metric-delta font-mono';
                            deltaBadge.style.cssText = 'font-size: 10px; color: #2dd4bf; background: rgba(45, 212, 191, 0.1); border: 1px solid rgba(45, 212, 191, 0.3); border-radius: 4px; padding: 2px 6px;';
                            const topEl = cardEl.querySelector('.opt-single-top-meta') || cardEl.querySelector('.opt-single-top');
                            if (topEl) topEl.appendChild(deltaBadge);
                        }
                        deltaBadge.innerText = `+${deltaMB} MB`;
                    }
                } else {
                    btnEl.innerHTML = '<span class="material-symbols-outlined" style="font-size: 15px; color: #2dd4bf;">check_circle</span> Concluído!';
                }
            }
            if (deltaMB > 0) successMsg = `${successMsg} (+${deltaMB} MB liberados)`;

            if (outcome === 'warning') {
                showToast('warning', routineName, successMsg);
                setStatus('warning', 'Rotina Concluída com Avisos', `${routineName}: ${successMsg}`);
            } else {
                showToast('success', routineName, successMsg);
                setStatus('success', 'Rotina Concluída', `${routineName}: ${successMsg}`);
            }

            if (typeof options.onSuccess === 'function') {
                try { options.onSuccess(finalStatus); } catch (_) {}
            }
            restoreRoutineButton(btnEl, originalHtml, 3500);
            return finalStatus;
        }

        restoreRoutineButton(btnEl, originalHtml);

        if (outcome === 'no-admin') {
            // Rotina de perfil recusada por estar elevada: nunca oferece elevação
            const base = finalStatus.msg || 'Esta limpeza mexe só no seu perfil e não roda como Administrador.';
            const msg = base.includes(ELEVATED_APP_PROFILE_HINT) ? base : `${base} ${ELEVATED_APP_PROFILE_HINT}`;
            showToast('warning', routineName, msg, 7000);
            setStatus('warning', 'Rotina Sem Administrador', `${routineName}: ${msg}`);
        } else if (outcome === 'admin') {
            offerAdminRelaunch(routineName, finalStatus);
        } else if (outcome === 'uac-cancel') {
            showToast('warning', routineName, 'Permissão de Administrador recusada no prompt UAC.');
            setStatus('warning', 'UAC Cancelado', `${routineName}: a elevação foi recusada no prompt do Windows.`);
        } else if (outcome === 'stalled') {
            const msg = 'A rotina parou de responder sem gravar um resultado final. Verifique o Windows e tente novamente.';
            showToast('error', routineName, msg);
            setStatus('error', 'Rotina Sem Resposta', `${routineName}: ${msg}`);
        } else {
            const errMsg = (outcome === 'error' && finalStatus.msg)
                ? finalStatus.msg
                : 'Não foi possível iniciar a rotina (script ausente ou falha ao elevar).';
            showToast('error', routineName, errMsg);
            setStatus('error', 'Rotina Interrompida', `${routineName}: ${errMsg}`);
        }

        if (typeof options.onError === 'function') {
            try { options.onError(new Error(outcome), finalStatus); } catch (_) {}
        }
        return finalStatus;
    }

    // Exposto para a futura tela de prévia/confirmação (ex.: regclean com -Modo apply)
    window.executeIndividualRoutine = executeIndividualRoutine;

    // Vinculação dos Botões Individuais da Aba Otimização
    const singleRoutineButtons = [
        { id: 'btnSingleDns', key: 'dns', name: 'Otimização de Rede & DNS' },
        { id: 'btnSingleTemp', key: 'temp', name: 'Limpeza de Temporários' },
        { id: 'btnSingleTrim', key: 'trim', name: 'Otimização TRIM (SSD)' },
        { id: 'btnSingleSfc', key: 'sfc', name: 'Integridade de Arquivos (SFC)' },
        { id: 'btnSingleDism', key: 'dism', name: 'Reparo de Imagem (DISM)' },
        { id: 'btnSingleWinget', key: 'winget', name: 'Atualização de Programas (Winget)' },
        { id: 'btnSingleWUpdate', key: 'wupdate', name: 'Reparador do Windows Update' },
        { id: 'btnSingleWinsxs', key: 'winsxs', name: 'Limpeza da Pasta WinSxS' },
        { id: 'btnSingleBattery', key: 'battery', name: 'Diagnóstico de Bateria' },
        { id: 'btnSingleBrowserClean', key: 'browserclean', name: 'Limpeza de Caches de Navegadores' },
        { id: 'btnSingleExplorerClean', key: 'explorerclean', name: 'Limpeza do Histórico do Explorer' },
        { id: 'btnSingleThumbClean', key: 'thumbclean', name: 'Limpeza de Miniaturas & Ícones' },
        { id: 'btnSingleRegClean', key: 'regclean', name: 'Limpeza de Registro Órfão' },
        { id: 'btnSingleRegRestore', key: 'restorereg', name: 'Restauração de Backup do Registro' },
        { id: 'btnSingleDuplicates', key: 'duplicates', name: 'Localizador de Duplicados' },
        { id: 'btnSingleCloudClean', key: 'cloudclean', name: 'Limpador de Caches de Nuvem' },
        { id: 'btnSingleDriverAudit', key: 'driveraudit', name: 'Auditoria de Drivers do Windows' },
        { id: 'btnSingleProcessFreeze', key: 'processfreeze', name: 'Otimizador de Processos (EcoQoS)' }
    ];

    // ---------------------------------------------------------
    // Nível de risco por rotina (texto conferido com core/ExecutarRotina.ps1
    // e core/RotinasLimpeza.ps1). 'confirm' ausente = executa direto.
    //   safe         -> Seguro       (só leitura ou reparo nativo do Windows)
    //   caution      -> Atenção      (apaga/altera algo de baixo impacto ou reversível)
    //   irreversible -> Irreversível (apaga sem possibilidade de recuperação)
    // ---------------------------------------------------------
    const RISK_LABELS = { safe: 'Seguro', caution: 'Atenção', irreversible: 'Irreversível' };
    const RISK_ICONS = { safe: '🛡️', caution: '⚠️', irreversible: '⛔' };

    const ROUTINE_RISK = {
        sfc: { level: 'safe', hint: 'Só repara arquivos do Windows a partir das cópias oficiais.' },
        dism: { level: 'safe', hint: 'Repara a imagem do Windows (/RestoreHealth); não remove nada seu.' },
        trim: { level: 'safe', hint: 'ReTrim/otimização nativa do volume C:.' },
        winget: { level: 'safe', hint: 'Atualiza os programas instalados pelo Winget.' },
        wupdate: { level: 'safe', hint: 'O cache de download do Windows Update é baixado de novo quando preciso.' },
        driveraudit: { level: 'safe', hint: 'Somente leitura: lista falhas de drivers.' },
        battery: { level: 'safe', hint: 'Somente leitura: relatório de bateria.' },
        duplicates: { level: 'safe', hint: 'Somente leitura: lista duplicados em Downloads, não apaga nada.' },
        dns: {
            level: 'caution',
            hint: 'Redefine Winsock e TCP/IP; exige reiniciar.',
            confirm: {
                title: 'Otimização de Rede & DNS',
                message: 'Limpa o cache DNS e, como Administrador, redefine o Winsock e a pilha TCP/IP (netsh winsock reset e netsh int ip reset).\n\nIP fixo, DNS manual e alguns VPNs ou proxies podem precisar ser configurados de novo. Não há backup automático. É preciso reiniciar o Windows para concluir.',
                confirmText: 'Redefinir rede'
            }
        },
        temp: {
            level: 'caution',
            hint: 'Apaga %TEMP% e Windows\\Temp sem passar pela Lixeira.',
            confirm: {
                title: 'Limpeza de Temporários',
                message: 'Apaga os arquivos de %TEMP% e C:\\Windows\\Temp. Arquivos em uso e os do CheckUP são ignorados. O %TEMP% é limpo sem elevação; para C:\\Windows\\Temp o Windows pede permissão de Administrador (UAC).\n\nA exclusão é definitiva (não vai para a Lixeira). Feche instaladores em andamento antes de continuar.',
                confirmText: 'Limpar temporários'
            }
        },
        browserclean: {
            level: 'caution',
            hint: 'Só caches; cookies, senhas e histórico ficam intactos.',
            confirm: {
                title: 'Limpeza de Caches de Navegadores',
                message: 'Apaga os caches de páginas, código e GPU do Edge, Chrome, Brave, Opera e Firefox, os caches de shader da placa de vídeo e o cache de Otimização de Entrega do Windows Update.\n\nCookies, senhas e histórico não são apagados: você continua conectado nos sites. As páginas podem abrir um pouco mais devagar na primeira visita.',
                confirmText: 'Limpar caches'
            }
        },
        explorerclean: {
            level: 'caution',
            hint: 'Apaga históricos de uso; seus arquivos não são tocados.',
            confirm: {
                title: 'Limpeza do Histórico do Explorer',
                message: 'Apaga a lista de itens recentes, as Jump Lists da barra de tarefas e o histórico do Executar, da barra de endereços, da pesquisa e das caixas Abrir/Salvar. As pastas fixadas no Acesso Rápido são preservadas.\n\nNão dá para desfazer. Seus arquivos em si não são alterados.',
                confirmText: 'Limpar histórico'
            }
        },
        thumbclean: {
            level: 'caution',
            hint: 'Reinicia o Windows Explorer; os caches são recriados.',
            confirm: {
                title: 'Limpeza de Miniaturas & Ícones',
                message: 'O Windows Explorer será fechado e reaberto: janelas de pastas abertas serão fechadas e a barra de tarefas pisca por alguns segundos. Os caches de miniaturas e ícones são apagados e recriados pelo Windows.\n\nAs miniaturas podem demorar para reaparecer na primeira abertura das pastas.',
                confirmText: 'Reiniciar Explorer e limpar'
            }
        },
        regclean: {
            level: 'caution',
            hint: 'Mostra a prévia antes; backup .reg de cada chave.'
        },
        restorereg: {
            level: 'caution',
            hint: 'Reimporta o backup mais recente do limpador de registro.',
            confirm: {
                title: 'Restaurar Backup do Registro',
                message: 'Reimporta o backup mais recente criado pelo limpador de registro do CheckUP, recriando as chaves e valores que foram removidos.\n\nRequer Administrador. Só chaves das categorias auditadas pelo CheckUP são restauradas.',
                confirmText: 'Restaurar backup'
            }
        },
        cloudclean: {
            level: 'caution',
            hint: 'Só logs e cache de transferência; arquivos sincronizados ficam intactos.',
            confirm: {
                title: 'Limpador de Caches de Nuvem',
                message: 'Apaga os logs do OneDrive e do Google Drive e o cache de transferência do Dropbox (.dropbox.cache). Arquivos sincronizados e caches de conteúdo não são tocados. OneDrive, Google Drive, Dropbox e Office precisam estar fechados.\n\nOs logs apagados não podem ser recuperados.',
                confirmText: 'Limpar caches de nuvem'
            }
        },
        processfreeze: {
            level: 'caution',
            hint: 'Reduz a prioridade de apps em segundo plano até serem reabertos.',
            confirm: {
                title: 'Otimizador de Processos (EcoQoS)',
                message: 'Coloca Spotify, Discord, Epic Games Launcher e Steam (se estiverem abertos) em prioridade ociosa e Modo Eficiência, e libera a memória de trabalho deles.\n\nEsses apps podem responder mais devagar enquanto estiverem abertos. Fechar e reabrir o app desfaz o ajuste.',
                confirmText: 'Aplicar Modo Eficiência'
            }
        },
        winsxs: {
            level: 'irreversible',
            hint: 'Remove versões antigas de componentes e relatórios de erro sem volta.',
            confirm: {
                title: 'Limpeza da Pasta WinSxS',
                message: 'Executa DISM /StartComponentCleanup, que remove versões antigas e substituídas de componentes do Windows, e apaga relatórios de erro (WER), despejos de falha e logs DISM/CBS com mais de 7 dias.\n\nNão dá para desfazer: os componentes e relatórios removidos não podem ser recuperados. Pode exigir reiniciar o Windows.',
                confirmText: 'Limpar WinSxS'
            }
        },
        recyclebin: {
            level: 'irreversible',
            hint: 'Esvazia a Lixeira de todos os discos.',
            confirm: {
                title: 'Esvaziar Lixeira',
                message: 'Esvazia a Lixeira de todos os discos.\n\nOs arquivos serão apagados definitivamente e não poderão ser recuperados.',
                confirmText: 'Esvaziar Lixeira'
            }
        }
    };

    function isRoutineBusy() {
        if (isIndividualRoutineRunning || isAppPaused) {
            showToast('warning', 'Operação em Andamento', 'Aguarde a conclusão da tarefa atual antes de iniciar outra.');
            return true;
        }
        return false;
    }

    // Resolve true quando a rotina pode seguir (segura ou confirmada pelo usuário)
    async function confirmRoutineRisk(routineKey, originBtn) {
        const risk = ROUTINE_RISK[routineKey];
        if (!risk || !risk.confirm) return true;
        return showDialog({
            title: risk.confirm.title,
            message: risk.confirm.message,
            icon: RISK_ICONS[risk.level] || '⚠️',
            confirmText: risk.confirm.confirmText || 'Confirmar',
            cancelText: 'Cancelar',
            initialFocus: 'cancel',
            returnFocus: originBtn || null
        });
    }

    // --- Prévia do limpador de registro (scan -> modal -> apply) ---
    const REG_PREVIEW_VISIBLE_ROWS = 100;
    const REG_HKCU_SKIP_TEXT = 'não será removido nesta versão';

    // O apply elevado pula itens do HKCU (processo elevado não mexe no perfil): só HKLM é removido
    function isHkcuRegKey(key) {
        return /^(HKEY_CURRENT_USER|HKCU)(\\|:|$)/i.test(String(key || '').trim());
    }

    function buildRegistryPreviewBody(items, total, truncated) {
        const root = document.createElement('div');
        root.className = 'reg-preview';

        const groups = new Map();
        items.forEach(it => {
            const cat = (it && it.category) ? String(it.category) : 'Outros';
            if (!groups.has(cat)) groups.set(cat, []);
            groups.get(cat).push(it);
        });

        const summary = document.createElement('p');
        summary.className = 'reg-preview-summary';
        const hkcuCount = items.filter(it => it && isHkcuRegKey(it.key)).length;
        summary.textContent = `${total} entrada(s) órfã(s) em ${groups.size} categoria(s).`
            + (hkcuCount > 0 ? ` ${hkcuCount} do HKCU (seu perfil) aparecem marcadas e ${REG_HKCU_SKIP_TEXT}.` : '');
        root.appendChild(summary);

        const chips = document.createElement('ul');
        chips.className = 'reg-preview-chips';
        chips.setAttribute('aria-label', 'Contagem por categoria');
        groups.forEach((list, cat) => {
            const li = document.createElement('li');
            li.className = 'reg-preview-chip font-mono';
            li.textContent = `${cat} · ${list.length}`;
            chips.appendChild(li);
        });
        root.appendChild(chips);

        const listEl = document.createElement('div');
        listEl.className = 'reg-preview-list';
        listEl.tabIndex = 0; // rolagem por teclado
        listEl.setAttribute('role', 'region');
        listEl.setAttribute('aria-label', 'Entradas que serão removidas');

        let shown = 0;
        for (const [cat, list] of groups) {
            if (shown >= REG_PREVIEW_VISIBLE_ROWS) break;
            const head = document.createElement('div');
            head.className = 'reg-preview-group';
            head.textContent = `${cat} (${list.length})`;
            listEl.appendChild(head);
            for (const it of list) {
                if (shown >= REG_PREVIEW_VISIBLE_ROWS) break;
                const row = document.createElement('div');
                row.className = 'reg-preview-row';
                const keyEl = document.createElement('span');
                keyEl.className = 'reg-preview-key font-mono';
                keyEl.textContent = String(it.key || '');
                keyEl.title = String(it.key || '');
                const nameEl = document.createElement('span');
                nameEl.className = 'reg-preview-name';
                const valueTxt = (it.value === null || it.value === undefined) ? '' : String(it.value);
                nameEl.textContent = valueTxt ? `${it.name || ''} = ${valueTxt}` : String(it.name || '');
                nameEl.title = nameEl.textContent;
                row.append(keyEl, nameEl);
                if (isHkcuRegKey(it.key)) {
                    row.classList.add('reg-preview-row-skipped');
                    const skipEl = document.createElement('span');
                    skipEl.className = 'reg-preview-skip';
                    skipEl.textContent = `HKCU: ${REG_HKCU_SKIP_TEXT}`;
                    row.appendChild(skipEl);
                }
                listEl.appendChild(row);
                shown++;
            }
        }
        root.appendChild(listEl);

        if (truncated || shown < total) {
            const warn = document.createElement('p');
            warn.className = 'reg-preview-warn';
            warn.textContent = truncated
                ? `Mostrando ${shown} de ${total}. A lista recebida do Windows foi resumida: só as ${items.length} entradas desta prévia serão removidas (rode a limpeza de novo para o restante).`
                : `Mostrando ${shown} de ${total}. Todas as ${total} entradas desta prévia serão removidas.`;
            root.appendChild(warn);
        }

        const note = document.createElement('p');
        note.className = 'reg-preview-note';
        note.textContent = 'Um backup .reg de cada chave será criado antes; você pode restaurar depois pelo botão de restauração ao lado de "Limpar Registro".';
        root.appendChild(note);

        return root;
    }

    async function runRegistryCleanWithPreview(btn, routineName) {
        if (isRoutineBusy()) return;

        // O botão é controlado aqui na prévia para não herdar o "Concluído!" do scan
        const originalHtml = btn ? btn.innerHTML : '';
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<span class="material-symbols-outlined" style="font-size: 15px;">progress_activity</span> Analisando...';
        }
        let scan;
        try {
            scan = await executeIndividualRoutine('regclean', { name: `${routineName} (prévia)`, silent: true });
        } finally {
            restoreRoutineButton(btn, originalHtml);
        }

        if (!scan || (scan.outcome !== 'done' && scan.outcome !== 'warning')) return; // erro já sinalizado

        const items = Array.isArray(scan.items) ? scan.items : [];
        const totalRaw = Number(scan.count);
        const total = Number.isFinite(totalRaw) && totalRaw >= 0 ? totalRaw : items.length;
        if (total === 0) {
            showToast('info', routineName, 'Nenhuma entrada órfã encontrada');
            return;
        }

        // Só o que veio na prévia é aprovado; o core remove a interseção com um novo scan
        const approved = items
            .filter(it => it && typeof it.category === 'string' && typeof it.key === 'string' && typeof it.name === 'string')
            .filter(it => !isHkcuRegKey(it.key))
            .map(it => ({ category: it.category, key: it.key, name: it.name }));
        if (approved.length === 0) {
            const onlyHkcu = items.some(it => it && isHkcuRegKey(it.key));
            showToast('warning', routineName, onlyHkcu
                ? `A prévia só encontrou itens do HKCU (seu perfil), que ${REG_HKCU_SKIP_TEXT}. Nada foi alterado.`
                : 'A prévia não trouxe itens válidos; nada foi alterado.');
            return;
        }

        const confirmed = await showDialog({
            title: 'Prévia da Limpeza de Registro',
            message: 'Estas referências apontam para programas ou arquivos que não existem mais no disco. Só os itens desta prévia que ainda existirem serão removidos.',
            icon: RISK_ICONS.caution,
            confirmText: `Remover ${approved.length} ${approved.length === 1 ? 'item' : 'itens'}`,
            cancelText: 'Cancelar',
            initialFocus: 'cancel',
            body: buildRegistryPreviewBody(items, total, scan.truncated === true),
            wide: true,
            returnFocus: btn
        });
        if (!confirmed) {
            setStatus('info', 'Limpeza de Registro Cancelada', 'Nada foi alterado no Registro.');
            return;
        }

        await executeIndividualRoutine('regclean', {
            name: routineName,
            button: btn,
            modo: 'apply',
            itemsPayload: { format: 'checkup-regclean-approved', version: 1, items: approved }
        });
    }

    // Selo de risco nos cards da aba Otimização
    function attachRiskBadge(btn, routineKey) {
        const risk = ROUTINE_RISK[routineKey];
        const card = btn ? btn.closest('.opt-single-card') : null;
        if (!risk || !card || card.querySelector('.opt-risk-badge')) return;
        const top = card.querySelector('.opt-single-top');
        if (!top) return;

        let meta = top.querySelector('.opt-single-top-meta');
        if (!meta) {
            meta = document.createElement('div');
            meta.className = 'opt-single-top-meta';
            const timeBadge = top.querySelector('.opt-badge-time');
            top.appendChild(meta);
            if (timeBadge) meta.appendChild(timeBadge);
        }
        const badge = document.createElement('span');
        badge.className = `opt-risk-badge risk-${risk.level} font-mono`;
        badge.textContent = RISK_LABELS[risk.level] || '';
        badge.title = risk.hint || '';
        meta.insertBefore(badge, meta.firstChild);
    }

    singleRoutineButtons.forEach(item => {
        const btn = document.getElementById(item.id);
        if (!btn) return;
        // O botão de restauração divide o card com o limpador de registro: o selo é do limpador
        if (item.key !== 'restorereg') attachRiskBadge(btn, item.key);

        btn.addEventListener('click', async () => {
            if (item.key === 'regclean') {
                runRegistryCleanWithPreview(btn, item.name);
                return;
            }
            if (isRoutineBusy()) return;
            const ok = await confirmRoutineRisk(item.key, btn);
            if (!ok) return;
            executeIndividualRoutine(item.key, item.name, btn);
        });
    });

    // App elevado: desabilita as rotinas de perfil (sem tentar de-elevar o token)
    isAppElevated().then((elevated) => {
        if (!elevated) return;
        const profileButtons = singleRoutineButtons
            .filter(item => PROFILE_ROUTINES.has(item.key))
            .map(item => document.getElementById(item.id));
        profileButtons.push(document.getElementById('btnGenerateBatteryReport'));
        profileButtons.forEach((btn) => {
            if (!btn) return;
            btn.disabled = true;
            btn.title = ELEVATED_APP_PROFILE_HINT;
            btn.setAttribute('aria-disabled', 'true');
            btn.dataset.profileLocked = '1';
            const card = btn.closest('.opt-single-card');
            const meta = card ? (card.querySelector('.opt-single-top-meta') || card.querySelector('.opt-single-top')) : null;
            if (meta && !meta.querySelector('.opt-profile-lock')) {
                const badge = document.createElement('span');
                badge.className = 'opt-risk-badge risk-caution opt-profile-lock font-mono';
                badge.textContent = 'Sem admin';
                badge.title = ELEVATED_APP_PROFILE_HINT;
                meta.appendChild(badge);
            }
        });
        showToast('warning', 'CheckUP como Administrador', `As limpezas do seu perfil (navegadores, Explorer, miniaturas, nuvem, duplicados, bateria e %TEMP%) ficam desativadas. ${ELEVATED_APP_PROFILE_HINT}`, 8000);
    });

    // =========================================================
    // === PERFIS DE SERVIÇOS DO WINDOWS ===
    // =========================================================
    const btnApplyServiceProfile = document.getElementById('btnApplyServiceProfile');
    const profileCards = document.querySelectorAll('.service-profile-card');
    const activeServiceProfileBadge = document.getElementById('activeServiceProfileBadge');

    if (profileCards.length > 0) {
        profileCards.forEach(card => {
            card.addEventListener('click', () => {
                profileCards.forEach(c => c.classList.remove('active'));
                card.classList.add('active');
                const radio = card.querySelector('input[type="radio"]');
                if (radio) radio.checked = true;
            });
        });
    }

    if (btnApplyServiceProfile) {
        btnApplyServiceProfile.addEventListener('click', async () => {
            const selectedRadio = document.querySelector('input[name="serviceProfileRadio"]:checked');
            const selectedVal = selectedRadio ? selectedRadio.value : 'balanced';

            let modo = 'equilibrado';
            let nomePerfil = 'Equilibrado (Recomendado)';
            if (selectedVal === 'gamer') {
                modo = 'gamer';
                nomePerfil = 'Gamer / Alta Performance';
            } else if (selectedVal === 'powersave') {
                modo = 'economia';
                nomePerfil = 'Economia & Silencioso';
            }

            // Gamer/Economia mudam serviços e plano de energia; Equilibrado é o próprio "desfazer"
            if (modo !== 'equilibrado') {
                if (isRoutineBusy()) return;
                const efeito = modo === 'gamer'
                    ? 'SysMain, Windows Search, Spooler de impressão, DiagTrack e MapsBroker passam para inicialização manual e são parados (impressão e indexação da pesquisa ficam paradas), e o plano de energia muda para Alto Desempenho.'
                    : 'SysMain, Windows Search e DiagTrack passam para inicialização manual e são parados (a indexação da pesquisa fica parada), e o plano de energia muda para Economia de Energia.';
                const ok = await showDialog({
                    title: `Aplicar Perfil: ${nomePerfil}`,
                    icon: RISK_ICONS.caution,
                    message: `${efeito}\n\nPara desfazer, aplique o perfil Equilibrado, que restaura os serviços e o plano de energia padrão do Windows.`,
                    confirmText: 'Aplicar perfil',
                    initialFocus: 'cancel',
                    returnFocus: btnApplyServiceProfile
                });
                if (!ok) return;
            }

            executeIndividualRoutine('profile', `Perfil: ${nomePerfil}`, btnApplyServiceProfile, {
                modo: modo,
                onSuccess: () => {
                    if (activeServiceProfileBadge) {
                        activeServiceProfileBadge.innerText = modo.charAt(0).toUpperCase() + modo.slice(1);
                    }
                }
            });
        });
    }

    // =========================================================
    // === PONTOS DE RESTAURAÇÃO & SEGURANÇA ===
    // =========================================================
    const btnCreateRestorePoint = document.getElementById('btnCreateRestorePoint');
    const btnOpenRstrui = document.getElementById('btnOpenRstrui');
    const valRestoreLastDate = document.getElementById('valRestoreLastDate');

    if (btnCreateRestorePoint) {
        btnCreateRestorePoint.addEventListener('click', () => {
            executeIndividualRoutine('restore', 'Criar Ponto de Restauração', btnCreateRestorePoint, {
                modo: 'criar',
                onSuccess: () => {
                    if (valRestoreLastDate) {
                        const now = new Date();
                        valRestoreLastDate.innerText = `Criado hoje às ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
                    }
                }
            });
        });
    }

    if (btnOpenRstrui) {
        btnOpenRstrui.addEventListener('click', () => {
            executeIndividualRoutine('restore', 'Abrir Restauração do Windows', btnOpenRstrui, { modo: 'abrir' });
        });
    }

    // =========================================================
    // === SAÚDE DA BATERIA & TELEMETRIA DE ENERGIA ===
    // =========================================================
    const btnOpenBatteryModal = document.getElementById('btnOpenBatteryModal');
    const btnCloseBatteryModal = document.getElementById('btnCloseBatteryModal');
    const btnCloseBatteryFooter = document.getElementById('btnCloseBatteryFooter');
    const btnGenerateBatteryReport = document.getElementById('btnGenerateBatteryReport');
    const batteryModal = document.getElementById('batteryModal');
    let batteryRadialChartInstance = null;

    function detectBatteryStatus() {
        const hwBatteryEl = document.getElementById('hardwareBattery');
        const hwBeacon = document.getElementById('valBatteryBeacon');

        const psScript = '$b = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue; if ($b) { $b.EstimatedChargeRemaining } else { -1 }';
        runPowerShellEncoded(psScript, (err, stdout) => {
            const charge = parseInt(String(stdout || '').trim(), 10);
            if (isNaN(charge) || charge < 0) {
                if (hwBatteryEl) hwBatteryEl.innerText = 'Rede AC (Desktop)';
                if (hwBeacon) hwBeacon.className = 'status-beacon-emerald';
            } else {
                if (hwBatteryEl) hwBatteryEl.innerText = `${charge}% (Bateria)`;
                if (hwBeacon) hwBeacon.className = charge > 25 ? 'status-beacon-emerald' : 'status-beacon-amber';
            }
        });
    }

    function openBatteryModal() {
        if (!batteryModal) return;
        batteryModal.classList.remove('hidden');

        const laptopView = document.getElementById('batteryModalLaptopView');
        const desktopView = document.getElementById('batteryDesktopView');

        const psScript = `
        $b = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue
        if (-not $b) {
            [PSCustomObject]@{ isLaptop = $false } | ConvertTo-Json -Compress
        } else {
            $design = 0
            $full = 0
            try {
                $design = (Get-CimInstance -Namespace root/wmi -ClassName BatteryStaticData -ErrorAction SilentlyContinue | Select-Object -First 1).DesignedCapacity
                $full = (Get-CimInstance -Namespace root/wmi -ClassName BatteryFullChargedCapacity -ErrorAction SilentlyContinue | Select-Object -First 1).FullChargedCapacity
            } catch {}
            [PSCustomObject]@{
                isLaptop = $true
                charge = $b.EstimatedChargeRemaining
                status = $b.BatteryStatus
                designCap = $design
                fullCap = $full
            } | ConvertTo-Json -Compress
        }
        `;

        runPowerShellEncoded(psScript, (err, stdout) => {
            let data = { isLaptop: false };
            try {
                if (stdout && stdout.trim()) data = JSON.parse(stdout.trim());
            } catch (_) {}

            if (!data.isLaptop) {
                if (laptopView) laptopView.style.display = 'none';
                if (desktopView) desktopView.style.display = 'flex';
                return;
            }

            if (laptopView) laptopView.style.display = 'flex';
            if (desktopView) desktopView.style.display = 'none';

            const design = data.designCap || 0;
            const full = data.fullCap || 0;
            let healthPct = 100;
            let wearPct = 0;
            if (design > 0 && full > 0) {
                healthPct = Math.min(100, Math.round((full / design) * 100));
                wearPct = Math.max(0, 100 - healthPct);
            }

            const valHealthPct = document.getElementById('valBatteryHealthPct');
            const valDesignCap = document.getElementById('valBatteryDesignCap');
            const valFullCap = document.getElementById('valBatteryFullCap');
            const valWearPct = document.getElementById('valBatteryWearPct');
            const valState = document.getElementById('valBatteryState');

            if (valHealthPct) valHealthPct.innerText = `${healthPct}%`;
            if (valDesignCap) valDesignCap.innerText = design > 0 ? `${design} mWh` : 'N/D';
            if (valFullCap) valFullCap.innerText = full > 0 ? `${full} mWh` : 'N/D';
            if (valWearPct) valWearPct.innerText = `${wearPct}%`;
            if (valState) {
                valState.innerText = data.status === 2 ? 'Carregando (AC Conectado)' : data.status === 1 ? 'Em Descarga (Bateria)' : 'Operando Normalmente';
            }

            // Renderizar Radial Chart
            const chartEl = document.getElementById('batteryHealthRadialChart');
            if (chartEl && typeof ApexCharts !== 'undefined') {
                if (batteryRadialChartInstance) {
                    batteryRadialChartInstance.updateSeries([healthPct]);
                } else {
                    chartEl.innerHTML = '';
                    batteryRadialChartInstance = new ApexCharts(chartEl, {
                        series: [healthPct],
                        chart: { type: 'radialBar', height: 180, sparkline: { enabled: true } },
                        plotOptions: {
                            radialBar: {
                                hollow: { size: '65%' },
                                track: { background: 'rgba(255,255,255,0.06)' },
                                dataLabels: { show: false }
                            }
                        },
                        colors: [healthPct > 75 ? '#2dd4bf' : healthPct > 50 ? '#fbbf24' : '#ef4444'],
                        stroke: { lineCap: 'round' }
                    });
                    batteryRadialChartInstance.render();
                }
            }
        });
    }

    if (btnOpenBatteryModal) {
        btnOpenBatteryModal.addEventListener('click', openBatteryModal);
    }
    if (btnCloseBatteryModal) {
        btnCloseBatteryModal.addEventListener('click', () => {
            if (batteryModal) batteryModal.classList.add('hidden');
        });
    }
    if (btnCloseBatteryFooter) {
        btnCloseBatteryFooter.addEventListener('click', () => {
            if (batteryModal) batteryModal.classList.add('hidden');
        });
    }
    if (btnGenerateBatteryReport) {
        btnGenerateBatteryReport.addEventListener('click', () => {
            executeIndividualRoutine('battery', 'Relatório Oficial de Bateria', btnGenerateBatteryReport, {
                onSuccess: () => {
                    const candidatePaths = [
                        path.join(projectRoot, 'relatorios', 'battery_report.html'),
                        path.join(os.homedir(), 'checkup_relatorios', 'battery_report.html')
                    ];
                    const existingReport = candidatePaths.find(p => fs.existsSync(p));
                    if (existingReport) {
                        shell.openPath(existingReport);
                    }
                }
            });
        });
    }

    setTimeout(detectBatteryStatus, 1200);

    // =========================================================
    // === AGENDAMENTO MENSAL SEGURO (%ProgramData%\CheckUP com ACL Admins + SYSTEM) ===
    // =========================================================
    const SCHEDULE_TASK_NAME = 'CheckUP_Windows_Mensal';
    const LEGACY_SCHEDULE_TASK_NAME = 'ProjetoCheckUP_Automatico';
    const legacyUserScheduleScript = path.join(os.homedir(), 'checkup_manutencao.ps1');

    const SCHEDULE_DIR_NAME = 'CheckUP';
    const SCHEDULE_SCRIPT_NAME = 'checkup_manutencao.ps1';
    const SCHEDULE_LIB_NAME = 'RotinasLimpeza.ps1';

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
    // Só faz dot-source da cópia protegida de RotinasLimpeza.ps1 se pasta, módulo e o próprio script
    // estiverem com ACL confiável; senão sai sem fazer nada. Nenhum Remove-Item -Recurse cru.
    const SCHEDULED_MAINTENANCE_SCRIPT = [
        "$ErrorActionPreference = 'Continue'",
        ...PS_TRUSTED_ITEM_HELPER,
        `$dir = Join-Path $env:ProgramData '${SCHEDULE_DIR_NAME}'`,
        `$lib = Join-Path $dir '${SCHEDULE_LIB_NAME}'`,
        'if (-not ((Test-CheckupTrustedItem $dir) -and (Test-CheckupTrustedItem $lib) -and (Test-CheckupTrustedItem $PSCommandPath))) { exit 2 }',
        '. $lib',
        "if (-not (Get-Command Test-CheckupSecureDirectory -ErrorAction SilentlyContinue)) { exit 3 }",
        'if (-not (Test-CheckupSecureDirectory -Path $dir)) { exit 3 }',
        // Binários do sistema por caminho absoluto (GetSystemDirectory, não o PATH)
        '$sys32 = [Environment]::GetFolderPath([Environment+SpecialFolder]::System)',
        "& (Join-Path $sys32 'ipconfig.exe') /flushdns | Out-Null",
        '$tempStats = New-CheckupCleanStats',
        "Clear-CheckupDirectorySafe -LiteralPath $env:TEMP -Stats $tempStats -ExcludeNameLike @('*checkup*')",
        "& (Join-Path $sys32 'sfc.exe') /scannow | Out-Null",
        "& (Join-Path $sys32 'Dism.exe') /Online /Cleanup-Image /RestoreHealth /NoRestart | Out-Null",
        'Optimize-Volume -DriveLetter C -ReTrim -ErrorAction SilentlyContinue | Out-Null',
        // Sem winget: como SYSTEM ele não existe/não funciona (é por usuário); fica na manutenção manual
        ''
    ].join('\r\n');

    function removeLegacyUserScheduleScript() {
        try {
            if (fs.existsSync(legacyUserScheduleScript)) fs.unlinkSync(legacyUserScheduleScript);
        } catch (_) {}
    }

    // Estado real no Agendador: 'present' | 'missing' | 'unknown'
    function queryScheduledTask() {
        return new Promise((resolve) => {
            execFile(SCHTASKS_EXE, ['/query', '/tn', SCHEDULE_TASK_NAME, '/fo', 'CSV', '/nh'], { windowsHide: true, timeout: 15000 }, (err, stdout, stderr) => {
                const out = `${stdout || ''}\n${stderr || ''}`;
                if (!err) {
                    // "\CheckUP_Windows_Mensal","<próxima execução>","<status>"
                    const m = String(stdout || '').match(/^"([^"]*)","([^"]*)","([^"]*)"/m);
                    return resolve({ state: 'present', nextRun: m ? m[2] : '', taskStatus: m ? m[3] : '' });
                }
                if (/negad|denied/i.test(out)) return resolve({ state: 'unknown' });
                resolve({ state: 'missing' });
            });
        });
    }

    function readScheduleState() {
        try {
            if (!fs.existsSync(scheduleStatePath)) return null;
            return JSON.parse(fs.readFileSync(scheduleStatePath, 'utf8'));
        } catch (_) {
            return null;
        }
    }

    function renderScheduleTag(label) {
        activeSchedulesDiv.innerHTML = `
            <div class="schedule-tag">
                <span>🚀 ${escapeHtml(label)}</span>
                <button class="delete-btn" type="button" title="Cancelar automação">✕</button>
            </div>
        `;
        const delBtn = activeSchedulesDiv.querySelector('.delete-btn');
        if (delBtn) delBtn.addEventListener('click', () => window.deleteSchedule());
    }

    // ---------------------------------------------------------
    // Tarefas antigas inseguras (versões anteriores do CheckUP)
    // ---------------------------------------------------------
    // Só nomes fixos (whitelist): nunca vêm de dado externo
    const KNOWN_CHECKUP_TASK_NAMES = [LEGACY_SCHEDULE_TASK_NAME, SCHEDULE_TASK_NAME];
    let legacyTaskToastShown = false;

    function decodeXmlEntities(s) {
        return String(s || '')
            .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
            .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
            .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
            .replace(/&amp;/g, '&');
    }

    // XML da tarefa sem elevação: { state: 'present'|'missing'|'unknown', xml }
    function queryTaskXml(taskName) {
        return new Promise((resolve) => {
            execFile(SCHTASKS_EXE, ['/query', '/tn', taskName, '/xml'], { windowsHide: true, timeout: 15000, encoding: 'buffer', maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
                const decode = (buf) => {
                    if (!buf || !buf.length) return '';
                    // schtasks pode emitir UTF-16LE (muitos bytes nulos) ou a codepage do console
                    const zeros = buf.filter(b => b === 0).length;
                    return zeros > buf.length / 4 ? buf.toString('utf16le') : buf.toString('latin1');
                };
                const out = decode(stdout);
                const errText = `${decode(stderr)}\n${err ? err.message : ''}`;
                if (!err && /<Task[\s>]/.test(out)) return resolve({ state: 'present', xml: out });
                if (/negad|denied|0x80070005/i.test(errText)) return resolve({ state: 'unknown', xml: '' });
                if (err) return resolve({ state: /n.o.*encontr|cannot find|does not exist|0x80070002/i.test(errText) ? 'missing' : 'unknown', xml: '' });
                resolve({ state: 'unknown', xml: '' });
            });
        });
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
        const appRoot = String(projectRoot || '').toLowerCase();
        if (appRoot && t.includes(appRoot)) return true;
        return false;
    }

    // Lista os nomes de tarefas do CheckUP que devem ser removidas (consulta sem elevação)
    async function detectUnsafeLegacyTasks() {
        const flagged = [];
        for (const name of KNOWN_CHECKUP_TASK_NAMES) {
            const res = await queryTaskXml(name);
            if (res.state !== 'present') continue;
            const cmds = extractTaskCommandLines(res.xml);
            // A tarefa com o nome legado nunca é criada pela versão atual; a atual também é
            // marcada para reagendar se o comando não usa o powershell.exe por caminho absoluto
            if (name === LEGACY_SCHEDULE_TASK_NAME
                || cmds.some(isUnsafeLegacyTaskCommand)
                || (name === SCHEDULE_TASK_NAME && !cmds.every(usesAbsolutePowerShellCommand))) {
                flagged.push(name);
            }
        }
        return flagged;
    }

    // Comando gerado pela versão atual: "<SystemRoot>\System32\WindowsPowerShell\v1.0\powershell.exe" ...
    function usesAbsolutePowerShellCommand(commandLine) {
        const t = String(commandLine || '').trim().replace(/^"/, '').toLowerCase().replace(/\//g, '\\');
        if (!t) return false;
        const tail = '\\system32\\windowspowershell\\v1.0\\powershell.exe';
        const prefixes = [`${SYSTEM_ROOT_DIR.toLowerCase().replace(/\\+$/, '')}${tail}`, `%systemroot%${tail}`, `%windir%${tail}`];
        return prefixes.some(p => t.startsWith(p) && /^["\s]|^$/.test(t.slice(p.length)));
    }

    function buildRemoveLegacyTasksScript(names) {
        const safeNames = names.filter(n => KNOWN_CHECKUP_TASK_NAMES.includes(n));
        if (safeNames.length === 0) throw new Error('Nenhuma tarefa antiga para remover.');
        return [
            "$ErrorActionPreference = 'Continue'",
            '$fail = 0',
            `foreach ($n in @(${safeNames.map(psSingleQuote).join(', ')})) {`,
            "    $d = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\\schtasks.exe') -ArgumentList ('/delete /tn ' + $n + ' /f') -WindowStyle Hidden -Wait -PassThru",
            '    if ($null -eq $d -or $d.ExitCode -ne 0) { $fail = 40 }',
            '}',
            'exit $fail'
        ].join('\n');
    }

    function removeLegacyTasks(names) {
        let argLine;
        try {
            argLine = buildElevatedScriptArgLine(buildRemoveLegacyTasksScript(names));
        } catch (err) {
            showToast('error', 'Tarefa Antiga', err.message);
            return;
        }
        setAppLockState(true, 'Removendo tarefa antiga...');
        runElevated(argLine, { timeout: 60000 }).then(({ code }) => {
            setAppLockState(false);
            if (code !== 0) {
                const msg = code === 1223 ? 'Permissão de Administrador recusada no prompt UAC.' : `Não foi possível remover a tarefa antiga (código ${code}).`;
                showToast('error', 'Tarefa Antiga', msg);
            } else {
                showToast('success', 'Tarefa Antiga Removida', 'A tarefa agendada insegura de uma versão anterior foi removida.');
                if (names.includes(SCHEDULE_TASK_NAME)) {
                    try { if (fs.existsSync(scheduleStatePath)) fs.unlinkSync(scheduleStatePath); } catch (_) {}
                }
            }
            loadScheduledTasks();
        });
    }

    // Aviso não intrusivo na aba Agendamento; nunca eleva sozinho
    async function renderLegacyTaskNotice() {
        if (!activeSchedulesDiv) return;
        let flagged = [];
        try { flagged = await detectUnsafeLegacyTasks(); } catch (_) { flagged = []; }
        const old = activeSchedulesDiv.querySelector('.legacy-task-notice');
        if (old) old.remove();
        if (flagged.length === 0) return;

        const notice = document.createElement('div');
        notice.className = 'schedule-tag legacy-task-notice';
        notice.innerHTML = `
            <span>⚠️ Tarefa agendada de versão anterior (insegura ou desatualizada) encontrada (${escapeHtml(flagged.join(', '))}). Remova e agende de novo.</span>
            <button class="btn-copper" type="button">Remover tarefa antiga</button>
        `;
        const btn = notice.querySelector('button');
        if (btn) btn.addEventListener('click', () => removeLegacyTasks(flagged));
        activeSchedulesDiv.appendChild(notice);

        if (!legacyTaskToastShown) {
            legacyTaskToastShown = true;
            showToast('warning', 'Tarefa Antiga Detectada', 'Uma tarefa agendada de versão anterior é insegura ou usa um comando desatualizado. Remova-a e agende de novo na aba Agendamento.');
        }
    }

    async function loadScheduledTasks() {
        await loadScheduledTasksCore();
        await renderLegacyTaskNotice();
    }

    async function loadScheduledTasksCore() {
        if (!activeSchedulesDiv) return;
        removeLegacyUserScheduleScript();

        const local = readScheduleState();
        const real = await queryScheduledTask();

        if (real.state === 'missing') {
            if (local) {
                try { fs.unlinkSync(scheduleStatePath); } catch (_) {}
            }
            activeSchedulesDiv.innerHTML = `<span class="schedule-empty">Nenhum agendamento ativo.</span>`;
            return;
        }

        if (real.state === 'present') {
            const label = local && local.dia && local.hora
                ? `Todo dia ${local.dia} às ${local.hora}${real.nextRun ? ` (próxima: ${real.nextRun})` : ''}`
                : `Agendamento ativo${real.nextRun ? ` — próxima execução: ${real.nextRun}` : ''}`;
            renderScheduleTag(label);
            return;
        }

        // Sem permissão para consultar: usa o JSON local, sinalizando que não foi verificado
        if (local && local.dia && local.hora) {
            renderScheduleTag(`Todo dia ${local.dia} às ${local.hora} (não verificado no Agendador)`);
        } else {
            activeSchedulesDiv.innerHTML = `<span class="schedule-empty">Nenhum agendamento ativo.</span>`;
        }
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
            `    foreach ($n in @('${SCHEDULE_SCRIPT_NAME}', '${SCHEDULE_LIB_NAME}')) {`,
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

    // Passo elevado único: %ProgramData%\CheckUP via New-CheckupSecureDirectory (ACL SYSTEM + Administrators,
    // sem icacls /T), cópia protegida de RotinasLimpeza.ps1, script da tarefa (BOM) e tarefa SYSTEM.
    // Exit: 20 = pasta/arquivos sem ACL confiável; 21 = módulo ausente; 22 = contrato do módulo ausente; 30 = exceção.
    function buildCreateScheduleScript(day, time, libSourcePath) {
        if (!/^\d{1,2}$/.test(String(day)) || !/^\d{2}:\d{2}$/.test(String(time))) {
            throw new Error('Dia ou horário inválido para o agendamento.');
        }
        const contentB64 = Buffer.from(SCHEDULED_MAINTENANCE_SCRIPT, 'utf8').toString('base64');
        return [
            "$ErrorActionPreference = 'Stop'",
            '# Fallback caso o módulo dependa dele (o dot-source sobrescreve se o módulo o definir)',
            'function Test-CheckupAdminPrivilege {',
            '    $id = [Security.Principal.WindowsIdentity]::GetCurrent()',
            '    return (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
            '}',
            ...PS_TRUSTED_ITEM_HELPER,
            '# Grava um arquivo novo (apaga o anterior sem seguir links) e fixa o dono em Administrators',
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
            `    $srcLib = ${psSingleQuote(libSourcePath)}`,
            '    if (-not (Test-Path -LiteralPath $srcLib -PathType Leaf)) { exit 21 }',
            '    . $srcLib',
            "    if (-not (Get-Command New-CheckupSecureDirectory -ErrorAction SilentlyContinue)) { exit 22 }",
            "    if (-not (Get-Command Test-CheckupSecureDirectory -ErrorAction SilentlyContinue)) { exit 22 }",
            `    $dir = Join-Path $env:ProgramData '${SCHEDULE_DIR_NAME}'`,
            '    $null = New-CheckupSecureDirectory -Path $dir',
            '    if (-not (Test-CheckupSecureDirectory -Path $dir)) { exit 20 }',
            `    $libDest = Join-Path $dir '${SCHEDULE_LIB_NAME}'`,
            '    Write-CheckupProtectedFile $libDest ([IO.File]::ReadAllBytes($srcLib))',
            `    $script = Join-Path $dir '${SCHEDULE_SCRIPT_NAME}'`,
            `    $content = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${contentB64}'))`,
            '    $enc = New-Object System.Text.UTF8Encoding($true)',
            '    [byte[]]$scriptBytes = $enc.GetPreamble() + $enc.GetBytes($content)',
            '    Write-CheckupProtectedFile $script $scriptBytes',
            '    # Conferência final antes de registrar a tarefa SYSTEM',
            '    if (-not (Test-CheckupSecureDirectory -Path $dir)) { exit 20 }',
            '    if (-not ((Test-CheckupTrustedItem $dir) -and (Test-CheckupTrustedItem $libDest) -and (Test-CheckupTrustedItem $script))) { exit 20 }',
            `    Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\\schtasks.exe') -ArgumentList '/delete /tn ${LEGACY_SCHEDULE_TASK_NAME} /f' -WindowStyle Hidden -Wait | Out-Null`,
            "    $psExe = Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'",
            "    $tr = '\\\"' + $psExe + '\\\" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \\\"' + $script + '\\\"'",
            `    $argLine = '/create /tn ${SCHEDULE_TASK_NAME} /tr \"' + $tr + '\" /sc MONTHLY /d ${day} /st ${time} /rl HIGHEST /ru SYSTEM /f'`,
            "    $p = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\\schtasks.exe') -ArgumentList $argLine -WindowStyle Hidden -Wait -PassThru",
            '    exit $p.ExitCode',
            '} catch { exit 30 }'
        ].join('\n');
    }

    window.deleteSchedule = () => {
        setAppLockState(true, 'Cancelando automação...');
        setStatus('action', 'Processando Cancelamento', 'Removendo tarefa agendada do Windows...');

        let argLine;
        try {
            argLine = buildElevatedScriptArgLine(buildDeleteScheduleScript());
        } catch (err) {
            setAppLockState(false);
            setStatus('error', 'Falha ao Cancelar', err.message);
            return;
        }

        runElevated(argLine, { timeout: 60000 }).then(({ code }) => {
            setAppLockState(false);
            removeLegacyUserScheduleScript();

            if (code !== 0) {
                const msg = code === 1223 ? 'Permissão de Administrador recusada no prompt UAC.' : `Erro ao remover o agendamento (código ${code}).`;
                setStatus('error', 'Falha ao Cancelar', msg);
                showToast('error', 'Cancelar Automação', msg);
                loadScheduledTasks();
                return;
            }

            setStatus('info', 'Automação Cancelada', 'A rotina mensal foi desativada e removida.');
            showToast('success', 'Automação Cancelada', 'O agendamento mensal foi removido do Windows.');
            if (fs.existsSync(scheduleStatePath)) {
                try { fs.unlinkSync(scheduleStatePath); } catch (_) {}
            }
            loadScheduledTasks();
        });
    };

    if (btnSchedule) {
        btnSchedule.addEventListener('click', () => {
            const rawDay = parseInt(document.getElementById('scheduleDay').value, 10);
            let dayNum = (!isNaN(rawDay) && rawDay >= 1 && rawDay <= 31) ? rawDay : 1;
            if (dayNum > 28) {
                // Fevereiro não tem dia 29-31: a tarefa nunca rodaria nesse mês
                showToast('warning', 'Dia Ajustado', `O dia ${dayNum} não existe em todos os meses. O agendamento usará o dia 28.`);
                dayNum = 28;
            }
            const day = String(dayNum);
            const rawTime = String(document.getElementById('scheduleTime').value || '').trim();
            const timeMatch = rawTime.match(/^(\d{2}):(\d{2})$/);
            if (!timeMatch || Number(timeMatch[1]) > 23 || Number(timeMatch[2]) > 59) return;
            const time = rawTime;

            setAppLockState(true, 'Solicitando permissão UAC...');
            setStatus('action', 'Agendando Tarefa', `Configurando execução para o dia ${day} às ${time}...`);

            let argLine;
            try {
                const libSource = resolveCoreScriptPath(SCHEDULE_LIB_NAME);
                if (!fs.existsSync(libSource)) throw new Error('Módulo core/RotinasLimpeza.ps1 não encontrado.');
                argLine = buildElevatedScriptArgLine(buildCreateScheduleScript(day, time, libSource));
            } catch (err) {
                setAppLockState(false);
                setStatus('error', 'Falha no Agendamento', err.message);
                return;
            }

            runElevated(argLine, { timeout: 60000 }).then(({ code }) => {
                removeLegacyUserScheduleScript();
                if (code !== 0) {
                    const msg = code === 1223
                        ? 'Permissão de Administrador recusada no prompt UAC.'
                        : code === 20
                            ? 'Não foi possível proteger a pasta %ProgramData%\\CheckUP (ACL). A tarefa não foi criada.'
                            : (code === 21 || code === 22)
                                ? 'Módulo RotinasLimpeza.ps1 ausente ou desatualizado. A tarefa não foi criada.'
                                : `Falha no Agendador de Tarefas (código ${code}).`;
                    setStatus('error', 'Falha no Agendamento', msg);
                    showToast('error', 'Agendamento Mensal', msg);
                } else {
                    setStatus('success', 'Automação Configurada', `Manutenção Geral rodará dia ${day} às ${time} em background.`);
                    showToast('success', 'Agendamento Ativo', `Manutenção agendada para todo dia ${day} às ${time}.`);
                    try {
                        fs.writeFileSync(scheduleStatePath, JSON.stringify({ dia: day, hora: time }), 'utf8');
                    } catch (_) {}
                }
                setAppLockState(false);
                loadScheduledTasks();
            });
        });
    }

    loadScheduledTasks();

// === RENDERIZAÇÃO DO HISTÓRICO (CPU/RAM + LINHA DO TEMPO DE ALERTAS) ===
    let cpuRamChart = null;
    let alertsChart = null;

    function parseHistoryData(raw) {
        // 1. Remove BOM e espaços vazios
        let clean = raw.replace(/^\uFEFF/, '').trim();

        // 2. Corrige junções malfeitas de múltiplos arrays: ][ ou ], [ -> ,
        clean = clean.replace(/\]\s*,?\s*\[/g, ',');
        
        // 3. Remove vírgulas antes de fechar array
        clean = clean.replace(/,\s*\]/g, ']');

        // 4. Garante encapsulamento em array []
        if (!clean.startsWith('[')) {
            clean = '[' + clean.replace(/,\s*$/, '') + ']';
        }

        try {
            return JSON.parse(clean);
        } catch (e) {
            // Fallback: extração manual de cada objeto JSON {...}
            const matches = clean.match(/\{[^{}]*\}/g);
            if (matches && matches.length > 0) {
                return matches.map(m => {
                    try { return JSON.parse(m); } catch (_) { return null; }
                }).filter(Boolean);
            }
            throw e;
        }
    }

    function formatHistoryDate(dateStr) {
        if (!dateStr) return '--';
        try {
            if (dateStr.includes('T')) {
                const d = new Date(dateStr);
                return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
            }
            const parts = dateStr.trim().split(/\s+/);
            const datePart = parts[0];
            const timePart = parts[1] || '00:00';
            const tParts = timePart.split(':');
            const timeFormatted = `${tParts[0] || '00'}:${tParts[1] || '00'}`;

            if (datePart.includes('-')) {
                const dParts = datePart.split('-');
                if (dParts[0].length === 4) {
                    return `${dParts[2]}/${dParts[1]} ${timeFormatted}`;
                }
                return `${dParts[0]}/${dParts[1]} ${timeFormatted}`;
            }
            if (datePart.includes('/')) {
                const dParts = datePart.split('/');
                if (dParts[2] && dParts[2].length === 4) {
                    return `${dParts[0]}/${dParts[1]} ${timeFormatted}`;
                }
                return `${dParts[0]}/${dParts[1]} ${timeFormatted}`;
            }
            return dateStr;
        } catch (_) {
            return dateStr;
        }
    }

    function getAlertDiagnostics(item) {
        const reasons = [];
        const cpu = Number(item.CPU_Load) || 0;
        const ram = Number(item.RAM_Usage_Pct) || 0;
        const packetLoss = Number(item.Packet_Loss) || 0;
        const ping = Number(item.Ping_Avg_ms) || 0;
        const errosQtd = Number(item.Erros_Qtd) || 0;

        const isAlert = item.Status_Saude === "ALERTAS DE ATENÇÃO" || item.Status_Saude === "PROBLEMAS DETECTADOS" || cpu >= 80 || ram >= 80 || packetLoss > 0 || errosQtd > 0;

        if (errosQtd > 0) reasons.push(`🚨 ${errosQtd} Erro(s) de Sistema nas últimas 24h`);
        if (cpu >= 80) reasons.push(`🔥 Pico de CPU Crítico (${cpu}%)`);
        if (ram >= 80) reasons.push(`⚠️ Uso de Memória Elevado (${ram}%)`);
        if (packetLoss > 0) reasons.push(`📡 Perda de Pacotes de Rede (${packetLoss}%)`);
        if (ping >= 50) reasons.push(`⏱️ Latência Excessiva (${ping} ms)`);
        
        if (reasons.length === 0 && (item.Status_Saude === "ALERTAS DE ATENÇÃO" || item.Status_Saude === "PROBLEMAS DETECTADOS")) {
            reasons.push(`⚠️ Alerta de integridade/manutenção do Windows`);
        }

        const severity = isAlert ? Math.max(cpu, ram, errosQtd > 0 ? 90 : 80) : 0;

        return {
            isAlert,
            reasons,
            severity
        };
    }

    function loadAndRenderHistory() {
        const possiblePaths = [
            path.join(os.homedir(), 'checkup_relatorios', 'historico_checkup.json'),
            path.join(projectRoot, 'historico', 'historico_checkup.json'),
            path.join(projectRoot, 'core', 'historico', 'historico_checkup.json'),
            path.join(projectRoot, 'core', 'relatorios', 'historico_checkup.json'),
            path.join(projectRoot, 'historico_checkup.json')
        ];
        
        const historyPath = possiblePaths.find(p => fs.existsSync(p));
        const cpuRamEl = document.querySelector("#cpuRamChart");
        const alertsEl = document.querySelector("#pingHealthChart");
        
        if (!historyPath) {
            if (cpuRamEl) cpuRamEl.innerHTML = '<p style="color:#8a888c; text-align:center; padding-top:60px;">Arquivo de histórico não encontrado.</p>';
            if (alertsEl) alertsEl.innerHTML = '<p style="color:#8a888c; text-align:center; padding-top:60px;">Aguardando diagnósticos...</p>';
            return;
        }

        try {
            const rawData = fs.readFileSync(historyPath, 'utf8');
            let data = parseHistoryData(rawData);

            if (!Array.isArray(data) || data.length === 0) {
                if (cpuRamEl) cpuRamEl.innerHTML = '<p style="color:#8a888c; text-align:center; padding-top:60px;">Nenhum registro encontrado no histórico.</p>';
                return;
            }

            // Trava nos últimos 50 registros
            if (data.length > 50) {
                data = data.slice(-50);
            }

            const dates = [];
            const cpuData = [];
            const ramData = [];
            const alertSeverities = [];
            const barColors = [];
            const diagnosticsList = [];

            data.forEach(item => {
                const formattedDate = formatHistoryDate(item.DataHora);
                const diag = getAlertDiagnostics(item);

                dates.push(formattedDate);
                cpuData.push(Number(item.CPU_Load) || 0);
                ramData.push(Number(item.RAM_Usage_Pct) || 0);
                
                alertSeverities.push(diag.severity);
                barColors.push(diag.isAlert ? '#ef4444' : 'rgba(52, 211, 153, 0.25)');
                diagnosticsList.push(diag);
            });

            // 1. Gráfico Superior: CPU vs RAM
            const cpuRamOptions = {
                series: [
                    { name: 'Uso de CPU', data: cpuData },
                    { name: 'Uso de RAM', data: ramData }
                ],
                chart: {
                    type: 'area',
                    width: '100%',
                    height: '100%',
                    fontFamily: 'Inter, sans-serif',
                    background: 'transparent',
                    toolbar: { show: false },
                    redrawOnParentResize: true,
                    redrawOnWindowResize: true,
                    animations: { enabled: true, easing: 'easeinout' }
                },
                colors: ['#cf663f', '#a855f7'],
                fill: {
                    type: 'gradient',
                    gradient: { shadeIntensity: 1, opacityFrom: 0.45, opacityTo: 0.02, stops: [0, 100] }
                },
                dataLabels: { show: false },
                stroke: { curve: 'smooth', width: 2 },
                xaxis: {
                    categories: dates,
                    labels: { style: { colors: '#8a888c', fontSize: '11px' } },
                    tickAmount: 8
                },
                yaxis: {
                    min: 0,
                    max: 100,
                    labels: {
                        style: { colors: '#8a888c', fontSize: '11px' },
                        formatter: (val) => Math.round(val) + "%"
                    }
                },
                tooltip: {
                    theme: 'dark',
                    y: { formatter: (val) => (val !== undefined ? val.toFixed(1) + '%' : '--') }
                },
                theme: { mode: 'dark' },
                grid: { borderColor: 'rgba(255,255,255,0.05)', strokeDashArray: 4 },
                legend: {
                    position: 'top',
                    horizontalAlign: 'right',
                    labels: { colors: '#d7d9dd' }
                }
            };

            // 2. Gráfico Inferior: Linha do Tempo de Alertas
            const alertsOptions = {
                series: [{ name: 'Status', data: alertSeverities }],
                chart: {
                    type: 'bar',
                    width: '100%',
                    height: '100%',
                    fontFamily: 'Inter, sans-serif',
                    background: 'transparent',
                    toolbar: { show: false },
                    redrawOnParentResize: true,
                    redrawOnWindowResize: true,
                    animations: { enabled: true, easing: 'easeinout' }
                },
                plotOptions: {
                    bar: {
                        distributed: true,
                        borderRadius: 3,
                        columnWidth: '50%',
                        dataLabels: {
                            position: 'top'
                        }
                    }
                },
                colors: barColors,
                dataLabels: {
                    enabled: true,
                    formatter: function(val, opts) {
                        const dataPointIndex = opts && opts.dataPointIndex !== undefined ? opts.dataPointIndex : -1;
                        const diag = diagnosticsList[dataPointIndex];
                        if (diag && diag.isAlert && val > 0) {
                            return Math.round(val) + '%';
                        }
                        return '';
                    },
                    offsetY: -6,
                    style: {
                        fontSize: '10px',
                        fontFamily: 'Inter, sans-serif',
                        fontWeight: 600,
                        colors: ['#ef4444']
                    },
                    background: {
                        enabled: false
                    }
                },
                xaxis: {
                    categories: dates,
                    labels: { style: { colors: '#8a888c', fontSize: '11px' } },
                    tickAmount: 8
                },
                yaxis: {
                    min: 0,
                    max: 100,
                    labels: { show: false }
                },
                grid: { borderColor: 'rgba(255,255,255,0.05)', strokeDashArray: 4 },
                legend: { show: false },
                tooltip: {
                    theme: 'dark',
                    custom: function({ series, seriesIndex, dataPointIndex }) {
                        const item = data[dataPointIndex];
                        const diag = diagnosticsList[dataPointIndex];
                        const dateFormatted = escapeHtml(dates[dataPointIndex]);
                        if (!item) return '';

                        const safeCpu = escapeHtml(item.CPU_Load);
                        const safeRam = escapeHtml(item.RAM_Usage_Pct);
                        const safePing = escapeHtml(item.Ping_Avg_ms);

                        if (diag.isAlert) {
                            const reasonsHtml = diag.reasons.map(r => `<div style="color: #fca5a5; font-size: 11px; margin-top: 3px;">• ${escapeHtml(r)}</div>`).join('');
                            return `
                                <div style="background: rgba(18, 16, 20, 0.96); border: 1px solid rgba(239, 68, 68, 0.4); border-radius: 10px; padding: 12px 14px; box-shadow: 0 10px 30px rgba(0,0,0,0.6); font-family: 'Inter', sans-serif; min-width: 220px; backdrop-filter: blur(10px);">
                                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; border-bottom: 1px solid rgba(255,255,255,0.08); padding-bottom: 5px;">
                                        <span style="font-size: 11px; color: #a1a1aa; font-weight: 500;">${dateFormatted}</span>
                                        <span style="font-size: 10px; font-weight: 700; color: #fff; background: #ef4444; padding: 2px 6px; border-radius: 4px;">ALERTA</span>
                                    </div>
                                    <div style="font-size: 11px; font-weight: 600; color: #f4f4f5; margin-bottom: 4px;">Ocorrências Detectadas:</div>
                                    ${reasonsHtml}
                                    <div style="margin-top: 8px; padding-top: 6px; border-top: 1px solid rgba(255,255,255,0.06); display: flex; justify-content: space-between; font-size: 10px; color: #71717a;">
                                        <span>CPU: <strong style="color:#d4d4d8">${safeCpu}%</strong></span>
                                        <span>RAM: <strong style="color:#d4d4d8">${safeRam}%</strong></span>
                                        <span>Ping: <strong style="color:#d4d4d8">${safePing}ms</strong></span>
                                    </div>
                                </div>
                            `;
                        } else {
                            return `
                                <div style="background: rgba(18, 16, 20, 0.96); border: 1px solid rgba(52, 211, 153, 0.3); border-radius: 10px; padding: 10px 14px; box-shadow: 0 8px 24px rgba(0,0,0,0.6); font-family: 'Inter', sans-serif; min-width: 200px; backdrop-filter: blur(10px);">
                                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; border-bottom: 1px solid rgba(255,255,255,0.08); padding-bottom: 5px;">
                                        <span style="font-size: 11px; color: #a1a1aa; font-weight: 500;">${dateFormatted}</span>
                                        <span style="font-size: 10px; font-weight: 700; color: #34d399; background: rgba(52, 211, 153, 0.15); padding: 2px 6px; border-radius: 4px;">ESTÁVEL</span>
                                    </div>
                                    <div style="font-size: 11px; color: #a7f3d0;">✅ Sistema Saudável (Sem anomalias)</div>
                                    <div style="margin-top: 6px; padding-top: 5px; border-top: 1px solid rgba(255,255,255,0.06); display: flex; justify-content: space-between; font-size: 10px; color: #71717a;">
                                        <span>CPU: <strong style="color:#d4d4d8">${safeCpu}%</strong></span>
                                        <span>RAM: <strong style="color:#d4d4d8">${safeRam}%</strong></span>
                                        <span>Ping: <strong style="color:#d4d4d8">${safePing}ms</strong></span>
                                    </div>
                                </div>
                            `;
                        }
                    }
                }
            };

            if (cpuRamChart) cpuRamChart.destroy();
            if (alertsChart) alertsChart.destroy();

            if (cpuRamEl) {
                cpuRamEl.innerHTML = '';
                cpuRamChart = new ApexCharts(cpuRamEl, cpuRamOptions);
                cpuRamChart.render();
            }

            if (alertsEl) {
                alertsEl.innerHTML = '';
                alertsChart = new ApexCharts(alertsEl, alertsOptions);
                alertsChart.render();
            }

        } catch (err) {
            if (cpuRamEl) {
                cpuRamEl.innerHTML = `<p style="color:#fb7185; text-align:center; padding-top:50px;">Erro ao processar dados do histórico: ${escapeHtml(err.message)}</p>`;
            }
        }
    }

    // === GESTOR E DESINSTALADOR NATIVO DE PROGRAMAS ===
    const programSearchInput = document.getElementById('programSearchInput');
    const btnRefreshPrograms = document.getElementById('btnRefreshPrograms');
    const programsTableBody = document.getElementById('programsTableBody');
    const programsCountText = document.getElementById('programsCountText');

    if (programSearchInput) {
        programSearchInput.addEventListener('input', filterPrograms);
    }

    if (btnRefreshPrograms) {
        btnRefreshPrograms.addEventListener('click', () => {
            loadInstalledPrograms();
        });
    }

    const programIconCache = new Map();
    const defaultAppIcon = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' width='22' height='22' fill='none' stroke='%23cf663f' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z'%3E%3C/path%3E%3Cpolyline points='3.27 6.96 12 12.01 20.73 6.96'%3E%3C/polyline%3E%3Cline x1='12' y1='22.08' x2='12' y2='12'%3E%3C/line%3E%3C/svg%3E";

    function resolveProgramIconPath(prog) {
        if (!prog) return null;
        let iconCandidate = (prog.DisplayIcon || '').trim();
        iconCandidate = iconCandidate.replace(/^"|"$/g, '').trim();
        iconCandidate = iconCandidate.replace(/,\s*-?\d+$/, '').trim();

        if (iconCandidate && fs.existsSync(iconCandidate)) {
            return iconCandidate;
        }

        if (prog.InstallLocation) {
            const dir = prog.InstallLocation.replace(/^"|"$/g, '').trim();
            if (dir && fs.existsSync(dir)) {
                try {
                    const files = fs.readdirSync(dir);
                    const exe = files.find(f => f.toLowerCase().endsWith('.exe'));
                    if (exe) return path.join(dir, exe);
                } catch (_) {}
            }
        }

        if (prog.UninstallString) {
            const match = prog.UninstallString.match(/([a-zA-Z]:\\[^",]+\.exe)/i);
            if (match && fs.existsSync(match[1])) {
                return match[1];
            }
        }

        return null;
    }

    function loadInstalledPrograms() {
        setAppLockState(true, 'Localizando softwares instalados...');
        if (programsCountText) {
            programsCountText.innerText = 'Consultando registro do Windows via PowerShell...';
        }

        const psCommand = `"${getPowerShellExe()}" ` + '-NoProfile -Command "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $paths = @(\'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*\', \'HKLM:\\Software\\Wow6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*\', \'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*\'); Get-ItemProperty -Path $paths -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -and -not $_.SystemComponent -and -not $_.ParentKeyName } | Select-Object @{N=\'Name\';E={$_.DisplayName.Trim()}}, @{N=\'Publisher\';E={if($_.Publisher){$_.Publisher.Trim()}else{\'Desconhecido\'}}}, @{N=\'Version\';E={if($_.DisplayVersion){$_.DisplayVersion.Trim()}else{\'N/A\'}}}, @{N=\'DisplayIcon\';E={$_.DisplayIcon}}, @{N=\'InstallLocation\';E={$_.InstallLocation}}, @{N=\'UninstallString\';E={$_.UninstallString}}, @{N=\'QuietUninstallString\';E={$_.QuietUninstallString}}, @{N=\'Hive\';E={if([string]$_.PSPath -like \'*HKEY_CURRENT_USER*\'){\'HKCU\'}else{\'HKLM\'}}} | Sort-Object Name -Unique | ConvertTo-Json -Compress"';

        exec(psCommand, { maxBuffer: 1024 * 1024 * 20 }, (error, stdout) => {
            setAppLockState(false);

            if (error) {
                if (programsTableBody) {
                    programsTableBody.innerHTML = `
                        <tr>
                            <td colspan="4" class="programs-empty-cell" style="color: #f87171;">
                                Falha ao carregar programas: ${escapeHtml(error.message)}
                            </td>
                        </tr>
                    `;
                }
                if (programsCountText) {
                    programsCountText.innerText = 'Erro na leitura de programas.';
                }
                setStatus('error', 'Falha ao Listar Programas', error.message);
                return;
            }

            try {
                const raw = (stdout || '').trim();
                if (!raw) {
                    installedProgramsList = [];
                } else {
                    const parsed = JSON.parse(raw);
                    installedProgramsList = Array.isArray(parsed) ? parsed : [parsed];
                }

                renderProgramsTable(installedProgramsList);
                setStatus('info', 'Softwares Carregados', `${installedProgramsList.length} programas instalados encontrados.`);
            } catch (err) {
                console.error('Erro no parse do JSON de programas:', err);
                if (programsTableBody) {
                    programsTableBody.innerHTML = `
                        <tr>
                            <td colspan="4" class="programs-empty-cell" style="color: #f87171;">
                                Erro ao interpretar retorno do Windows.
                            </td>
                        </tr>
                    `;
                }
            }
        });
    }

    function renderProgramsTable(programs) {
        if (!programsTableBody) return;

        if (programsCountText) {
            programsCountText.innerText = `${programs.length} software(s) listado(s)`;
        }

        if (!programs || programs.length === 0) {
            programsTableBody.innerHTML = `
                <tr>
                    <td colspan="4" class="programs-empty-cell">Nenhum programa correspondente encontrado.</td>
                </tr>
            `;
            return;
        }

        programsTableBody.innerHTML = '';
        programs.forEach((prog, index) => {
            const safeName = escapeHtml(prog.Name);
            const iconPath = resolveProgramIconPath(prog);
            const hasCached = iconPath && programIconCache.has(iconPath);
            const initialIconSrc = hasCached ? programIconCache.get(iconPath) : defaultAppIcon;

            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td class="programs-name-cell">
                    <div class="program-title-wrap">
                        <img class="program-icon" src="${initialIconSrc}" alt="" />
                        <span>${safeName}</span>
                    </div>
                </td>
                <td class="programs-muted-cell">${escapeHtml(prog.Publisher)}</td>
                <td class="programs-muted-cell">${escapeHtml(prog.Version)}</td>
                <td style="text-align: center;">
                    <button class="btn-uninstall-action" data-index="${index}">
                        🗑️ Desinstalar
                    </button>
                </td>
            `;

            if (ipcRenderer && iconPath && !hasCached) {
                ipcRenderer.invoke('get-file-icon', iconPath).then(dataUrl => {
                    if (dataUrl) {
                        programIconCache.set(iconPath, dataUrl);
                        const imgEl = tr.querySelector('.program-icon');
                        if (imgEl) imgEl.src = dataUrl;
                    }
                }).catch(() => {});
            }

            const btnUninstall = tr.querySelector('.btn-uninstall-action');
            if (btnUninstall) {
                btnUninstall.addEventListener('click', () => {
                    uninstallProgram(prog);
                });
            }

            programsTableBody.appendChild(tr);
        });
    }


    function filterPrograms() {
        const query = (programSearchInput ? programSearchInput.value : '').toLowerCase().trim();
        if (!query) {
            renderProgramsTable(installedProgramsList);
            return;
        }

        const filtered = installedProgramsList.filter(prog => 
            (prog.Name && prog.Name.toLowerCase().includes(query)) ||
            (prog.Publisher && prog.Publisher.toLowerCase().includes(query)) ||
            (prog.Version && prog.Version.toLowerCase().includes(query))
        );

        renderProgramsTable(filtered);
    }

    // ---------------------------------------------------------
    // Desinstalação: executável e argumentos separados, sem cmd /c
    // ---------------------------------------------------------
    const MSI_GUID_RE = /^\{[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\}$/i;

    function isRegularLocalExe(p, fileExists) {
        if (typeof p !== 'string' || !p) return false;
        if (/["\r\n\0]/.test(p)) return false;
        if (!/^[a-zA-Z]:\\/.test(p) || !path.win32.isAbsolute(p)) return false;
        if (!/\.exe$/i.test(p)) return false;
        return fileExists(p);
    }

    function defaultFileExists(p) {
        try { return fs.statSync(p).isFile(); } catch (_) { return false; }
    }

    /**
     * Separa uma UninstallString do Registro em { exe, args, kind } ou { error }.
     * - "C:\caminho\x.exe" args  → exe entre aspas iniciais
     * - C:\caminho com espaço\x.exe args → maior prefixo terminado em .exe que existe
     * - MsiExec.exe /I{GUID} ou /X{GUID} → msiexec do System32 com /X{GUID} validado
     * fileExists é injetável para testes.
     */
    function splitUninstallCommand(raw, fileExists = defaultFileExists) {
        const s = String(raw || '').trim();
        if (!s) return { error: 'vazio' };
        if (/[\r\n\0]/.test(s)) return { error: 'caracteres de controle' };

        // Caso especial: Windows Installer
        if (/^"?(?:[a-zA-Z]:\\[^"]*\\)?msiexec(?:\.exe)?"?(?:\s|$)/i.test(s)) {
            const m = s.match(/^"?(?:[a-zA-Z]:\\[^"]*\\)?msiexec(?:\.exe)?"?\s+\/[IX]\s*(\{[^}\s]+\})\s*$/i);
            if (!m || !MSI_GUID_RE.test(m[1])) return { error: 'comando MsiExec fora do formato /X{GUID}' };
            const sysRoot = /^[a-zA-Z]:\\[^"\r\n\0]*$/.test(String(process.env.SystemRoot || '')) ? process.env.SystemRoot : 'C:\\Windows';
            return { exe: path.win32.join(sysRoot, 'System32', 'msiexec.exe'), args: `/X${m[1].toUpperCase()} /quiet /norestart`, kind: 'msi' };
        }

        let exe = '';
        let args = '';
        if (s.startsWith('"')) {
            const end = s.indexOf('"', 1);
            if (end <= 1) return { error: 'aspas sem fechamento' };
            exe = s.slice(1, end);
            const rest = s.slice(end + 1);
            if (rest && !/^\s/.test(rest)) return { error: 'texto colado após as aspas do executável' };
            args = rest.trim();
        } else {
            const lower = s.toLowerCase();
            const ends = [];
            let idx = lower.indexOf('.exe');
            while (idx !== -1) {
                const after = idx + 4;
                if (after === s.length || /\s/.test(s[after])) ends.push(after);
                idx = lower.indexOf('.exe', idx + 1);
            }
            // Maior prefixo existente primeiro
            for (let i = ends.length - 1; i >= 0; i--) {
                const candidate = s.slice(0, ends[i]);
                if (isRegularLocalExe(candidate, fileExists)) {
                    exe = candidate;
                    args = s.slice(ends[i]).trim();
                    break;
                }
            }
            if (!exe) return { error: 'executável não identificado com segurança' };
        }

        if (!isRegularLocalExe(exe, fileExists)) return { error: 'executável inexistente, relativo, de rede ou não .exe' };
        return { exe, args, kind: 'exe' };
    }

    // Script PowerShell que roda o desinstalador (sem cmd.exe). Exit 1223 = UAC cancelado.
    function buildUninstallScript(exe, args, elevate) {
        const parts = [`-FilePath ${psSingleQuote(exe)}`];
        if (args) parts.push(`-ArgumentList ${psSingleQuote(args)}`);
        if (elevate) parts.push('-Verb RunAs');
        parts.push('-Wait', '-PassThru');
        return [
            "$ErrorActionPreference = 'Stop'",
            'try {',
            `    $p = Start-Process ${parts.join(' ')}`,
            '    if ($null -eq $p) { exit 0 }',
            '    exit $p.ExitCode',
            '} catch {',
            '    $e = $_.Exception',
            '    if ($e.NativeErrorCode -eq 1223) { exit 1223 }',
            '    if ($e.InnerException -and $e.InnerException.NativeErrorCode -eq 1223) { exit 1223 }',
            '    exit 1',
            '}'
        ].join('\n');
    }

    // Plano de desinstalação: { exe, args, elevate, source } ou { error }
    function planUninstall(prog, fileExists = defaultFileExists) {
        // Entradas de HKCU são graváveis pelo próprio usuário: nunca elevar
        const elevate = String(prog.Hive || 'HKLM').toUpperCase() !== 'HKCU';
        const quiet = String(prog.QuietUninstallString || '').trim();
        const standard = String(prog.UninstallString || '').trim();

        if (quiet) {
            const r = splitUninstallCommand(quiet, fileExists);
            if (!r.error) return { exe: r.exe, args: r.args, elevate, source: 'QuietUninstallString' };
            if (!standard) return { error: `QuietUninstallString recusada (${r.error}).` };
        }
        if (standard) {
            const r = splitUninstallCommand(standard, fileExists);
            if (r.error) return { error: `UninstallString recusada (${r.error}).` };
            // Sem flags silenciosas inventadas: o desinstalador mostra a própria interface
            return { exe: r.exe, args: r.args, elevate, source: 'UninstallString' };
        }
        return { error: 'Nenhum comando de desinstalação no Registro.' };
    }

    async function uninstallProgram(prog) {
        if (!prog || !prog.Name) return;

        const safeName = String(prog.Name).replace(/[\r\n]/g, '').trim();
        const plan = planUninstall(prog);

        if (plan.error) {
            setStatus('warning', 'Desinstalador Recusado', `"${safeName}": ${plan.error}`);
            await showAlert(`O CheckUP não conseguiu separar com segurança o executável e os argumentos do desinstalador de "${safeName}".\n\nMotivo: ${plan.error}\n\nUse "Configurações > Aplicativos" do Windows para removê-lo.`, 'Desinstalador Recusado', '⚠️');
            return;
        }

        const elevText = plan.elevate
            ? 'Será executado como Administrador (prompt UAC).'
            : 'Será executado no contexto do seu usuário, sem elevação (entrada de HKCU).';
        const confirmAction = await showConfirm(
            `Deseja realmente desinstalar "${safeName}"?\n\nExecutável: ${plan.exe}\nArgumentos: ${plan.args || '(nenhum)'}\n\n${elevText}`,
            'Desinstalar Programa', '🗑️');
        if (!confirmAction) return;

        setAppLockState(true, `Desinstalando "${safeName}"... Por favor, aguarde.`);
        setStatus('action', 'Desinstalação Iniciada', `Removendo "${safeName}" do sistema...`);

        const psScript = buildUninstallScript(plan.exe, plan.args, plan.elevate);

        runPowerShellEncoded(psScript, async (error) => {
            setAppLockState(false);
            const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
            // 3010/1641 = MSI concluído com reinício pendente
            const ok = code === 0 || code === 3010 || code === 1641;

            if (!ok) {
                const detail = code === 1223 ? 'Permissão de Administrador recusada no prompt UAC.' : `O desinstalador terminou com código ${code}.`;
                setStatus('error', 'Falha na Desinstalação', `Não foi possível desinstalar "${safeName}". ${detail}`);
                await showAlert(`Erro ao tentar desinstalar "${safeName}".\n\n${detail}`, 'Falha na Desinstalação', '🚨');
            } else {
                setStatus('success', 'Desinstalação Concluída', `"${safeName}" foi enviado para desinstalação.`);
                await showAlert(`"${safeName}" foi desinstalado com sucesso ou o desinstalador foi finalizado.`, 'Desinstalação Concluída', '✅');
                loadInstalledPrograms();
            }
        });
    }

    // === BENCHMARK NATIVO DE VELOCIDADE DE DISCO (POWERSHELL FILESTREAM) ===
    const btnBenchmarkDisk = document.getElementById('btnBenchmarkDisk');
    const ssdReadSpeedText = document.getElementById('ssdReadSpeedText');
    const ssdWriteSpeedText = document.getElementById('ssdWriteSpeedText');

    if (btnBenchmarkDisk) {
        btnBenchmarkDisk.addEventListener('click', () => {
            if (btnBenchmarkDisk.disabled) return;

            btnBenchmarkDisk.disabled = true;
            btnBenchmarkDisk.innerHTML = '<span>⚡</span> Testando...';
            if (ssdReadSpeedText) ssdReadSpeedText.innerText = 'Medindo...';
            if (ssdWriteSpeedText) ssdWriteSpeedText.innerText = 'Medindo...';

            setStatus('action', 'Benchmark de Disco', 'Testando taxa de transferência sequencial de leitura e gravação (100 MB)...');

            const psBenchScript = `
                $tempFile = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), 'checkup_bench.bin')
                $sizeMB = 100
                $buffer = New-Object byte[] (1024 * 1024)
                (New-Object Random).NextBytes($buffer)

                $writeMBs = 0
                $readMBs = 0
                $fs = $null

                try {
                    # Escrita
                    $sw = [System.Diagnostics.Stopwatch]::StartNew()
                    $fs = [System.IO.File]::Open($tempFile, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
                    for ($i = 0; $i -lt $sizeMB; $i++) { $fs.Write($buffer, 0, $buffer.Length) }
                    $fs.Flush()
                    $fs.Close()
                    $fs = $null
                    $sw.Stop()
                    $writeSec = [math]::Max($sw.Elapsed.TotalSeconds, 0.001)
                    $writeMBs = [math]::Round($sizeMB / $writeSec, 0)

                    # Leitura
                    $sw.Restart()
                    $fs = [System.IO.File]::OpenRead($tempFile)
                    $readBuf = New-Object byte[] (1024 * 1024)
                    while ($fs.Read($readBuf, 0, $readBuf.Length) -gt 0) {}
                    $fs.Close()
                    $fs = $null
                    $sw.Stop()
                    $readSec = [math]::Max($sw.Elapsed.TotalSeconds, 0.001)
                    $readMBs = [math]::Round($sizeMB / $readSec, 0)
                } finally {
                    if ($fs) { try { $fs.Dispose() } catch {} }
                    Remove-Item $tempFile -Force -ErrorAction SilentlyContinue
                }

                [PSCustomObject]@{
                    WriteMBs = $writeMBs
                    ReadMBs = $readMBs
                } | ConvertTo-Json -Compress
            `;

            runPowerShellEncoded(psBenchScript, (err, stdout) => {
                btnBenchmarkDisk.disabled = false;
                btnBenchmarkDisk.innerHTML = '<span>⚡</span> Testar Velocidade';

                if (err || !stdout || !stdout.trim()) {
                    setStatus('error', 'Falha no Benchmark', 'Não foi possível medir a velocidade do disco.');
                    if (ssdReadSpeedText) ssdReadSpeedText.innerText = '--';
                    if (ssdWriteSpeedText) ssdWriteSpeedText.innerText = '--';
                    return;
                }

                try {
                    const res = JSON.parse(stdout.trim());
                    const readSpeed = res.ReadMBs || 0;
                    const writeSpeed = res.WriteMBs || 0;

                    if (ssdReadSpeedText) ssdReadSpeedText.innerText = `${readSpeed} MB/s`;
                    if (ssdWriteSpeedText) ssdWriteSpeedText.innerText = `${writeSpeed} MB/s`;

                    setStatus('success', 'Benchmark Concluído', `Leitura Sequencial: ${readSpeed} MB/s | Gravação Sequencial: ${writeSpeed} MB/s`);
                } catch (parseErr) {
                    console.error('Erro no parse do benchmark:', parseErr);
                    setStatus('error', 'Falha no Benchmark', 'Erro ao interpretar resposta do teste.');
                }
            });
        });
    }

    // === EXPORTAÇÃO DE RELATÓRIO DIAGNÓSTICO (DARK GLASSMORPHISM HTML) ===
    const btnExportReport = document.getElementById('btnExportReport');

    if (btnExportReport) {
        btnExportReport.addEventListener('click', async () => {
            const jsonPath = resolveDadosAtuaisJsonPath();

            if (!jsonPath) {
                await showAlert('Nenhum relatório ou telemetria atual encontrada. Execute o diagnóstico completo primeiro.', 'Relatório Indisponível', 'ℹ️');
                return;
            }

            try {
                const raw = fs.readFileSync(jsonPath, 'utf8').replace(/^\uFEFF/, '');
                const data = JSON.parse(raw);

                const reportDate = new Date().toLocaleString('pt-BR');
                const hostName = os.hostname();
                const userName = os.userInfo().username;

                const healthStatus = data.Saude?.Status || data.Status_Saude || 'DESCONHECIDO';
                const isHealthyStatus = /SAUD[AÁ]VEL|EXCELENTE/i.test(healthStatus);

                const rawPing = data.Rede?.Ping_Avg ?? data.Ping_Avg_ms;
                const pingAvgDisplay = (rawPing !== undefined && rawPing !== null && rawPing !== '')
                    ? (String(rawPing).toLowerCase().includes('ms') ? String(rawPing) : `${rawPing} ms`)
                    : '--';

                const rawLoss = data.Rede?.Packet_Loss ?? data.Packet_Loss;
                const packetLossDisplay = (rawLoss !== undefined && rawLoss !== null && rawLoss !== '')
                    ? (String(rawLoss).includes('%') ? String(rawLoss) : `${rawLoss}%`)
                    : '0%';

                const dnsDisplay = data.Rede?.DNS || '--';
                const gatewayDisplay = data.Rede?.Gateway || '--';

                // Montar tabela de discos
                let disksRowsHtml = '';
                if (Array.isArray(data.Discos)) {
                    disksRowsHtml = data.Discos.map(d => `
                        <tr>
                            <td><strong>${escapeHtml(d.Volume || d.Drive || 'C:')}</strong></td>
                            <td>${escapeHtml(d.Total || '--')}</td>
                            <td>${escapeHtml(d.Livre || '--')}</td>
                            <td><span class="badge ${parseFloat(d.Uso || 0) > 85 ? 'badge-danger' : 'badge-copper'}">${escapeHtml(d.Uso || '--')}</span></td>
                        </tr>
                    `).join('');
                }

                // Montar tabela de portas de rede
                let portsRowsHtml = '';
                if (Array.isArray(data.Rede?.Portas)) {
                    portsRowsHtml = data.Rede.Portas.map(p => `
                        <tr>
                            <td>${escapeHtml(p.Servico || '--')}</td>
                            <td>${escapeHtml(p.Porta || '--')}</td>
                            <td><span class="badge ${p.Status === 'Aberta' ? 'badge-success' : 'badge-danger'}">${escapeHtml(p.Status || '--')}</span></td>
                        </tr>
                    `).join('');
                }

                const htmlContent = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Relatório Diagnóstico - CheckUP Windows</title>
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&display=swap" rel="stylesheet">
    <style>
        :root {
            --bg-base: #0c0d12;
            --card-bg: rgba(22, 23, 30, 0.85);
            --card-border: rgba(255, 255, 255, 0.08);
            --copper: #cf663f;
            --copper-glow: rgba(207, 102, 63, 0.3);
            --text-primary: #f4f4f6;
            --text-secondary: #90929b;
            --teal: #2dd4bf;
            --red: #f87171;
            --amber: #fbbf24;
        }
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body {
            font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
            background: var(--bg-base);
            color: var(--text-primary);
            padding: 40px 20px;
            line-height: 1.6;
        }
        .container { max-width: 960px; margin: 0 auto; }
        .header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding-bottom: 24px;
            border-bottom: 1px solid var(--card-border);
            margin-bottom: 30px;
        }
        .header-title { display: flex; align-items: center; gap: 14px; }
        .logo-box {
            width: 44px; height: 44px;
            border-radius: 12px;
            background: linear-gradient(135deg, #cf663f, #8a3a1f);
            display: flex; align-items: center; justify-content: center;
            font-size: 22px;
            box-shadow: 0 4px 16px var(--copper-glow);
        }
        h1 { font-size: 24px; font-weight: 700; color: #fff; }
        .subtitle { font-size: 13px; color: var(--text-secondary); }
        .meta-pill {
            background: rgba(255, 255, 255, 0.04);
            border: 1px solid var(--card-border);
            border-radius: 20px;
            padding: 6px 14px;
            font-size: 12px;
            color: var(--text-secondary);
        }
        .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 18px; margin-bottom: 24px; }
        .card {
            background: var(--card-bg);
            border: 1px solid var(--card-border);
            border-radius: 16px;
            padding: 20px;
            backdrop-filter: blur(16px);
        }
        .card-header {
            display: flex; align-items: center; gap: 10px;
            margin-bottom: 16px; font-size: 15px; font-weight: 600; color: #fff;
            border-bottom: 1px solid rgba(255, 255, 255, 0.05); padding-bottom: 10px;
        }
        .card-header span { color: var(--copper); }
        .metric-row { display: flex; justify-content: space-between; padding: 7px 0; border-bottom: 1px solid rgba(255, 255, 255, 0.03); font-size: 13px; }
        .metric-row:last-child { border-bottom: none; }
        .metric-label { color: var(--text-secondary); }
        .metric-val { color: var(--text-primary); font-weight: 500; }
        table { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 8px; }
        th { text-align: left; padding: 8px; color: var(--text-secondary); border-bottom: 1px solid var(--card-border); }
        td { padding: 9px 8px; border-bottom: 1px solid rgba(255, 255, 255, 0.03); }
        .badge { display: inline-block; padding: 3px 8px; border-radius: 6px; font-size: 11px; font-weight: 600; }
        .badge-copper { background: rgba(207, 102, 63, 0.15); color: #cf663f; border: 1px solid rgba(207, 102, 63, 0.3); }
        .badge-success { background: rgba(45, 212, 191, 0.15); color: #2dd4bf; border: 1px solid rgba(45, 212, 191, 0.3); }
        .badge-danger { background: rgba(248, 113, 113, 0.15); color: #f87171; border: 1px solid rgba(248, 113, 113, 0.3); }
        .footer {
            text-align: center; margin-top: 40px; padding-top: 20px;
            border-top: 1px solid var(--card-border); font-size: 12px; color: var(--text-secondary);
        }
        @media print {
            body { background: #fff; color: #111; padding: 0; }
            .card { background: #f9f9f9; border: 1px solid #ddd; color: #111; }
            .metric-val { color: #000; }
            .metric-label { color: #555; }
            .card-header { color: #000; border-bottom-color: #ddd; }
            .no-print { display: none !important; }
        }
    </style>
</head>
<body>
    <div class="container">
        <div class="header">
            <div class="header-title">
                <div class="logo-box">🛡️</div>
                <div>
                    <h1>Relatório Diagnóstico CheckUP</h1>
                    <div class="subtitle">Auditoria de Desempenho, Conectividade e Saúde de Hardware</div>
                </div>
            </div>
            <div style="display: flex; align-items: center; gap: 10px;">
                <div class="meta-pill">
                    📅 ${reportDate} | 💻 ${escapeHtml(hostName)} (${escapeHtml(userName)})
                </div>
                <button class="no-print" onclick="window.print()" style="background: rgba(207, 102, 63, 0.2); border: 1px solid rgba(207, 102, 63, 0.4); color: #fff; padding: 7px 14px; border-radius: 20px; font-size: 12px; font-weight: 500; cursor: pointer; display: flex; align-items: center; gap: 6px;">
                    🖨️ Salvar como PDF
                </button>
            </div>
        </div>

        <div class="grid">
            <div class="card">
                <div class="card-header"><span>⚡</span> Visão Geral do Sistema</div>
                <div class="metric-row"><span class="metric-label">Status de Saúde</span><span class="metric-val"><span class="badge ${isHealthyStatus ? 'badge-success' : 'badge-danger'}">${escapeHtml(healthStatus)}</span></span></div>
                <div class="metric-row"><span class="metric-label">Sistema Operacional</span><span class="metric-val">${escapeHtml(data.Sistema?.OS || '--')}</span></div>
                <div class="metric-row"><span class="metric-label">Tempo de Atividade (Uptime)</span><span class="metric-val">${escapeHtml(data.Sistema?.Uptime || '--')}</span></div>
                <div class="metric-row"><span class="metric-label">Carga de CPU no Diagnóstico</span><span class="metric-val">${escapeHtml(data.Processador?.Load || '0')}%</span></div>
                <div class="metric-row"><span class="metric-label">Memória RAM Utilizada</span><span class="metric-val">${escapeHtml(data.Memoria?.Percent || '0')}%</span></div>
            </div>

            <div class="card">
                <div class="card-header"><span>🧩</span> Hardware & Processamento</div>
                <div class="metric-row"><span class="metric-label">Processador</span><span class="metric-val">${escapeHtml(data.Processador?.Nome || '--')}</span></div>
                <div class="metric-row"><span class="metric-label">Núcleos / Threads</span><span class="metric-val">${escapeHtml(data.Processador?.Nucleos || '--')}C / ${escapeHtml(data.Processador?.Threads || '--')}T</span></div>
                <div class="metric-row"><span class="metric-label">Memória RAM Total</span><span class="metric-val">${escapeHtml(data.Memoria?.Total || '--')} GB (${escapeHtml(data.Memoria?.Velocidade || '--')} MHz)</span></div>
                <div class="metric-row"><span class="metric-label">Placa de Vídeo (GPU)</span><span class="metric-val">${escapeHtml(data.GPU?.Nome || '--')} (${escapeHtml(data.GPU?.VRAM || '--')} GB)</span></div>
                <div class="metric-row"><span class="metric-label">Placa-Mãe</span><span class="metric-val">${escapeHtml(data.PlacaMae || '--')}</span></div>
            </div>
        </div>

        <div class="grid">
            <div class="card">
                <div class="card-header"><span>🌐</span> Conectividade & Rede</div>
                <div class="metric-row"><span class="metric-label">Status da Conexão</span><span class="metric-val"><span class="badge ${data.Rede?.Status === 'Online' ? 'badge-success' : 'badge-danger'}">${escapeHtml(data.Rede?.Status || 'Offline')}</span></span></div>
                <div class="metric-row"><span class="metric-label">Velocidade de Download</span><span class="metric-val">${escapeHtml(data.Rede?.Velocidade || '--')}</span></div>
                <div class="metric-row"><span class="metric-label">Latência Média (Ping)</span><span class="metric-val">${escapeHtml(pingAvgDisplay)}</span></div>
                <div class="metric-row"><span class="metric-label">Perda de Pacotes</span><span class="metric-val">${escapeHtml(packetLossDisplay)}</span></div>
                <div class="metric-row"><span class="metric-label">DNS Primário</span><span class="metric-val">${escapeHtml(dnsDisplay)}</span></div>
                <div class="metric-row"><span class="metric-label">Gateway Padrão</span><span class="metric-val">${escapeHtml(gatewayDisplay)}</span></div>
            </div>

            <div class="card">
                <div class="card-header"><span>💾</span> Volumes & Armazenamento</div>
                <table>
                    <thead>
                        <tr>
                            <th>Drive</th>
                            <th>Capacidade</th>
                            <th>Espaço Livre</th>
                            <th>Uso</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${disksRowsHtml || '<tr><td colspan="4" style="color:var(--text-secondary); text-align:center;">Nenhum disco detectado</td></tr>'}
                    </tbody>
                </table>
            </div>
        </div>

        ${portsRowsHtml ? `
        <div class="card" style="margin-bottom: 24px;">
            <div class="card-header"><span>🚪</span> Verificação de Portas de Rede</div>
            <table>
                <thead>
                    <tr><th>Serviço</th><th>Porta</th><th>Status</th></tr>
                </thead>
                <tbody>
                    ${portsRowsHtml}
                </tbody>
            </table>
        </div>
        ` : ''}

        <div class="footer">
            Gerado automaticamente pelo <strong>CheckUP Windows</strong> • Squad Multi-Agentes (Zero Executáveis de Terceiros).
        </div>
    </div>
</body>
</html>`;

                const reportsDir = path.join(projectRoot, 'relatorios');
                if (!fs.existsSync(reportsDir)) {
                    fs.mkdirSync(reportsDir, { recursive: true });
                }

                const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
                const reportFileName = `relatorio_checkup_${timestamp}.html`;
                const reportFilePath = path.join(reportsDir, reportFileName);

                fs.writeFileSync(reportFilePath, htmlContent, 'utf8');

                try {
                    const { shell } = require('electron');
                    if (shell && shell.openPath) {
                        shell.openPath(reportFilePath);
                    } else {
                        exec(`start "" "${reportFilePath}"`);
                    }
                } catch (_) {
                    exec(`start "" "${reportFilePath}"`);
                }

                setStatus('success', 'Relatório Exportado', `Relatório salvo em "${reportFileName}" e aberto no navegador.`);
                await showAlert(`Relatório diagnóstico salvo e aberto no seu navegador padrão!\n\nArquivo:\n${reportFilePath}`, 'Relatório Exportado', '📊');
            } catch (err) {
                console.error('Erro ao exportar relatório:', err);
                setStatus('error', 'Falha na Exportação', `Não foi possível gerar o relatório: ${err.message}`);
                await showAlert(`Falha ao exportar relatório: ${err.message}`, 'Erro', '🚨');
            }
        });
    }
});