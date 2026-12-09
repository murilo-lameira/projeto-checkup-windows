// =====================================================================
// CheckUP Windows - Renderer: Perfis de serviços, restauração, bateria e agendamento mensal
// Script clássico (sandbox, sem require). Funções e estado são globais compartilhados entre os
// scripts de src/renderer/ (ordem em index.html); o boot da área roda no DOMContentLoaded.
// =====================================================================
let btnApplyServiceProfile, profileCards, activeServiceProfileBadge, btnCreateRestorePoint, btnOpenRstrui, valRestoreLastDate, btnOpenBatteryModal, btnCloseBatteryModal, btnCloseBatteryFooter, btnGenerateBatteryReport, batteryModal, batteryRadialChartInstance, legacyTaskToastShown;

    function detectBatteryStatus() {
        const hwBatteryEl = document.getElementById('hardwareBattery');
        const hwBeacon = document.getElementById('valBatteryBeacon');

        checkupAPI.getBatteryCharge().catch(() => -1).then((value) => {
            const charge = parseInt(String(value), 10);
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

        checkupAPI.getBatteryDetails().catch(() => null).then((res) => {
            const data = res && typeof res === 'object' ? res : { isLaptop: false };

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
                        colors: [healthPct > 75 ? '#10b981' : healthPct > 50 ? '#fbbf24' : '#ef4444'],
                        stroke: { lineCap: 'round' }
                    });
                    batteryRadialChartInstance.render();
                }
            }
        });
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

    function scheduleErrorMessage(code, fallback) {
        if (code === 1223) return 'Permissão de Administrador recusada no prompt UAC.';
        if (code === 20) return 'Não foi possível proteger a pasta %ProgramData%\\CheckUP (ACL). A tarefa não foi criada.';
        if (code === 21 || code === 22) return 'Módulo RotinasLimpeza.ps1 ausente, desatualizado ou diferente do pacote. A tarefa não foi criada.';
        if (code === 42) return 'Os scripts do CheckUP não conferem com os aprovados (possível adulteração). Nada foi executado como Administrador.';
        if (code === 43) return 'A pasta protegida %ProgramData%\\CheckUP\\core foi recusada (permissões fora do padrão). Nada foi executado como Administrador.';
        return fallback;
    }

    function removeLegacyTasks(names) {
        setAppLockState(true, 'Removendo tarefa antiga...');
        checkupAPI.removeLegacyTasks(names).catch(() => ({ code: null })).then((res) => {
            setAppLockState(false);
            const code = res ? res.code : null;
            if (code !== 0) {
                const msg = res && res.error && (code === null || code === undefined)
                    ? res.error
                    : scheduleErrorMessage(code, `Não foi possível remover a tarefa antiga (código ${code === null || code === undefined ? 'desconhecido' : code}).`);
                showToast('error', 'Tarefa Antiga', msg);
            } else {
                showToast('success', 'Tarefa Antiga Removida', 'A tarefa agendada da versão anterior foi apagada. Para manter a manutenção mensal, escolha o dia e a hora em Automação Mensal e clique em Agendar CheckUP.', 8000);
            }
            loadScheduledTasks();
        });
    }

    // Aviso não intrusivo na aba Agendamento; nunca eleva sozinho
    async function renderLegacyTaskNotice() {
        if (!activeSchedulesDiv) return;
        let flagged = [];
        try {
            const res = await checkupAPI.detectLegacyTasks();
            flagged = Array.isArray(res) ? res.filter(n => typeof n === 'string') : [];
        } catch (_) { flagged = []; }
        const old = activeSchedulesDiv.querySelector('.legacy-task-notice');
        if (old) old.remove();
        if (flagged.length === 0) return;

        const notice = document.createElement('div');
        notice.className = 'schedule-tag legacy-task-notice';
        notice.innerHTML = `
            <strong class="legacy-task-title">Tarefa agendada antiga encontrada</strong>
            <span>Uma versão anterior do CheckUP criou a tarefa <span class="font-mono">${escapeHtml(flagged.join(', '))}</span> no Agendador do Windows. Ela usa um comando que não é mais seguro: pode rodar um script de uma pasta que outros programas conseguem alterar.</span>
            <span><b>O que fazer:</b> clique em Remover tarefa antiga (o Windows pede permissão de Administrador). Depois, escolha o dia e a hora abaixo e clique em Agendar CheckUP.</span>
            <button class="btn-copper" type="button">Remover tarefa antiga</button>
        `;
        const btn = notice.querySelector('button');
        if (btn) btn.addEventListener('click', () => removeLegacyTasks(flagged));
        activeSchedulesDiv.appendChild(notice);

        if (!legacyTaskToastShown) {
            legacyTaskToastShown = true;
            showToast('warning', 'Tarefa Agendada Antiga', 'Uma tarefa de uma versão anterior do CheckUP não é mais segura. No painel Automação Mensal (barra lateral), clique em Remover tarefa antiga e agende de novo.', 10000);
        }
    }

    async function loadScheduledTasks() {
        await loadScheduledTasksCore();
        await renderLegacyTaskNotice();
    }

    async function loadScheduledTasksCore() {
        if (!activeSchedulesDiv) return;

        let res = null;
        try { res = await checkupAPI.getScheduleStatus(); } catch (_) { res = null; }
        const state = res && typeof res.state === 'string' ? res.state : 'unknown';
        const local = res && res.local && typeof res.local === 'object' ? res.local : null;
        const nextRun = res && typeof res.nextRun === 'string' ? res.nextRun : '';

        if (state === 'missing') {
            activeSchedulesDiv.innerHTML = `<span class="schedule-empty">Nenhum agendamento ativo.</span>`;
            return;
        }

        if (state === 'present') {
            const label = local && local.dia && local.hora
                ? `Todo dia ${local.dia} às ${local.hora}${nextRun ? ` (próxima: ${nextRun})` : ''}`
                : `Agendamento ativo${nextRun ? ` — próxima execução: ${nextRun}` : ''}`;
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

CK_BOOT.push(function perfisBateriaAgendamentoBoot() {
    // =========================================================
    // === PERFIS DE SERVIÇOS DO WINDOWS ===
    // =========================================================
    btnApplyServiceProfile = document.getElementById('btnApplyServiceProfile');
    profileCards = document.querySelectorAll('.service-profile-card');
    activeServiceProfileBadge = document.getElementById('activeServiceProfileBadge');

    if (profileCards.length > 0) {
        // O rádio (focável) é a fonte da verdade: clique no card e setas do teclado disparam 'change'
        const syncActiveProfile = () => profileCards.forEach(c => {
            const radio = c.querySelector('input[type="radio"]');
            c.classList.toggle('active', !!(radio && radio.checked));
        });
        profileCards.forEach(card => {
            const radio = card.querySelector('input[type="radio"]');
            if (radio) radio.addEventListener('change', syncActiveProfile);
            card.addEventListener('click', () => {
                if (radio && !radio.checked) { radio.checked = true; }
                syncActiveProfile();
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
    btnCreateRestorePoint = document.getElementById('btnCreateRestorePoint');
    btnOpenRstrui = document.getElementById('btnOpenRstrui');
    valRestoreLastDate = document.getElementById('valRestoreLastDate');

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
    btnOpenBatteryModal = document.getElementById('btnOpenBatteryModal');
    btnCloseBatteryModal = document.getElementById('btnCloseBatteryModal');
    btnCloseBatteryFooter = document.getElementById('btnCloseBatteryFooter');
    btnGenerateBatteryReport = document.getElementById('btnGenerateBatteryReport');
    batteryModal = document.getElementById('batteryModal');
    batteryRadialChartInstance = null;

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
                    // O main procura o battery_report.html gerado e abre com o app padrão
                    checkupAPI.openBatteryReport().catch(() => null).then((res) => {
                        if (res && res.elevatedApp) showToast('warning', 'Relatório de Bateria', res.error, 7000);
                    });
                }
            });
        });
    }

    setTimeout(detectBatteryStatus, 1200);

    // =========================================================
    // === AGENDAMENTO MENSAL SEGURO (%ProgramData%\CheckUP com ACL Admins + SYSTEM) ===
    // =========================================================
    // Consulta (schtasks /query), detecção de tarefas antigas, criação e remoção rodam no processo
    // principal (src/main/elevatedOps.js). A criação usa o bootstrap com SHA-256 do core: a cópia
    // de RotinasLimpeza.ps1 que vai para %ProgramData%\CheckUP sai da cópia protegida já conferida.
    legacyTaskToastShown = false;

    window.deleteSchedule = () => {
        setAppLockState(true, 'Cancelando automação...');
        setStatus('action', 'Processando Cancelamento', 'Removendo tarefa agendada do Windows...');

        checkupAPI.deleteSchedule().catch(() => ({ code: null })).then((res) => {
            setAppLockState(false);
            const code = res ? res.code : null;
            if (code !== 0) {
                const msg = scheduleErrorMessage(code, `Erro ao remover o agendamento (código ${code === null || code === undefined ? 'desconhecido' : code}).`);
                setStatus('error', 'Falha ao Cancelar', msg);
                showToast('error', 'Cancelar Automação', msg);
                loadScheduledTasks();
                return;
            }

            setStatus('info', 'Automação Cancelada', 'A rotina mensal foi desativada e removida.');
            showToast('success', 'Automação Cancelada', 'O agendamento mensal foi removido do Windows.');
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
            const rawTime = String(document.getElementById('scheduleTime').value || '').trim();
            const timeMatch = rawTime.match(/^(\d{2}):(\d{2})$/);
            if (!timeMatch || Number(timeMatch[1]) > 23 || Number(timeMatch[2]) > 59) return;
            const time = rawTime;

            setAppLockState(true, 'Solicitando permissão UAC...');
            setStatus('action', 'Agendando Tarefa', `Configurando execução para o dia ${dayNum} às ${time}...`);

            checkupAPI.createSchedule(dayNum, time).catch(() => ({ code: null })).then((res) => {
                const code = res ? res.code : null;
                if (code !== 0) {
                    const msg = (res && res.error && (code === null || code === undefined))
                        ? res.error
                        : scheduleErrorMessage(code, `Falha no Agendador de Tarefas (código ${code === null || code === undefined ? 'desconhecido' : code}).`);
                    setStatus('error', 'Falha no Agendamento', msg);
                    showToast('error', 'Agendamento Mensal', msg);
                } else {
                    setStatus('success', 'Automação Configurada', `Manutenção Geral rodará dia ${dayNum} às ${time} em background.`);
                    showToast('success', 'Agendamento Ativo', `Manutenção agendada para todo dia ${dayNum} às ${time}.`);
                }
                setAppLockState(false);
                loadScheduledTasks();
            });
        });
    }

    loadScheduledTasks();
});
