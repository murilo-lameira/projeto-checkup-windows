// =====================================================================
// CheckUP Windows - Renderer: Programas instalados, benchmark de disco e relatório exportado
// Script clássico (sandbox, sem require). Funções e estado são globais compartilhados entre os
// scripts de src/renderer/ (ordem em index.html); o boot da área roda no DOMContentLoaded.
// =====================================================================
let programSearchInput, btnRefreshPrograms, programsTableBody, programsCountText, programIconCache, defaultAppIcon, btnBenchmarkDisk, ssdReadSpeedText, ssdWriteSpeedText, btnExportReport;

    // Lista vem do processo principal com um id opaco por entrada; caminhos de ícone e comandos de
    // desinstalação ficam no main (o renderer nunca envia caminho nem comando)
    function loadInstalledPrograms() {
        setAppLockState(true, 'Localizando softwares instalados...');
        if (programsCountText) {
            programsCountText.innerText = 'Consultando registro do Windows via PowerShell...';
        }

        checkupAPI.listInstalledApps().catch((err) => ({ ok: false, error: err && err.message ? err.message : 'Falha ao consultar o Registro.' })).then((res) => {
            setAppLockState(false);

            if (!res || !res.ok) {
                if (res && res.parseError) {
                    if (programsTableBody) {
                        programsTableBody.innerHTML = `
                        <tr>
                            <td colspan="4" class="programs-empty-cell" style="color: #f87171;">
                                Erro ao interpretar retorno do Windows.
                            </td>
                        </tr>
                    `;
                    }
                    return;
                }
                const message = (res && res.error) ? String(res.error) : 'Falha ao consultar o Registro.';
                if (programsTableBody) {
                    programsTableBody.innerHTML = `
                        <tr>
                            <td colspan="4" class="programs-empty-cell" style="color: #f87171;">
                                Falha ao carregar programas: ${escapeHtml(message)}
                            </td>
                        </tr>
                    `;
                }
                if (programsCountText) {
                    programsCountText.innerText = 'Erro na leitura de programas.';
                }
                setStatus('error', 'Falha ao Listar Programas', message);
                return;
            }

            installedProgramsList = Array.isArray(res.list) ? res.list : [];
            renderProgramsTable(installedProgramsList);
            setStatus('info', 'Softwares Carregados', `${installedProgramsList.length} programas instalados encontrados.`);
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
            const iconKey = typeof prog.id === 'string' ? prog.id : '';
            const hasCached = iconKey && programIconCache.has(iconKey);
            const initialIconSrc = hasCached ? (programIconCache.get(iconKey) || defaultAppIcon) : defaultAppIcon;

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

            if (iconKey && !hasCached) {
                checkupAPI.getAppIcon(iconKey).then(dataUrl => {
                    const okUrl = typeof dataUrl === 'string' && dataUrl.startsWith('data:image/') ? dataUrl : '';
                    programIconCache.set(iconKey, okUrl);
                    if (okUrl) {
                        const imgEl = tr.querySelector('.program-icon');
                        if (imgEl) imgEl.src = okUrl;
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
    // Desinstalação: o main separa executável e argumentos (sem cmd /c) a partir da entrada do
    // Registro guardada na última listagem; o renderer só passa o id e mostra o plano.
    // ---------------------------------------------------------
    async function uninstallProgram(prog) {
        if (!prog || !prog.Name || typeof prog.id !== 'string') return;

        const safeName = String(prog.Name).replace(/[\r\n]/g, '').trim();
        let plan = null;
        try { plan = await checkupAPI.planUninstall(prog.id); } catch (_) { plan = null; }
        if (!plan) plan = { error: 'Não foi possível montar o comando de desinstalação.' };

        if (plan.blocked === 'hkcu-elevated') {
            setStatus('warning', 'Desinstalação Bloqueada', `"${safeName}": ${plan.error}`);
            await showAlert(plan.error, 'Desinstalação Bloqueada', 'ℹ️');
            return;
        }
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

        let res = null;
        try { res = await checkupAPI.uninstall(prog.id); } catch (_) { res = null; }
        setAppLockState(false);
        const code = res && typeof res.code === 'number' ? res.code : 1;
        // 3010/1641 = MSI concluído com reinício pendente
        const ok = code === 0 || code === 3010 || code === 1641;

        if (!ok) {
            const detail = res && res.error && res.code === null
                ? res.error
                : (code === 1223 ? 'Permissão de Administrador recusada no prompt UAC.' : `O desinstalador terminou com código ${code}.`);
            setStatus('error', 'Falha na Desinstalação', `Não foi possível desinstalar "${safeName}". ${detail}`);
            await showAlert(`Erro ao tentar desinstalar "${safeName}".\n\n${detail}`, 'Falha na Desinstalação', '🚨');
        } else {
            setStatus('success', 'Desinstalação Concluída', `"${safeName}" foi enviado para desinstalação.`);
            await showAlert(`"${safeName}" foi desinstalado com sucesso ou o desinstalador foi finalizado.`, 'Desinstalação Concluída', '✅');
            loadInstalledPrograms();
        }
    }

CK_BOOT.push(function programasRelatorioBoot() {
    // === GESTOR E DESINSTALADOR NATIVO DE PROGRAMAS ===
    programSearchInput = document.getElementById('programSearchInput');
    btnRefreshPrograms = document.getElementById('btnRefreshPrograms');
    programsTableBody = document.getElementById('programsTableBody');
    programsCountText = document.getElementById('programsCountText');

    if (programSearchInput) {
        programSearchInput.addEventListener('input', filterPrograms);
    }

    if (btnRefreshPrograms) {
        btnRefreshPrograms.addEventListener('click', () => {
            loadInstalledPrograms();
        });
    }

    programIconCache = new Map();
    defaultAppIcon = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' width='22' height='22' fill='none' stroke='%23cf663f' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z'%3E%3C/path%3E%3Cpolyline points='3.27 6.96 12 12.01 20.73 6.96'%3E%3C/polyline%3E%3Cline x1='12' y1='22.08' x2='12' y2='12'%3E%3C/line%3E%3C/svg%3E";

    // === BENCHMARK NATIVO DE VELOCIDADE DE DISCO (POWERSHELL FILESTREAM) ===
    btnBenchmarkDisk = document.getElementById('btnBenchmarkDisk');
    ssdReadSpeedText = document.getElementById('ssdReadSpeedText');
    ssdWriteSpeedText = document.getElementById('ssdWriteSpeedText');

    if (btnBenchmarkDisk) {
        btnBenchmarkDisk.addEventListener('click', () => {
            if (btnBenchmarkDisk.disabled) return;

            btnBenchmarkDisk.disabled = true;
            btnBenchmarkDisk.innerHTML = '<span>⚡</span> Testando...';
            if (ssdReadSpeedText) ssdReadSpeedText.innerText = 'Medindo...';
            if (ssdWriteSpeedText) ssdWriteSpeedText.innerText = 'Medindo...';

            setStatus('action', 'Benchmark de Disco', 'Testando leitura e gravação sequencial sem cache do Windows (256 MB)...');

            // Arquivo de 256 MB em %LOCALAPPDATA%CheckUPench, gravado e lido com NO_BUFFERING/WRITE_THROUGH
            // (mede o disco, não o cache) e apagado no fim. No main; recusado com o app elevado.
            checkupAPI.runDiskBenchmark().catch(() => ({ ok: false })).then((res) => {
                btnBenchmarkDisk.disabled = false;
                btnBenchmarkDisk.innerHTML = '<span>⚡</span> Testar Velocidade';

                if (!res || !res.ok) {
                    setStatus('error', 'Falha no Benchmark', res && res.parseError ? 'Erro ao interpretar resposta do teste.' : ((res && res.error) || 'Não foi possível medir a velocidade do disco.'));
                    if (ssdReadSpeedText) ssdReadSpeedText.innerText = '--';
                    if (ssdWriteSpeedText) ssdWriteSpeedText.innerText = '--';
                    return;
                }

                try {
                    const readSpeed = res.ReadMBs || 0;
                    const writeSpeed = res.WriteMBs || 0;

                    if (ssdReadSpeedText) ssdReadSpeedText.innerText = `${readSpeed} MB/s`;
                    if (ssdWriteSpeedText) ssdWriteSpeedText.innerText = `${writeSpeed} MB/s`;

                    setStatus('success', 'Benchmark Concluído', `Leitura Sequencial: ${readSpeed} MB/s | Gravação Sequencial: ${writeSpeed} MB/s (${res.sizeMB || 256} MB, sem cache)`);
                } catch (parseErr) {
                    console.error('Erro no parse do benchmark:', parseErr);
                    setStatus('error', 'Falha no Benchmark', 'Erro ao interpretar resposta do teste.');
                }
            });
        });
    }

    // === EXPORTAÇÃO DE RELATÓRIO DIAGNÓSTICO (DARK GLASSMORPHISM HTML) ===
    btnExportReport = document.getElementById('btnExportReport');

    if (btnExportReport) {
        btnExportReport.addEventListener('click', async () => {
            let rawJson = null;
            try { rawJson = await checkupAPI.readDiagnosticData(); } catch (_) { rawJson = null; }

            if (typeof rawJson !== 'string' || !rawJson.trim()) {
                await showAlert('Nenhum relatório ou telemetria atual encontrada. Execute o diagnóstico completo primeiro.', 'Relatório Indisponível', 'ℹ️');
                return;
            }

            try {
                const data = JSON.parse(rawJson.replace(/^\uFEFF/, ''));

                const reportDate = new Date().toLocaleString('pt-BR');
                const sysInfo = (await getSystemInfoCached()) || {};
                const hostName = String(sysInfo.hostname || '--');
                const userName = String(sysInfo.userName || '--');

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

                // Auditoria das rotinas (o que rodou, quando, resultado, MB medidos/contados)
                let auditRowsHtml = '';
                try {
                    const audit = await checkupAPI.listAudit(100);
                    if (Array.isArray(audit) && audit.length) {
                        const mbTxt = (e) => (Number.isFinite(e.measuredMB) && e.measuredMB !== null ? `${e.measuredMB} MB (medido)` : (Number.isFinite(e.countedMB) && e.countedMB !== null ? `${e.countedMB} MB (contado)` : '--'));
                        auditRowsHtml = audit.slice().reverse().map((e) => `
                        <tr>
                            <td>${escapeHtml(new Date(e.time).toLocaleString('pt-BR'))}</td>
                            <td>${escapeHtml(e.rotina)}${e.modo ? ` (${escapeHtml(e.modo)})` : ''}${e.elevated ? ' [admin]' : ''}</td>
                            <td><span class="badge ${e.outcome === 'done' ? 'badge-success' : (['warning', 'partial', 'cancelled'].includes(e.outcome) ? 'badge-copper' : 'badge-danger')}">${escapeHtml(e.outcome)}</span></td>
                            <td>${escapeHtml(mbTxt(e))}</td>
                            <td>${escapeHtml(e.msg)}</td>
                        </tr>`).join('');
                    }
                } catch (_) { auditRowsHtml = ''; }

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
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
    <title>Relatório Diagnóstico - CheckUP Windows</title>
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
            font-family: 'Segoe UI Variable Text', 'Segoe UI', system-ui, -apple-system, BlinkMacSystemFont, Roboto, 'Helvetica Neue', Arial, sans-serif;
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

        <div class="card" style="margin-bottom: 24px;">
            <div class="card-header"><span>🧾</span> Auditoria das Rotinas</div>
            <table>
                <thead>
                    <tr><th>Quando</th><th>Rotina</th><th>Resultado</th><th>Espaço</th><th>Detalhe</th></tr>
                </thead>
                <tbody>
                    ${auditRowsHtml || '<tr><td colspan="5" style="color:var(--text-secondary); text-align:center;">Nenhuma rotina registrada</td></tr>'}
                </tbody>
            </table>
        </div>

        <div class="footer">
            Gerado automaticamente pelo <strong>CheckUP Windows</strong> • Squad Multi-Agentes (Zero Executáveis de Terceiros).
        </div>
    </div>
</body>
</html>`;

                // O main grava em %USERPROFILE%\checkup_relatorios e abre no navegador padrão
                const saved = await checkupAPI.saveAndOpenReport(htmlContent);
                if (saved && saved.elevatedApp) {
                    // App elevado: o main não grava nem abre arquivos no perfil (mensagem amigável)
                    setStatus('warning', 'Exportação Indisponível', saved.error);
                    await showAlert(saved.error, 'Exportação Indisponível', 'ℹ️');
                    return;
                }
                if (!saved || !saved.ok) throw new Error((saved && saved.error) || 'o processo principal não conseguiu gravar o arquivo');
                const reportFileName = String(saved.fileName || 'relatorio_checkup.html');
                const reportFilePath = String(saved.filePath || reportFileName);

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
