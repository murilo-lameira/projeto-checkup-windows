// =====================================================================
// CheckUP Windows - Renderer: Histórico (CPU/RAM e linha do tempo de alertas)
// Script clássico (sandbox, sem require). Funções e estado são globais compartilhados entre os
// scripts de src/renderer/ (ordem em index.html); o boot da área roda no DOMContentLoaded.
// =====================================================================
let cpuRamChart, alertsChart;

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

    async function loadAndRenderHistory() {
        // O processo principal procura o historico_checkup.json (perfil e pastas antigas do app)
        let rawData = null;
        try { rawData = await checkupAPI.readHistory(); } catch (_) { rawData = null; }
        const cpuRamEl = document.querySelector("#cpuRamChart");
        const alertsEl = document.querySelector("#pingHealthChart");

        if (typeof rawData !== 'string') {
            if (cpuRamEl) cpuRamEl.innerHTML = '<p style="color:var(--text-subtle); text-align:center; padding-top:60px;">Arquivo de histórico não encontrado.</p>';
            if (alertsEl) alertsEl.innerHTML = '<p style="color:var(--text-subtle); text-align:center; padding-top:60px;">Aguardando diagnósticos...</p>';
            return;
        }

        try {
            let data = parseHistoryData(rawData);

            if (!Array.isArray(data) || data.length === 0) {
                if (cpuRamEl) cpuRamEl.innerHTML = '<p style="color:var(--text-subtle); text-align:center; padding-top:60px;">Nenhum registro encontrado no histórico.</p>';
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
                barColors.push(diag.isAlert ? '#ef4444' : 'rgba(16, 185, 129, 0.25)');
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
                    fontFamily: 'Geist, sans-serif',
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
                    labels: { style: { colors: '#8f8e96', fontSize: '11px' } },
                    tickAmount: 8
                },
                yaxis: {
                    min: 0,
                    max: 100,
                    labels: {
                        style: { colors: '#8f8e96', fontSize: '11px' },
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
                    labels: { colors: '#d4d4d8' }
                }
            };

            // 2. Gráfico Inferior: Linha do Tempo de Alertas
            const alertsOptions = {
                series: [{ name: 'Status', data: alertSeverities }],
                chart: {
                    type: 'bar',
                    width: '100%',
                    height: '100%',
                    fontFamily: 'Geist, sans-serif',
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
                        fontFamily: 'Geist, sans-serif',
                        fontWeight: 600,
                        colors: ['#ef4444']
                    },
                    background: {
                        enabled: false
                    }
                },
                xaxis: {
                    categories: dates,
                    labels: { style: { colors: '#8f8e96', fontSize: '11px' } },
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
                            const reasonsHtml = diag.reasons.map(r => `<div style="color: #fca5a5; font-size: 12px; margin-top: 3px;">• ${escapeHtml(r)}</div>`).join('');
                            return `
                                <div style="background: rgba(18, 16, 20, 0.96); border: 1px solid var(--red-40); border-radius: 10px; padding: 12px 14px; box-shadow: 0 10px 30px var(--black-60); font-family: var(--font-body); min-width: 220px; backdrop-filter: blur(10px);">
                                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; border-bottom: 1px solid var(--white-08); padding-bottom: 5px;">
                                        <span style="font-size: 11px; color: var(--text-muted); font-weight: 500;">${dateFormatted}</span>
                                        <span style="font-size: 11px; font-weight: 700; color: var(--white); background: var(--red-critical); padding: 2px 6px; border-radius: 4px;">ALERTA</span>
                                    </div>
                                    <div style="font-size: 12px; font-weight: 600; color: var(--text-primary); margin-bottom: 4px;">Ocorrências Detectadas:</div>
                                    ${reasonsHtml}
                                    <div style="margin-top: 8px; padding-top: 6px; border-top: 1px solid var(--white-06); display: flex; justify-content: space-between; font-size: 11px; color: var(--text-subtle);">
                                        <span>CPU: <strong style="color:var(--text-secondary)">${safeCpu}%</strong></span>
                                        <span>RAM: <strong style="color:var(--text-secondary)">${safeRam}%</strong></span>
                                        <span>Ping: <strong style="color:var(--text-secondary)">${safePing}ms</strong></span>
                                    </div>
                                </div>
                            `;
                        } else {
                            return `
                                <div style="background: rgba(18, 16, 20, 0.96); border: 1px solid var(--emerald-30); border-radius: 10px; padding: 10px 14px; box-shadow: 0 8px 24px var(--black-60); font-family: var(--font-body); min-width: 200px; backdrop-filter: blur(10px);">
                                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; border-bottom: 1px solid var(--white-08); padding-bottom: 5px;">
                                        <span style="font-size: 11px; color: var(--text-muted); font-weight: 500;">${dateFormatted}</span>
                                        <span style="font-size: 11px; font-weight: 700; color: var(--emerald-healthy); background: var(--emerald-15); padding: 2px 6px; border-radius: 4px;">ESTÁVEL</span>
                                    </div>
                                    <div style="font-size: 12px; color: #a7f3d0;">✅ Sistema Saudável (Sem anomalias)</div>
                                    <div style="margin-top: 6px; padding-top: 5px; border-top: 1px solid var(--white-06); display: flex; justify-content: space-between; font-size: 11px; color: var(--text-subtle);">
                                        <span>CPU: <strong style="color:var(--text-secondary)">${safeCpu}%</strong></span>
                                        <span>RAM: <strong style="color:var(--text-secondary)">${safeRam}%</strong></span>
                                        <span>Ping: <strong style="color:var(--text-secondary)">${safePing}ms</strong></span>
                                    </div>
                                </div>
                            `;
                        }
                    }
                }
            };

            // Reabrir a aba atualiza os gráficos existentes (sem recriar o SVG)
            if (cpuRamEl) {
                if (!(cpuRamChart && cpuRamChart.el === cpuRamEl)) cpuRamEl.innerHTML = '';
                cpuRamChart = ckUpsertChart(cpuRamChart, cpuRamEl, cpuRamOptions);
            }

            if (alertsEl) {
                if (!(alertsChart && alertsChart.el === alertsEl)) alertsEl.innerHTML = '';
                alertsChart = ckUpsertChart(alertsChart, alertsEl, alertsOptions);
            }

        } catch (err) {
            if (cpuRamEl) {
                cpuRamEl.innerHTML = `<p style="color:var(--red-soft); text-align:center; padding-top:50px;">Erro ao processar dados do histórico: ${escapeHtml(err.message)}</p>`;
            }
        }
    }

CK_BOOT.push(function historicoBoot() {
// === RENDERIZAÇÃO DO HISTÓRICO (CPU/RAM + LINHA DO TEMPO DE ALERTAS) ===
    cpuRamChart = null;
    alertsChart = null;
});
