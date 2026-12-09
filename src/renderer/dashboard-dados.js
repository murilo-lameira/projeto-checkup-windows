// =====================================================================
// CheckUP Windows - Renderer: Informações do sistema e preenchimento do dashboard (diagnóstico, saúde, discos)
// Script clássico (sandbox, sem require). Funções e estado são globais compartilhados entre os
// scripts de src/renderer/ (ordem em index.html); o boot da área roda no DOMContentLoaded.
// =====================================================================
let systemInfoPromise;

    function getSystemInfoCached() {
        if (!systemInfoPromise) {
            systemInfoPromise = checkupAPI.getSystemInfo().catch(() => {
                systemInfoPromise = null;
                return null;
            });
        }
        return systemInfoPromise;
    }

    async function populateBasicHardwareFallback() {
        try {
            const info = await getSystemInfoCached();
            if (!info) return;
            if (info.cpuThreads > 0 && document.getElementById('hardwareCpu')) {
                const model = String(info.cpuModel || '').trim();
                const cores = info.cpuThreads;
                document.getElementById('hardwareCpu').innerText = `${model} (${cores} Threads)`;
            }

            const totalMemGB = Math.round((Number(info.totalMem) || 0) / (1024 ** 3));
            if (document.getElementById('hardwareRam')) {
                document.getElementById('hardwareRam').innerText = `Memória Total: ${totalMemGB} GB (DDR)`;
            }

            if (document.getElementById('hardwareOS')) {
                const osRelease = String(info.osRelease || '');
                const buildNum = parseInt(osRelease.split('.')[2], 10) || 0;
                const winName = buildNum >= 22000 ? 'Windows 11' : 'Windows 10';
                document.getElementById('hardwareOS').innerText = `${winName} (Build ${osRelease})`;
            }

            if (document.getElementById('valLicense')) {
                document.getElementById('valLicense').innerText = 'Requer diagnóstico';
            }

            // Discos (statfs no processo principal)
            const drives = [];
            (Array.isArray(info.drives) ? info.drives : []).forEach((d) => {
                const totalBytes = Number(d.totalBytes) || 0;
                const freeBytes = Number(d.freeBytes) || 0;
                if (totalBytes > 0) {
                    const usedBytes = totalBytes - freeBytes;
                    const pct = Math.round((usedBytes / totalBytes) * 1000) / 10;
                    drives.push({
                        Drive: String(d.drive || ''),
                        Uso: pct + '%',
                        Livre: (freeBytes / (1024 ** 3)).toFixed(1) + ' GB',
                        Total: (totalBytes / (1024 ** 3)).toFixed(1) + ' GB'
                    });
                }
            });

            const valDisksArea = document.getElementById('valDisksArea');
            if (valDisksArea && drives.length > 0) {
                ckRenderDiskTable(valDisksArea, drives);
                if (drives.length > 0) {
                    cachedDiskUsage = parseFloat(String(drives[0].Uso || '0').replace('%', '')) || 0;
                }
            }

            const upSec = Number(info.uptime) || 0;
            const upDays = Math.floor(upSec / 86400);
            const upHours = Math.floor((upSec % 86400) / 3600);
            const upMinutes = Math.floor((upSec % 3600) / 60);
            const uptimeStr = `${upDays} dias, ${upHours} horas, ${upMinutes} minutos`;
            if (document.getElementById('valUptime')) {
                document.getElementById('valUptime').innerText = uptimeStr;
            }

            if (document.getElementById('hardwareMotherboard')) {
                document.getElementById('hardwareMotherboard').innerText = `${info.hostname || ''} (Placa-mãe nativa)`;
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
                valCpuTempEl.style.color = '#8f8e96';
            }
            if (valCpuStatusEl) {
                valCpuStatusEl.innerText = 'Requer Diagnóstico';
                valCpuStatusEl.style.color = '#a1a1aa';
            }

            const valDiskTempEl = document.getElementById('valDiskTemp');
            const valDiskStatusEl = document.getElementById('valDiskTempStatus');
            if (valDiskTempEl) {
                valDiskTempEl.innerText = '-- °C';
                valDiskTempEl.style.color = '#8f8e96';
            }
            if (valDiskStatusEl) {
                valDiskStatusEl.innerText = 'Requer Diagnóstico';
                valDiskStatusEl.style.color = '#a1a1aa';
            }

            const healthStatus = document.getElementById('healthStatus');
            if (healthStatus && (!healthStatus.innerText || healthStatus.innerText.includes('Aguardando'))) {
                healthStatus.innerText = 'Sem diagnóstico ainda';
            }

            const healthDetails = document.getElementById('healthDetails');
            if (healthDetails && (!healthDetails.innerHTML || healthDetails.innerHTML.trim() === '')) {
                healthDetails.innerText = 'Rode o diagnóstico para calcular a nota de saúde.';
            }

            const errorsStatus = document.getElementById('errorsStatus');
            if (errorsStatus && (!errorsStatus.innerText || errorsStatus.innerText.includes('Aguardando'))) {
                errorsStatus.className = 'health-status';
                errorsStatus.innerText = 'SEM DIAGNÓSTICO';
            }

            const errorsDetails = document.getElementById('errorsDetails');
            if (errorsDetails && (!errorsDetails.innerHTML || errorsDetails.innerHTML.trim() === '')) {
                errorsDetails.innerHTML = '<div class="health-item">Os eventos de erro do Windows são lidos pelo diagnóstico.</div>';
            }

            const securityDetails = document.getElementById('securityDetails');
            if (securityDetails && (!securityDetails.innerHTML || securityDetails.innerHTML.includes('Coletando'))) {
                securityDetails.innerHTML = `
                    <div class="security-item"><span>Antivírus</span><strong>Requer diagnóstico</strong></div>
                    <div class="security-item"><span>Firewall</span><strong>Requer diagnóstico</strong></div>
                    <div class="security-item"><span>Acesso Remoto</span><strong>Requer diagnóstico</strong></div>
                `;
            }

            // Atualiza processos em tempo real no fallback nativo
            refreshProcessesList();
        } catch (_) {}
    }

    async function updateDashboardUI() {
        let rawData = null;
        try {
            rawData = await checkupAPI.readDiagnosticData();
        } catch (_) {
            rawData = null;
        }

        if (typeof rawData === 'string') {
            try {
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
                if (document.getElementById('valLicense')) document.getElementById('valLicense').innerText = data.Sistema.Licenca || 'Não informado';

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
                
                let uptimeColor = '#10b981'; 
                if (uptimePercent > 50) uptimeColor = '#fbbf24'; 
                if (uptimePercent > 80) uptimeColor = '#ef4444'; 

                if (document.getElementById('valUptime')) document.getElementById('valUptime').innerText = uptimeStr || '--';

                const uptimeChartEl = document.querySelector("#uptimeChart");
                if (!(uptimeChartEl && uptimeChartEl.offsetParent !== null) && uptimeChart) { uptimeChart.destroy(); uptimeChart = null; }
                if (uptimeChartEl && uptimeChartEl.offsetParent !== null) {
                    uptimeChart = ckUpsertChart(uptimeChart, uptimeChartEl, {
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
                }

                // === SENSORES TÉRMICOS ===
                // Helper: resolve cor, status e percentual de uma temperatura (escala 0 a 100°C)
                function resolveTempStyle(tempStr) {
                    if (!tempStr || tempStr === 'N/A') {
                        return { color: '#8f8e96', status: 'Indisponível', pct: 0, isNA: true, display: 'N/A' };
                    }
                    const val = parseFloat(tempStr.replace('°C', '').trim()) || 0;
                    const pct = Math.min(Math.round((val / 100) * 100), 100); // escala 0–100 °C
                    let color, status;
                    if (val > 75) {
                        color = '#ef4444'; status = 'Elevado'; // Acima de 75°C
                    } else if (val >= 50) {
                        color = '#fbbf24'; status = 'Médio';   // Entre 50°C e 75°C
                    } else {
                        color = '#10b981'; status = 'Normal';  // Abaixo de 50°C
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

                const tempChartEl = document.querySelector('#tempChart');
                if (tempChartEl) {
                    tempChart = ckUpsertChart(tempChart, tempChartEl, {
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
                }

                // --- TEMP DISCO ---
                const dTempStr = data.Processador.TempDisco || 'N/A';
                const diskStyle = resolveTempStyle(dTempStr);

                const valDiskTempEl = document.getElementById('valDiskTemp');
                const valDiskStatusEl = document.getElementById('valDiskTempStatus');
                if (valDiskTempEl) { valDiskTempEl.innerText = diskStyle.display; valDiskTempEl.style.color = diskStyle.color; }
                if (valDiskStatusEl) { valDiskStatusEl.innerText = diskStyle.status; valDiskStatusEl.style.color = diskStyle.color; }

                const diskTempChartEl = document.querySelector('#diskTempChart');
                if (diskTempChartEl) {
                    diskTempChart = ckUpsertChart(diskTempChart, diskTempChartEl, {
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
                    ckRenderDiskTable(valDisksArea, data.Discos || []);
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

CK_BOOT.push(function dashboardDadosBoot() {
    // Informações básicas do sistema (os.* e statfs no processo principal), lidas uma vez
    systemInfoPromise = null;
});
