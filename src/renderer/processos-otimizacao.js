// =====================================================================
// CheckUP Windows - Renderer: Processos, inicialização, disco, limpeza profunda, escudo e diagnóstico
// Script clássico (sandbox, sem require). Funções e estado são globais compartilhados entre os
// scripts de src/renderer/ (ordem em index.html); o boot da área roda no DOMContentLoaded.
// =====================================================================
let CRITICAL_PROCESS_NAMES, btnRefreshProcesses, btnRefreshStartup, startupTableBody, btnOptimizeSSD, btnRestoreShield, btnTriggerReparo, btnDeepClean, PROFILE_ROUTINES, ELEVATED_ROUTINES, ELEVATED_APP_PROFILE_HINT, appElevatedPromise;
    // === GERENCIADOR DE PROCESSOS (FINALIZAR / ATUALIZAR) ===
    function renderProcessesTable(processList) {
        const valProcessesArea = document.getElementById('valProcessesArea');
        if (!valProcessesArea) return;

        if (!processList || processList.length === 0) {
            valProcessesArea.innerHTML = '<table><tr><td colspan="4" style="text-align: center; padding: 15px; color: var(--text-subtle); font-style: italic;">Nenhum processo detectado</td></tr></table>';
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
                    <td style="font-weight: 500; color: var(--white);" title="${safeName}">${safeName}</td>
                    <td style="color: var(--text-muted); font-family: monospace;">${safePid}</td>
                    <td style="color: var(--amber-warning); font-weight: 600;">${safeRam} MB</td>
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

    function isCriticalProcessName(procName) {
        const base = String(procName || '').trim().toLowerCase().replace(/\.exe$/, '');
        return base !== '' && CRITICAL_PROCESS_NAMES.has(base);
    }

    async function killProcess(pid, name) {
        if (!pid) return;
        const cleanPid = parseInt(pid, 10);
        if (isNaN(cleanPid) || cleanPid <= 0) return;

        const safeName = String(name || '').replace(/[\r\n"']/g, '');

        // Denylist de processos críticos do Windows: confere o nome exibido e o nome real do PID
        // (o processo principal recheca a denylist com o nome real antes de encerrar)
        let realImageName = '';
        let mainSaysCritical = false;
        try {
            const info = await checkupAPI.inspectProcess(cleanPid);
            realImageName = info && typeof info.imageName === 'string' ? info.imageName : '';
            // O main também marca processos protegidos (PPL) e de antivírus/segurança
            mainSaysCritical = !!(info && info.critical);
        } catch (_) {
            realImageName = '';
        }
        // Falha fechada: sem o nome real do PID não há como garantir que não é um processo crítico
        if (!realImageName) {
            showToast('warning', 'Processo Não Verificado', `Não foi possível confirmar o nome real do PID ${cleanPid} (processo já encerrado ou sem acesso). Por segurança, o CheckUP não vai encerrá-lo.`);
            return;
        }
        if (cleanPid === 4 || mainSaysCritical || isCriticalProcessName(safeName) || isCriticalProcessName(realImageName)) {
            showToast('warning', 'Processo Protegido', `"${safeName || realImageName}" é um processo crítico do Windows ou de segurança (antivírus/protegido) e não pode ser encerrado pelo CheckUP.`);
            return;
        }

        const confirmKill = await showConfirm(`Deseja realmente encerrar o processo "${safeName}" (PID: ${cleanPid})?\n\nEssa ação fechará o aplicativo forçadamente.`, 'Encerrar Processo', '⚠️');
        if (!confirmKill) return;

        setStatus('action', 'Encerrando Processo', `Finalizando "${safeName}" (PID: ${cleanPid})...`);

        // O main confere nome + hora de criação e encerra pelo mesmo handle; sem permissão, repete elevado (UAC)
        let res = null;
        try { res = await checkupAPI.killProcess(cleanPid); } catch (_) { res = null; }
        const result = res && res.result;
        if (result === 'ok') {
            setStatus('success', 'Processo Finalizado', `"${safeName}" (PID: ${cleanPid}) foi encerrado com êxito.`);
            setTimeout(refreshProcessesList, 1000);
        } else if (result === 'protected') {
            showToast('warning', 'Processo Protegido', `"${safeName || realImageName}" é um processo crítico do Windows e não pode ser encerrado pelo CheckUP.`);
        } else if (result === 'changed') {
            showToast('warning', 'Processo Mudou', `O PID ${cleanPid} não é mais o mesmo processo conferido (encerrado e reaproveitado). Nada foi encerrado; atualize a lista.`);
            setTimeout(refreshProcessesList, 500);
        } else if (result === 'unverified') {
            showToast('warning', 'Processo Não Verificado', `Não foi possível confirmar o nome real do PID ${cleanPid} (processo já encerrado ou sem acesso). Por segurança, o CheckUP não vai encerrá-lo.`);
        } else {
            setStatus('error', 'Falha ao Encerrar', `Não foi possível finalizar "${safeName}" (PID: ${cleanPid}). Permissão negada.`);
            await showAlert(`Falha ao encerrar o processo "${safeName}". Pode requerer permissão elevada ou ser um processo protegido do Windows.`, 'Permissão Negada', '🚨');
        }
    }

    function refreshProcessesList() {
        const btnRefreshProcesses = document.getElementById('btnRefreshProcesses');
        if (btnRefreshProcesses) {
            btnRefreshProcesses.disabled = true;
            btnRefreshProcesses.innerHTML = '<span>⏳</span>';
        }

        // Clique em "Atualizar" pede dado novo; a carga inicial usa o snapshot em cache
        const fresh = refreshProcessesList.loadedOnce === true;
        refreshProcessesList.loadedOnce = true;
        checkupAPI.listTopProcesses(fresh).catch(() => ({ ok: false })).then((res) => {
            if (btnRefreshProcesses) {
                btnRefreshProcesses.disabled = false;
                btnRefreshProcesses.innerHTML = '<span>🔄</span> Atualizar';
            }

            if (!res || !res.ok) {
                console.warn('Não foi possível atualizar a lista de processos.');
                return;
            }
            if (Array.isArray(res.list)) renderProcessesTable(res.list);
        });
    }

    function routineNeedsElevation(routineKey, modo) {
        if (routineKey === 'regclean') return modo === 'apply';
        if (routineKey === 'dns' && modo === 'flush') return false;
        if (routineKey === 'temp') return modo === 'system';
        if (routineKey === 'restore' && (modo === 'abrir' || modo === 'interface')) return false;
        if (routineKey === 'restorereg' && modo === 'user') return false;
        return ELEVATED_ROUTINES.has(routineKey);
    }

    function isAppElevated() {
        if (!appElevatedPromise) {
            appElevatedPromise = checkupAPI.isAppElevated().then((v) => v === true).catch(() => false);
        }
        return appElevatedPromise;
    }

    function isProfileRoutine(routineKey, modo) {
        return PROFILE_ROUTINES.has(routineKey)
            || (routineKey === 'temp' && modo === 'user')
            || (routineKey === 'regclean' && modo === 'applyuser')
            || (routineKey === 'restorereg' && modo === 'user');
    }

    /**
     * Executa core/ExecutarRotina.ps1 pelo processo principal e devolve o resultado final.
     * Resolve { outcome, status, exitCode, elevated } onde outcome ∈
     * done | warning | partial | error | cancelled | admin | no-admin | uac-cancel | stalled | launch-fail.
     * A elevação é decidida só pelo main (mapa do memory.md, seção 7).
     * hooks: onProgress(status), onStillRunning(status), onJobId(jobId) (para cancelar)
     * itemsPayload (opcional): itens aprovados na prévia (regclean ou duplicates: { items: [...] }).
     */
    function runRoutineProcess(routineKey, { modo, timeout, onProgress, onStillRunning, onJobId, itemsPayload, backupName } = {}) {
        const opts = { modo: modo || '' };
        if (Number(timeout) > 0) opts.timeout = Number(timeout);
        if (itemsPayload && Array.isArray(itemsPayload.items)) opts.items = itemsPayload.items;
        if (backupName) opts.backupName = backupName;
        const fallbackElevated = routineNeedsElevation(routineKey, modo || '');
        return checkupAPI.runRoutine(routineKey, opts, { onProgress, onStillRunning, onJobId })
            .then((res) => (res && typeof res === 'object' ? res : { outcome: 'launch-fail', status: null, exitCode: null, elevated: fallbackElevated }))
            .catch(() => ({ outcome: 'launch-fail', status: null, exitCode: null, elevated: fallbackElevated }));
    }

    /**
     * Executa várias rotinas: o main agrupa os trechos de mesma elevação num processo só (um UAC
     * para o trecho elevado). list = [{ routineKey, modo }].
     * hooks: onProgress({ percent, index, total, current, currentModo, msg, cancelPending }), onJobId(jobId)
     * Resolve { outcome, results: [{ routineKey, modo, outcome, status, exitCode, elevated }] }.
     */
    function runRoutineBatch(list, { onProgress, onStillRunning, onJobId } = {}) {
        const fail = () => ({ outcome: 'launch-fail', results: list.map((r) => ({ routineKey: r.routineKey, modo: r.modo || '', outcome: 'launch-fail', status: null, exitCode: null, elevated: routineNeedsElevation(r.routineKey, r.modo || '') })) });
        return checkupAPI.runRoutineBatch(list.map((r) => ({ routineKey: r.routineKey, modo: r.modo || '' })), { onProgress, onStillRunning, onJobId })
            .then((res) => (res && Array.isArray(res.results) ? res : fail()))
            .catch(() => fail());
    }

    // MB liberados medidos pelo espaço livre antes/depois (measuredFreedMB); se a rotina não mediu,
    // o contado por ela (metricDeltaMB). Devolve { mb, measured }.
    function routineFreedMB(status) {
        if (!status || typeof status !== 'object') return { mb: 0, measured: false };
        const measured = Number(status.measuredFreedMB);
        if (Number.isFinite(measured)) return { mb: Math.max(0, measured), measured: true };
        const counted = Number(status.metricDeltaMB);
        return { mb: Number.isFinite(counted) ? Math.max(0, counted) : 0, measured: false };
    }

    function isOkOutcome(o) {
        return o === 'done' || o === 'warning' || o === 'partial';
    }

    const OUTCOME_LABEL = { done: 'concluída', warning: 'concluída com avisos', partial: 'parcial', error: 'falhou', cancelled: 'cancelada', admin: 'sem permissão de Administrador', 'no-admin': 'pulada (app elevado)', 'uac-cancel': 'UAC recusado', stalled: 'sem resposta', 'launch-fail': 'não iniciou' };

    // Resumo de um lote: uma linha por rotina com resultado e MB liberados (medidos quando houver)
    function describeBatchResults(results) {
        const list = Array.isArray(results) ? results : [];
        let total = 0;
        let anyMeasured = false;
        const parts = list.map((r) => {
            const label = (typeof ROUTINE_LABELS === 'object' && ROUTINE_LABELS[r.routineKey]) || r.routineKey;
            const modo = r.modo ? ` (${r.modo})` : '';
            const freed = routineFreedMB(r.status);
            if (isOkOutcome(r.outcome) && freed.mb > 0) { total += freed.mb; anyMeasured = anyMeasured || freed.measured; }
            const mb = isOkOutcome(r.outcome) && freed.mb > 0 ? `, ${freed.mb.toFixed(1)} MB` : '';
            return `${label}${modo}: ${OUTCOME_LABEL[r.outcome] || r.outcome}${mb}`;
        });
        const head = total > 0 ? `Total ${total.toFixed(1)} MB ${anyMeasured ? 'medidos no espaço livre' : 'contados'}. ` : '';
        return head + parts.join(' | ');
    }

    // --- 1. GESTOR DE INICIALIZAÇÃO (SMART STARTUP COM TOGGLE NATIVO) ---
    function loadStartupPrograms(fresh) {
        if (!startupTableBody) return;
        startupTableBody.innerHTML = '<tr><td colspan="3" class="programs-empty-cell">Consultando inicialização e chaves StartupApproved...</td></tr>';
        
        // Consulta do StartupApproved/Win32_StartupCommand no processo principal
        checkupAPI.listStartupItems(fresh === true).catch(() => ({ ok: false, error: 'query' })).then((res) => {
            if (!res || !res.ok) {
                startupTableBody.innerHTML = res && res.error === 'parse'
                    ? '<tr><td colspan="3" class="programs-empty-cell" style="color:var(--red-critical);">Erro ao processar dados de inicialização.</td></tr>'
                    : '<tr><td colspan="3" class="programs-empty-cell" style="color:var(--red-critical);">Erro ao consultar itens de inicialização.</td></tr>';
                return;
            }
            try {
                const list = Array.isArray(res.list) ? res.list : [];

                if (list.length === 0) {
                    startupTableBody.innerHTML = '<tr><td colspan="3" class="programs-empty-cell">Nenhum aplicativo de inicialização detectado.</td></tr>';
                    return;
                }
                
                startupTableBody.innerHTML = '';
                list.forEach((item) => {
                    const tr = document.createElement('tr');
                    const isChecked = item.Enabled ? 'checked' : '';
                    const statusText = item.Enabled ? 'Ativo' : 'Desativado';
                    const statusColor = item.Enabled ? '#10b981' : '#8f8e96';

                    tr.innerHTML = `
                        <td style="font-weight: 500; color: var(--text-primary);">${escapeHtml(item.Name)}</td>
                        <td style="color: var(--text-muted); font-family: monospace; font-size: 11px; max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${escapeHtml(item.Command)}">${escapeHtml(item.Command)}</td>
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
                startupTableBody.innerHTML = '<tr><td colspan="3" class="programs-empty-cell" style="color:var(--red-critical);">Erro ao processar dados de inicialização.</td></tr>';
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

        const onToggleDone = (err) => {
            if (inputEl) inputEl.disabled = false;
            if (err) {
                if (inputEl) inputEl.checked = !targetEnabled;
                if (labelEl) {
                    labelEl.innerText = !targetEnabled ? 'Ativo' : 'Desativado';
                    labelEl.style.color = !targetEnabled ? '#10b981' : '#8f8e96';
                }
                setStatus('error', 'Falha ao Modificar', `Não foi possível ${actionText} "${name}".`);
            } else {
                if (labelEl) {
                    labelEl.innerText = targetEnabled ? 'Ativo' : 'Desativado';
                    labelEl.style.color = targetEnabled ? '#10b981' : '#8f8e96';
                }
                setStatus('success', 'Inicialização Atualizada', `"${name}" está agora ${targetEnabled ? 'ativo' : 'desativado'} no boot.`);
            }
        };

        // HKLM pede UAC (decidido no processo principal a partir da Location); HKCU roda sem elevação
        checkupAPI.toggleStartupItem(String(name), targetEnabled === true, String(location || ''))
            .then((res) => onToggleDone(res && res.ok ? null : new Error(`exit ${res ? res.code : 'desconhecido'}`)))
            .catch((err) => onToggleDone(err));
    }

    // --- 2. OTIMIZAÇÃO DE DISCO (TRIM + SAÚDE S.M.A.R.T.) ---
    // Disco físico do VOLUME DO SISTEMA (não o primeiro disco). Sem dado: mostra "indisponível",
    // nunca um "Saudável" inventado.
    function updateDiskSmartStatus() {
        const diskSmartBadge = document.getElementById('diskSmartBadge');
        const ssdModelText = document.getElementById('ssdModelText');
        const ssdMediaTypeText = document.getElementById('ssdMediaTypeText');
        const ssdHealthText = document.getElementById('ssdHealthText');

        if (diskSmartBadge) diskSmartBadge.innerText = '● Lendo S.M.A.R.T...';

        const setBadge = (cls, text) => {
            if (!diskSmartBadge) return;
            diskSmartBadge.className = `smart-badge ${cls}`;
            diskSmartBadge.innerText = text;
        };
        const setHealth = (text, color) => {
            if (!ssdHealthText) return;
            ssdHealthText.innerText = text;
            ssdHealthText.style.color = color;
        };

        checkupAPI.getDiskSmart().catch(() => ({ ok: false })).then((res) => {
            if (!res || !res.ok || !res.primary) {
                if (ssdModelText) ssdModelText.innerText = 'Não identificado';
                if (ssdMediaTypeText) ssdMediaTypeText.innerText = '--';
                setHealth('Indisponível', '#a1a1aa');
                setBadge('badge-warning', '● Sem leitura');
                return;
            }
            const primary = res.primary;
            const letter = /^[A-Za-z]$/.test(String(primary.DriveLetter || '')) ? String(primary.DriveLetter).toUpperCase() : '';
            const mediaRaw = String(primary.MediaType || '');
            const mediaLabel = /ssd/i.test(mediaRaw) ? 'SSD' : (/hdd/i.test(mediaRaw) ? 'HDD' : 'Não informado');
            const bus = primary.BusType ? ` (${primary.BusType})` : '';
            if (ssdModelText) ssdModelText.innerText = `${primary.FriendlyName || 'Disco do sistema'}${letter ? ` - ${letter}:` : ''}`;
            if (ssdMediaTypeText) ssdMediaTypeText.innerText = `${mediaLabel}${bus}`;
            if (btnOptimizeSSD && letter) {
                btnOptimizeSSD.textContent = mediaLabel === 'HDD' ? `🚀 Desfragmentar (${letter}:)` : `🚀 ReTrim (${letter}:)`;
            }

            const health = String(primary.HealthStatus || '').toLowerCase();
            if (health === 'healthy') {
                setHealth('Saudável', '#10b981');
                setBadge('badge-healthy', '● Saudável');
            } else if (health === 'warning') {
                setHealth('Aviso / Desgaste', '#fbbf24');
                setBadge('badge-warning', '● Atenção');
            } else if (health === 'unhealthy') {
                setHealth('Crítico / Falhas', '#ef4444');
                setBadge('badge-critical', '● Risco');
            } else {
                setHealth('Não informado pelo disco', '#a1a1aa');
                setBadge('badge-warning', '● Sem leitura');
            }
        });
    }

    // --- 3. LIMPEZA PROFUNDA EXPANDIDA (TEMP + NAVEGADORES + FLUSH DNS) ---
    function calculateWastedSpace(fresh) {
        const txtTotal = document.getElementById('wastedSpaceText');
        const txtUser = document.getElementById('userTempSizeText');
        const txtSys = document.getElementById('systemTempSizeText');
        const badge = document.getElementById('deepCleanBadge');
        const advice = document.getElementById('deepCleanAdvice');
        
        if (txtTotal) txtTotal.innerText = 'Calculando...';

        // Medição (só leitura) no processo principal
        checkupAPI.getWastedSpace(fresh === true).catch(() => ({ ok: false })).then((res) => {
            if (res && res.ok) {
                try {
                    const userMB = Number(res.user) || 0;
                    const sysMB = Number(res.system) || 0;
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
                            advice.style.color = '#10b981';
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
                        if (!(deepCleanChartInstance && deepCleanChartInstance.el === el)) el.innerHTML = '';
                        const series = totalMB > 0 ? [Math.max(userMB, 0.1), Math.max(sysMB, 0.1)] : [0.1, 0.1];
                        deepCleanChartInstance = ckUpsertChart(deepCleanChartInstance, el, {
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
                    }
                } catch(e) {
                    if (txtTotal) txtTotal.innerText = '0 MB';
                }
            } else {
                if (txtTotal) txtTotal.innerText = '0 MB';
            }
        });
    }

    // --- 4. ESCUDO DE SEGURANÇA (ESTADO REAL) ---
    // Antivírus: SecurityCenter2 (productState decodificado: ligado? assinaturas em dia?).
    // Defender: Get-MpComputerStatus. Nuvem: Get-MpPreference.MAPSReporting.
    // Isolamento de Núcleo: Win32_DeviceGuard (Integridade de Memória/HVCI em execução).
    // Sem dado: "Indisponível" (nada de "Ativo (Padrão)" inventado).
    function updateSecurityShield(fresh) {
        const defRT = document.getElementById('statusDefenderRealTime');
        const defCloud = document.getElementById('statusDefenderCloud');
        const coreIso = document.getElementById('statusCoreIsolation');
        const avNameEl = document.getElementById('statusAntivirusName');
        const avBadgeEl = document.getElementById('shieldActiveAvBadge');
        const GOOD = '#10b981';
        const BAD = '#ef4444';
        const WARN = '#fbbf24';
        const MUTED = '#a1a1aa';
        const put = (el, text, color) => {
            if (!el) return;
            el.innerText = text;
            el.style.color = color;
        };
        const badge = (cls, text) => {
            if (!avBadgeEl) return;
            avBadgeEl.className = `smart-badge ${cls}`;
            avBadgeEl.innerText = text;
        };

        if (defRT) defRT.innerText = 'Consultando...';
        if (avNameEl) avNameEl.innerText = 'Consultando...';

        checkupAPI.getSecurityStatus(fresh === true).catch(() => ({ ok: false })).then((res) => {
            if (!res || !res.ok || !res.data) {
                put(avNameEl, 'Indisponível', MUTED);
                put(defRT, 'Indisponível', MUTED);
                put(defCloud, 'Indisponível', MUTED);
                put(coreIso, 'Indisponível', MUTED);
                badge('badge-warning', '● Sem leitura');
                return;
            }
            const data = res.data;
            const avList = (Array.isArray(data.av) ? data.av : (data.av ? [data.av] : [])).filter((a) => a && a.name);
            const defender = data.defender && typeof data.defender === 'object' ? data.defender : null;
            const thirdActive = avList.find((a) => !a.defender && a.enabled);
            const thirdAny = avList.find((a) => !a.defender);
            const defenderRT = defender ? defender.realTime === true : null;
            // Defender em modo passivo quando há outro antivírus ativo
            const defenderPassive = defender && /passive|passivo/i.test(String(defender.mode || ''));

            // Solução de proteção
            if (thirdActive) {
                put(avNameEl, thirdActive.upToDate ? thirdActive.name : `${thirdActive.name} (assinaturas desatualizadas)`, thirdActive.upToDate ? '#10b981' : WARN);
                badge(thirdActive.upToDate ? 'badge-healthy' : 'badge-warning', thirdActive.upToDate ? '● Protegido (Terceiros)' : '● Atenção');
            } else if (defenderRT === true) {
                const old = defender && Number(defender.signatureAgeDays) > 7;
                put(avNameEl, old ? 'Microsoft Defender (assinaturas antigas)' : 'Microsoft Defender Antivirus', old ? WARN : '#10b981');
                badge(old ? 'badge-warning' : 'badge-healthy', old ? '● Atenção' : '● Protegido');
            } else if (thirdAny) {
                put(avNameEl, `${thirdAny.name} (desligado)`, BAD);
                badge('badge-critical', '● Desprotegido');
            } else if (defenderRT === false) {
                put(avNameEl, 'Microsoft Defender (desligado)', BAD);
                badge('badge-critical', '● Desprotegido');
            } else {
                put(avNameEl, 'Não identificado', MUTED);
                badge('badge-warning', '● Sem leitura');
            }

            // Defender em tempo real
            if (defenderRT === true) put(defRT, 'Ativo', GOOD);
            else if (defenderPassive || (thirdActive && defenderRT !== true)) put(defRT, `Passivo (${thirdActive ? thirdActive.name : 'outro antivírus'})`, MUTED);
            else if (defenderRT === false) put(defRT, 'Desativado', BAD);
            else put(defRT, 'Indisponível', MUTED);

            // Proteção de nuvem (MAPS)
            if (data.cloud === true) put(defCloud, 'Ativa', GOOD);
            else if (data.cloud === false) put(defCloud, thirdActive ? 'Desativada (Defender passivo)' : 'Desativada', thirdActive ? MUTED : BAD);
            else put(defCloud, 'Indisponível', MUTED);

            // Isolamento de Núcleo / Integridade de Memória (HVCI)
            const vbs = data.vbs && typeof data.vbs === 'object' ? data.vbs : null;
            if (!vbs) put(coreIso, 'Indisponível', MUTED);
            else if (vbs.hvciRunning === true) put(coreIso, 'Ativo (Integridade de Memória)', GOOD);
            else if (Number(vbs.status) === 2) put(coreIso, 'VBS ativo, Integridade de Memória desligada', WARN);
            else put(coreIso, 'Desativado', WARN);
        });
    }

CK_BOOT.push(function processosOtimizacaoBoot() {
    CRITICAL_PROCESS_NAMES = new Set([
        'csrss', 'wininit', 'winlogon', 'lsass', 'smss', 'services', 'svchost',
        'dwm', 'msmpeng', 'system', 'registry', 'fontdrvhost',
        'lsaiso', 'sihost', 'audiodg', 'memory compression', 'secure system'
    ]);

    btnRefreshProcesses = document.getElementById('btnRefreshProcesses');
    if (btnRefreshProcesses) {
        btnRefreshProcesses.addEventListener('click', refreshProcessesList);
    }


    
    // === OTIMIZAÇÕES AVANÇADAS (SQUAD MULTI-AGENTES) ===
    btnRefreshStartup = document.getElementById('btnRefreshStartup');
    startupTableBody = document.getElementById('startupTableBody');
    btnOptimizeSSD = document.getElementById('btnOptimizeSSD');
    btnRestoreShield = document.getElementById('btnRestoreShield');
    btnTriggerReparo = document.getElementById('btnTriggerReparo');
    btnDeepClean = document.getElementById('btnDeepClean');

    // =========================================================
    // === ROTINAS DO CORE (window.checkupAPI.runRoutine) ===
    // O processo principal valida rotina e modo numa lista fixa, decide a elevação, monta o
    // comando (bootstrap com hash do core quando elevado: src/main/coreTrust.js), cria a pasta
    // de status protegida, passa os itens aprovados (-ItemsB64/-ItemsFile + -ItemsSha256) e
    // acompanha o status. O renderer só recebe o resultado e o progresso.
    // =========================================================

    // Só rodam sem elevação (o core devolve exit 6 + requiresNoAdmin se chamadas elevadas):
    // tocam o perfil, a Lixeira do próprio usuário ou gravam o relatório no perfil (battery)
    PROFILE_ROUTINES = new Set(['browserclean', 'explorerclean', 'thumbclean', 'cloudclean', 'duplicates', 'recyclebin', 'battery', 'analise', 'clamav']);
    // Elevadas pelo mapa (o main aplica o mesmo mapa e é quem decide de fato)
    ELEVATED_ROUTINES = new Set(['sfc', 'dism', 'winsxs', 'wupdate', 'trim', 'dns', 'profile', 'restore', 'restorereg', 'shield', 'antivirus']);

    // ---------------------------------------------------------
    // App inteiro elevado (ex.: "Reiniciar como Administrador"): o token não é de-elevado;
    // as rotinas de perfil ficam desabilitadas e as fases de perfil são puladas com aviso.
    // ---------------------------------------------------------
    ELEVATED_APP_PROFILE_HINT = 'Abra o CheckUP sem administrador para esta limpeza.';
    appElevatedPromise = null;

    if (btnRefreshStartup) btnRefreshStartup.addEventListener('click', () => loadStartupPrograms(true));

    if (btnOptimizeSSD) {
        btnOptimizeSSD.addEventListener('click', async () => {
            if (isAppPaused) return;
            setAppLockState(true, 'Otimizando Armazenamento...');
            setStatus('action', 'Otimização de Disco', 'Executando TRIM (SSD) ou desfragmentação (HDD) no volume do sistema...');
            // Rotina 'trim' do core: volume do sistema, ReTrim para SSD e Defrag para HDD, status honesto
            const res = await runRoutineProcess('trim', {
                onProgress: (st) => { if (st && st.msg) setStatus('action', 'Otimização de Disco', st.msg); }
            });
            setAppLockState(false);
            const msg = res.status && res.status.msg ? res.status.msg : '';
            if (res.outcome === 'done') {
                setStatus('success', 'Disco Otimizado', msg || 'Otimização do volume do sistema concluída.');
                showToast('success', 'Disco Otimizado', msg || 'Otimização concluída.');
            } else if (res.outcome === 'warning' || res.outcome === 'partial') {
                setStatus('warning', 'Otimização Parcial', msg || 'A otimização terminou com avisos.');
            } else if (res.outcome === 'uac-cancel') {
                setStatus('warning', 'Otimização Cancelada', 'Permissão de Administrador recusada no prompt UAC do Windows.');
            } else if (res.outcome === 'cancelled') {
                setStatus('warning', 'Otimização Cancelada', msg || 'Cancelada pelo usuário.');
            } else {
                setStatus('error', 'Erro na Otimização', msg || 'Não foi possível otimizar o volume do sistema.');
                showToast('error', 'Otimização de Disco', msg || 'Falha na otimização.');
            }
            updateDiskSmartStatus();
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

    if (btnDeepClean) {
        btnDeepClean.addEventListener('click', async () => {
            if (isAppPaused) return;
            const confirmed = await showDialog({
                title: 'Limpeza Profunda',
                icon: '⚠️',
                message: 'Serão apagados os arquivos de %TEMP% e C:\\Windows\\Temp (arquivos do CheckUP são preservados) e os caches de páginas e de código do Chrome, Edge, Brave e Firefox.\n\nA exclusão é definitiva: os arquivos não vão para a Lixeira. Cookies, senhas e histórico dos navegadores não são apagados. A limpeza de C:\\Windows\\Temp pede permissão de Administrador (um único UAC).',
                confirmText: 'Limpar agora',
                initialFocus: 'cancel',
                returnFocus: btnDeepClean
            });
            if (!confirmed) return;
            setAppLockState(true, 'Limpando Arquivos...');
            setStatus('action', 'Limpeza Profunda', 'Eliminando temporários e caches dos navegadores...');

            // Lote de rotinas do core (o mesmo caminho das rotinas individuais): perfil sem elevação
            // (temp user + browserclean) e C:\Windows\Temp no trecho elevado (um UAC). Com o app
            // elevado, o main pula as rotinas de perfil com aviso. Economia medida pelo espaço livre.
            const res = await runRoutineBatch([
                { routineKey: 'temp', modo: 'user' },
                { routineKey: 'browserclean', modo: '' },
                { routineKey: 'temp', modo: 'system' }
            ], {
                onProgress: (p) => {
                    if (!p) return;
                    setStatus('action', `Limpeza Profunda (${Math.max(0, Math.min(100, Number(p.percent) || 0))}%)`, p.msg || 'Limpando...');
                }
            });
            setAppLockState(false);
            const summary = describeBatchResults(res.results);
            if (res.outcome === 'done') setStatus('success', 'Limpeza Concluída', summary);
            else if (res.outcome === 'partial') setStatus('warning', 'Limpeza Parcial', summary);
            else if (res.outcome === 'uac-cancel') setStatus('warning', 'Limpeza Cancelada', 'Permissão de Administrador recusada no prompt UAC do Windows.');
            else if (res.outcome === 'cancelled') setStatus('warning', 'Limpeza Cancelada', summary);
            else setStatus('error', 'Limpeza Profunda Interrompida', summary);
            calculateWastedSpace(true);
        });
    }

    if (btnRestoreShield) {
        btnRestoreShield.addEventListener('click', async () => {
            if (isAppPaused) return;
            setAppLockState(true, 'Restaurando Defesas...');
            setStatus('action', 'Escudo de Segurança', 'Reativando defesas nativas do Windows...');
            // Rotina 'shield' do core: aplica e confere no Get-MpComputerStatus (status honesto)
            const res = await runRoutineProcess('shield');
            setAppLockState(false);
            const msg = res.status && res.status.msg ? res.status.msg : '';
            if (res.outcome === 'done') setStatus('success', 'Sistema Protegido', msg || 'Defesas nativas ativadas.');
            else if (res.outcome === 'warning' || res.outcome === 'partial') setStatus('warning', 'Defesas Parciais', msg || 'Nem todas as defesas puderam ser confirmadas.');
            else if (res.outcome === 'uac-cancel') setStatus('warning', 'Operação Cancelada', 'Permissão de Administrador recusada no prompt UAC do Windows.');
            else setStatus('error', 'Erro', msg || 'Falha ao ativar o Defender.');
            updateSecurityShield(true);
        });
    }

    setTimeout(calculateWastedSpace, 1000);
    setTimeout(updateSecurityShield, 1500);
    setTimeout(updateDiskSmartStatus, 2000);

    if (btnCheckup) {
        btnCheckup.addEventListener('click', () => {
            setAppLockState(true, 'Diagnosticando o Sistema...');
            setStatus('action', 'Diagnóstico em Andamento', 'Coletando telemetria avançada... (Isso pode levar de 15 a 30 segundos).');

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

            // O processo principal eleva o checkup.ps1 (cópia protegida e conferida por SHA-256 em
            // %ProgramData%\CheckUP\core); o elevado grava só na pasta protegida
            // %SystemRoot%\Temp\checkup-<hex> e o main (não elevado) copia para
            // %USERPROFILE%\checkup_relatorios e mescla o histórico. Se a coleta passar do tempo,
            // o main segue vigiando por 60 s e avisa (onLateImport) para atualizar o painel.
            checkupAPI.runDiagnostics({ onLateImport: () => updateDashboardUI() })
                .catch(() => ({ error: 'args' }))
                .then((res) => {
                    clearTimeout(watchdogTimer);
                    releaseLock();
                    if (!res || res.error) {
                        if (res && res.error === 'integrity') {
                            setStatus('error', 'Script Não Confere', res.reason || 'Os scripts do CheckUP no disco não conferem com o pacote.');
                            showAlert('Os scripts de diagnóstico do CheckUP no disco não conferem com os do pacote (arquivo ausente ou alterado). Reinstale o aplicativo.', 'Arquivo Não Confere', '🚨');
                        } else {
                            setStatus('error', 'Caminho Inválido', 'O comando elevado do checkup.ps1 não pôde ser montado com segurança.');
                        }
                        return;
                    }
                    const { code, timedOut } = res;
                    if (code === 42 || code === 43) {
                        setStatus('error', 'Erro no Diagnóstico', code === 43
                            ? 'A pasta protegida %ProgramData%\\CheckUP\\core foi recusada (permissões fora do padrão); nada foi coletado.'
                            : 'Os scripts do CheckUP não conferem com os aprovados (possível adulteração); nada foi coletado.');
                    } else if (code === 41) {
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
    }
});
