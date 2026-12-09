// =====================================================================
// CheckUP Windows - Renderer: Manutenção Geral (modal com stepper)
// Script clássico (sandbox, sem require). Funções e estado são globais compartilhados entre os
// scripts de src/renderer/ (ordem em index.html); o boot da área roda no DOMContentLoaded.
// =====================================================================
let maintenanceModal, maintTimer, maintStepCounter, maintPercentText, maintProgressBar, maintTipText, maintFooter, maintSummaryText, btnCloseMaintenance, maintTimerInterval, maintStatusWatcher, maintElapsedSeconds, maintStepDefinitions;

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
                maintProgressBar.style.background = 'linear-gradient(90deg, #cf663f, #10b981)';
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

    // Selo de uma etapa sem marcar as anteriores (a ordem real do lote difere da ordem visual)
    function setMaintStepBadge(step, state, msg) {
        const el = document.getElementById(`maintStep${step}`);
        if (!el) return;
        const badge = el.querySelector('.maint-step-badge');
        const iconNum = el.querySelector('.step-num');
        if (state === 'running') {
            el.className = 'maint-step-item step-state-running';
            if (badge) { badge.className = 'maint-step-badge badge-running'; badge.innerText = 'Em curso...'; }
            if (iconNum) iconNum.innerText = '⚡';
            if (maintStepCounter) maintStepCounter.innerText = `Etapa ${step} de 6`;
            if (maintTipText) maintTipText.innerText = msg || (maintStepDefinitions[step] ? maintStepDefinitions[step].tip : '');
        } else if (state === 'running-done') {
            // Saiu da etapa: o resultado real é aplicado no fim (finishMaintenanceWithResults)
            el.className = 'maint-step-item step-state-pending';
            if (badge) { badge.className = 'maint-step-badge badge-pending'; badge.innerText = 'Aguardando resultado'; }
            if (iconNum) iconNum.innerText = String(step);
        } else if (state === 'done') {
            el.className = 'maint-step-item step-state-done';
            if (badge) { badge.className = 'maint-step-badge badge-done'; badge.innerText = 'Concluído'; }
            if (iconNum) iconNum.innerText = '✓';
        } else if (state === 'warn') {
            el.className = 'maint-step-item step-state-error';
            if (badge) { badge.className = 'maint-step-badge badge-error'; badge.innerText = msg || 'Aviso'; }
            if (iconNum) iconNum.innerText = '!';
        } else if (state === 'skipped') {
            el.className = 'maint-step-item step-state-pending';
            if (badge) { badge.className = 'maint-step-badge badge-pending'; badge.innerText = msg || 'Não executado'; }
            if (iconNum) iconNum.innerText = String(step);
        }
    }

    function setMaintPercent(percent, step) {
        const pct = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
        if (maintProgressBar) maintProgressBar.style.width = `${pct}%`;
        if (maintPercentText) maintPercentText.innerText = `${pct}%`;
        if (step && maintStepCounter) maintStepCounter.innerText = `Etapa ${step} de 6`;
    }

    // Botão "Cancelar" no modal (criado uma vez, com a classe de botão do app)
    function ensureMaintCancelButton() {
        let btn = document.getElementById('btnCancelMaintenance');
        if (btn) return btn;
        const anchor = maintTipText ? maintTipText.parentElement : null;
        if (!anchor) return null;
        btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'btnCancelMaintenance';
        btn.className = 'btn-copper';
        btn.style.cssText = 'margin-top: 10px; padding: 8px 14px; font-size: 12px;';
        btn.textContent = 'Cancelar manutenção';
        btn.style.display = 'none';
        btn.addEventListener('click', () => { btn.disabled = true; requestActiveCancel(); });
        anchor.appendChild(btn);
        return btn;
    }

    // Resultado real por etapa (done/partial/erro/cancelado) a partir do lote
    function finishMaintenanceWithResults(plan, res) {
        if (maintTimerInterval) { clearInterval(maintTimerInterval); maintTimerInterval = null; }
        const results = res && Array.isArray(res.results) ? res.results : [];
        const byStep = {};
        plan.forEach((p, i) => { (byStep[p.step] = byStep[p.step] || []).push(results[i] || { outcome: 'launch-fail' }); });
        for (let step = 1; step <= 6; step++) {
            const list = byStep[step] || [];
            const outs = list.map((r) => r.outcome);
            if (outs.length && outs.every((o) => o === 'done')) setMaintStepBadge(step, 'done');
            else if (outs.some((o) => o === 'cancelled') && !outs.some(isOkOutcome)) setMaintStepBadge(step, 'skipped', 'Cancelado');
            else if (outs.every((o) => o === 'uac-cancel')) setMaintStepBadge(step, 'skipped', 'UAC recusado');
            else if (outs.every((o) => o === 'no-admin')) setMaintStepBadge(step, 'skipped', 'Pulado (app elevado)');
            else if (outs.some(isOkOutcome)) setMaintStepBadge(step, 'warn', 'Parcial');
            else setMaintStepBadge(step, 'warn', 'Falhou');
        }
        const summary = describeBatchResults(results);
        const outcome = res ? res.outcome : 'launch-fail';
        if (maintPercentText && outcome === 'done') maintPercentText.innerText = '100%';
        if (maintProgressBar) {
            if (outcome === 'done') maintProgressBar.style.width = '100%';
            maintProgressBar.style.background = outcome === 'done' ? 'linear-gradient(90deg, #cf663f, #10b981)' : (outcome === 'partial' || outcome === 'cancelled' ? '#fbbf24' : '#ef4444');
        }
        const titles = { done: 'Etapas Finalizadas (6 de 6)', partial: 'Manutenção Concluída com Avisos', cancelled: 'Manutenção Cancelada', 'uac-cancel': 'Manutenção Cancelada (UAC)' };
        if (maintStepCounter) maintStepCounter.innerText = titles[outcome] || 'Manutenção Interrompida';
        if (maintTipText) maintTipText.innerText = summary;
        if (maintSummaryText) {
            maintSummaryText.innerText = outcome === 'done'
                ? `Manutenção concluída em ${formatTimerDisplay(maintElapsedSeconds)}.`
                : `Manutenção encerrada em ${formatTimerDisplay(maintElapsedSeconds)} com resultado ${outcome === 'partial' ? 'parcial' : (outcome === 'cancelled' ? 'cancelado' : 'incompleto')}. Veja o detalhe de cada etapa.`;
        }
        if (maintFooter) maintFooter.style.display = 'flex';
        if (outcome === 'done') setStatus('success', 'Manutenção Concluída', summary);
        else if (outcome === 'partial' || outcome === 'cancelled') setStatus('warning', outcome === 'cancelled' ? 'Manutenção Cancelada' : 'Manutenção Concluída com Avisos', summary);
        else if (outcome === 'uac-cancel') setStatus('warning', 'Manutenção Cancelada', 'Permissão de Administrador recusada no UAC; só as etapas sem elevação rodaram.');
        else setStatus('error', 'Erro na Manutenção', summary);
        if (typeof calculateWastedSpace === 'function') calculateWastedSpace(true);
    }

