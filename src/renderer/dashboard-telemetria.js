// =====================================================================
// CheckUP Windows - Renderer: Abas, atalhos do dashboard, gráficos de telemetria, trava de carregamento e status
// Script clássico (sandbox, sem require). Funções e estado são globais compartilhados entre os
// scripts de src/renderer/ (ordem em index.html); o boot da área roda no DOMContentLoaded.
// =====================================================================
let navTabs, btnCopySpecs, btnRetest, btnQuickMaint, btnHeaderExport, navigateToTab, btnIgnoreAllAnomalies, activeSchedulesDiv, radialOptions, networkOptions, radialChartElement, networkChartElement, cachedDiskUsage, appLockSafetyTimeout;

    // Rede: bytes vindos do PowerShell persistente do main (sem netstat). Pausado com o overlay.
    function updateNetworkFromTelemetry(sample) {
        if (isAppPaused || !sample || sample.rx === null || sample.tx === null) return;
        try {
            const totalBytes = Number(sample.rx) + Number(sample.tx);
            if (!Number.isFinite(totalBytes)) return;
            const now = Number(sample.netTime) || Date.now();
            if (previousNetworkSampleTime !== null && now === previousNetworkSampleTime) return; // amostra repetida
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
    // Telemetria empurrada pelo main a cada 2 s (canal checkup:telemetry). O main para de enviar
    // com a janela oculta/minimizada; aqui só congela enquanto o overlay de carregamento estiver ativo.
    function handleTelemetry(metrics) {
        window.__ckTelemetryTicks = (window.__ckTelemetryTicks || 0) + 1;
        if (isAppPaused || !metrics) return;
        try {
            updateNetworkFromTelemetry(metrics);
            const cpuValue = Number(metrics.cpu) || 0;
            const totalMem = Number(metrics.totalMem) || 0;
            const freeMem = Number(metrics.freeMem) || 0;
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

            const netInfo = metrics.net || { isUp: false, connType: 'Desconectado' };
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

CK_BOOT.push(function dashboardTelemetriaBoot() {
    navTabs = document.querySelectorAll('.nav-tab');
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
                } else if (targetId === 'antivirusPage') {
                    setTimeout(loadAntivirusPage, 50);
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
    btnCopySpecs = document.getElementById('btnCopySpecs');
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
                btnCopySpecs.innerHTML = '<span class="material-symbols-outlined" style="font-size: 15px; color: var(--emerald-healthy);">check</span> <span style="color: var(--emerald-healthy);">Copiado!</span>';
                setStatus('success', 'Especificações Copiadas', 'Especificações copiadas para a área de transferência!');
                setTimeout(() => {
                    btnCopySpecs.innerHTML = originalHtml;
                }, 2500);
            }).catch(() => {
                setStatus('warning', 'Aviso de Área de Transferência', 'Não foi possível copiar para a área de transferência.');
            });
        });
    }

    btnRetest = document.getElementById('btnRetest');
    if (btnRetest) {
        btnRetest.addEventListener('click', () => {
            if (btnCheckup) btnCheckup.click();
        });
    }

    btnQuickMaint = document.getElementById('btnQuickMaint');
    if (btnQuickMaint) {
        btnQuickMaint.addEventListener('click', () => {
            if (btnFullMaintenance) btnFullMaintenance.click();
        });
    }

    btnHeaderExport = document.getElementById('btnHeaderExport');
    if (btnHeaderExport) {
        btnHeaderExport.addEventListener('click', () => {
            const btnExp = document.getElementById('btnExportReport');
            if (btnExp) btnExp.click();
        });
    }

    navigateToTab = (tabId) => {
        const tab = document.querySelector(`.nav-tab[data-target="${tabId}"]`);
        if (tab) tab.click();
    };
    document.getElementById('btnRecStartup')?.addEventListener('click', () => navigateToTab('otimizacaoPage'));
    document.getElementById('btnRecEnergy')?.addEventListener('click', () => navigateToTab('otimizacaoPage'));
    document.getElementById('btnRecShield')?.addEventListener('click', () => navigateToTab('otimizacaoPage'));

    btnIgnoreAllAnomalies = document.getElementById('btnIgnoreAllAnomalies');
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
                    emptyMsg.style.cssText = 'color: var(--text-muted); font-size: 12px; text-align: center; padding: 18px 8px;';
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
    
    activeSchedulesDiv = document.getElementById('activeSchedules');

    radialOptions = {
        series: [0, 0, 0],
        labels: ['CPU', 'RAM', 'Disco (C:)'],
        chart: {
            width: '100%',
            height: '100%', 
            type: 'radialBar',
            fontFamily: 'Geist, sans-serif',
            parentHeightOffset: 0,
            redrawOnParentResize: true,
            redrawOnWindowResize: true,
            animations: { enabled: false }
        },
        colors: ['#ef4444', '#a855f7', '#fbbf24'],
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
                        color: '#8f8e96',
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

    networkOptions = {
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
        colors: ['#10b981'], 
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

    radialChartElement = document.querySelector('#radialChart');
    if (radialChartElement) {
        sysChart = new ApexCharts(radialChartElement, radialOptions);
        sysChart.render();
        setStatus('info', 'Sistema Pronto', 'Aguardando inicialização da telemetria...');
    }

    networkChartElement = document.querySelector('#networkChart');
    if (networkChartElement) {
        networkChart = new ApexCharts(networkChartElement, networkOptions);
        networkChart.render();
    }

    cachedDiskUsage = 0;

    // Sem setInterval de coleta: o main empurra a telemetria (e para quando a janela some)
    checkupAPI.onTelemetry(handleTelemetry);
    updateDashboardUI(); // Carrega imediatamente os dados e processos já existentes em cache

    appLockSafetyTimeout = null;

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
});