CK_BOOT.push(function manutencaoBoot() {
    // === SISTEMA DE MODAL DE MANUTENÇÃO COM STEPPER (PROGRESSO EM TEMPO REAL) ===
    maintenanceModal = document.getElementById('maintenanceModal');
    maintTimer = document.getElementById('maintTimer');
    maintStepCounter = document.getElementById('maintStepCounter');
    maintPercentText = document.getElementById('maintPercentText');
    maintProgressBar = document.getElementById('maintProgressBar');
    maintTipText = document.getElementById('maintTipText');
    maintFooter = document.getElementById('maintFooter');
    maintSummaryText = document.getElementById('maintSummaryText');
    btnCloseMaintenance = document.getElementById('btnCloseMaintenance');

    maintTimerInterval = null;
    maintStatusWatcher = null;
    maintElapsedSeconds = 0;

    maintStepDefinitions = {
        1: { name: 'Otimização de Rede e DNS', tip: 'Liberando o cache de resolução DNS.' },
        2: { name: 'Limpeza de Arquivos Temporários', tip: 'Eliminando caches residuais e arquivos temporários do usuário e sistema.' },
        3: { name: 'Integridade de Arquivos (SFC)', tip: 'O comando SFC examina e repara arquivos protegidos do Windows. Essa etapa costuma levar de 3 a 8 minutos. O sistema está respondendo normalmente.' },
        4: { name: 'Restauração de Imagem (DISM)', tip: 'O DISM consulta o repositório de componentes do Windows para reparar a imagem do sistema. Isso pode demorar alguns minutos. Não feche a janela.' },
        5: { name: 'Otimização de Armazenamento (TRIM)', tip: 'ReTrim (SSD) ou desfragmentação (HDD) no volume do sistema.' },
        6: { name: 'Atualizações de Programas (Winget)', tip: 'Verificando se há atualizações de segurança e novas versões para os programas instalados via Winget.' }
    };

    if (btnCloseMaintenance) {
        btnCloseMaintenance.addEventListener('click', () => {
            if (maintenanceModal) maintenanceModal.classList.add('hidden');
            isAppPaused = false;
            [btnCheckup, btnFullMaintenance, btnSchedule].forEach(btn => { if (btn) btn.disabled = false; });
            document.body.style.cursor = 'default';
        });
    }

    if (btnFullMaintenance) {
        btnFullMaintenance.addEventListener('click', async () => {
            if (isIndividualRoutineRunning) {
                showToast('warning', 'Operação em Andamento', 'Aguarde a conclusão da tarefa atual antes de iniciar outra.');
                return;
            }
            startMaintenanceUI();
            setStatus('warning', 'Manutenção em Andamento', 'Executando limpeza, SFC, DISM, TRIM e Winget. Acompanhe as etapas no painel central.');

            // Um só caminho (ExecutarRotina.ps1 -Rotina lote), igual às rotinas individuais:
            // [cache DNS + %TEMP% do perfil] sem elevação -> [Windows\Temp, SFC, DISM, TRIM] num único
            // processo elevado (um UAC) -> [Winget] sem elevação. Progresso real pelo campo percent.
            const plan = [
                { routineKey: 'dns', modo: 'flush', step: 1 },
                { routineKey: 'temp', modo: 'user', step: 2 },
                { routineKey: 'temp', modo: 'system', step: 2 },
                { routineKey: 'sfc', modo: '', step: 3 },
                { routineKey: 'dism', modo: '', step: 4 },
                { routineKey: 'trim', modo: '', step: 5 },
                { routineKey: 'winget', modo: '', step: 6 }
            ];
            isIndividualRoutineRunning = true;
            const cancelBtn = ensureMaintCancelButton();
            if (cancelBtn) { cancelBtn.style.display = ''; cancelBtn.disabled = false; }
            let lastStep = 0;
            const res = await runRoutineBatch(plan.map((p) => ({ routineKey: p.routineKey, modo: p.modo })), {
                onJobId: (jobId) => { activeRoutineJob = { jobId, button: cancelBtn, name: 'Manutenção Geral' }; },
                onProgress: (p) => {
                    if (!p) return;
                    const item = Number.isInteger(p.index) ? plan[p.index] : null;
                    if (item && item.step !== lastStep) {
                        if (lastStep) setMaintStepBadge(lastStep, 'running-done');
                        lastStep = item.step;
                    }
                    if (item) setMaintStepBadge(item.step, 'running', p.cancelPending ? 'Cancelando: aguardando a etapa atual terminar com segurança...' : p.msg);
                    setMaintPercent(p.percent, item ? item.step : null);
                }
            });
            isIndividualRoutineRunning = false;
            activeRoutineJob = null;
            if (cancelBtn) cancelBtn.style.display = 'none';
            finishMaintenanceWithResults(plan, res);
        });
    }
});
