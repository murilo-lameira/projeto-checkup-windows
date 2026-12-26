// =====================================================================
// CheckUP Windows - Renderer: Manutenção Geral (modal com stepper)
// Script clássico (sandbox, sem require). Funções e estado são globais compartilhados entre os
// scripts de src/renderer/ (ordem em index.html); o boot da área roda no DOMContentLoaded.
//
// O que a tela mostra a cada momento:
//  - cada etapa com o próprio estado (na fila, em curso, concluída, parcial, falhou, pulada,
//    cancelada), o tempo dela e o motivo do resultado, aplicados assim que a etapa termina;
//  - o painel "Agora" com a última mensagem da rotina e o sinal de vida do processo (o main
//    reenvia o status a cada ~4 s com o PID conferido, mesmo quando o SFC/Winget não escreve nada).
// =====================================================================
let maintenanceModal, maintTimer, maintStepCounter, maintPercentText, maintProgressBar, maintTipText, maintFooter, maintSummaryText, btnCloseMaintenance, maintTimerInterval, maintElapsedSeconds, maintStepDefinitions;
let maintLive, maintLiveMeta, maintLiveHint, maintRun;

const MAINT_STEPS = 6;
// Sem novidade da rotina por este tempo: o painel explica que algumas etapas ficam paradas mesmo vivas
const MAINT_QUIET_MS = 60000;
// Sem nenhum evento do main por este tempo (nem o sinal de vida): algo travou na comunicação
const MAINT_SILENT_MS = 15000;

// Resultado de um item -> estado visual, selo e explicação padrão quando a rotina não deu mensagem
const MAINT_OUTCOME_VIEW = {
    done: { state: 'done', badge: 'Concluída' },
    warning: { state: 'warn', badge: 'Com avisos' },
    partial: { state: 'warn', badge: 'Parcial' },
    cancelled: { state: 'skipped', badge: 'Cancelada', why: 'Cancelada por você antes de rodar ou no meio da etapa.' },
    'uac-cancel': { state: 'skipped', badge: 'UAC recusado', why: 'A permissão de administrador foi recusada (ou a janela do UAC foi fechada), então esta etapa não rodou.' },
    'no-admin': { state: 'skipped', badge: 'Pulada', why: 'Pulada porque o CheckUP está aberto como administrador; esta limpeza só roda no seu perfil, sem elevação.' },
    admin: { state: 'error', badge: 'Sem permissão', why: 'O Windows não concedeu permissão de administrador para esta etapa.' },
    error: { state: 'error', badge: 'Falhou', why: 'A rotina terminou com erro.' },
    stalled: { state: 'error', badge: 'Sem resposta', why: 'A rotina parou de responder e foi abandonada.' },
    'launch-fail': { state: 'error', badge: 'Não iniciou', why: 'Não foi possível iniciar o PowerShell desta etapa.' }
};

// Dica mostrada quando a etapa fica muito tempo sem mensagem nova, mas o processo segue vivo
const MAINT_QUIET_HINT = {
    sfc: 'O SFC costuma ficar vários minutos no mesmo ponto. Enquanto o processo estiver ativo, ele está trabalhando.',
    dism: 'O DISM costuma parar em 20%, 40% ou 62% por vários minutos. Enquanto o processo estiver ativo, ele está trabalhando.',
    winget: 'O Winget baixa e instala cada atualização em silêncio; programas grandes levam alguns minutos.',
    trim: 'Em HDD a desfragmentação pode levar bastante tempo.',
    temp: 'Pastas temporárias muito cheias levam mais tempo para varrer.'
};

    function formatTimerDisplay(seconds) {
        const s = Math.max(0, Math.floor(seconds));
        const h = Math.floor(s / 3600);
        const mins = Math.floor((s % 3600) / 60);
        const secs = s % 60;
        const mmss = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
        return h > 0 ? `${h}:${mmss}` : mmss;
    }

    // "agora", "12 s", "3 min", "1 h 05 min"
    function formatAgo(ms) {
        const s = Math.max(0, Math.round(ms / 1000));
        if (s < 2) return 'agora';
        if (s < 60) return `${s} s`;
        const m = Math.floor(s / 60);
        if (m < 60) return `${m} min`;
        return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
    }

    function maintStepEl(step) { return document.getElementById(`maintStep${step}`); }

    // Desenha UMA etapa a partir do estado guardado em maintRun.steps[step]
    function renderMaintStep(step) {
        const el = maintStepEl(step);
        const st = maintRun && maintRun.steps[step];
        if (!el || !st) return;
        const cls = { pending: 'pending', waiting: 'pending', running: 'running', done: 'done', warn: 'warn', error: 'error', skipped: 'skipped' }[st.state] || 'pending';
        el.className = `maint-step-item step-state-${cls}`;
        el.setAttribute('aria-current', st.state === 'running' ? 'step' : 'false');
        const badge = el.querySelector('.maint-step-badge');
        if (badge) {
            const badgeCls = { pending: 'badge-pending', waiting: 'badge-pending', running: 'badge-running', done: 'badge-done', warn: 'badge-warn', error: 'badge-error', skipped: 'badge-skipped' }[st.state];
            badge.className = `maint-step-badge ${badgeCls || 'badge-pending'}`;
            badge.textContent = st.badge || 'Na fila';
        }
        const icon = el.querySelector('.step-num');
        if (icon) icon.textContent = { running: '⚡', done: '✓', warn: '!', error: '✕', skipped: '–' }[st.state] || String(step);
        const detail = el.querySelector('.maint-step-detail');
        if (detail) {
            detail.textContent = st.detail || '';
            detail.hidden = !st.detail;
        }
        renderMaintStepTime(step);
    }

    function renderMaintStepTime(step) {
        const el = maintStepEl(step);
        const st = maintRun && maintRun.steps[step];
        const t = el ? el.querySelector('.maint-step-time') : null;
        if (!t || !st) return;
        let ms = null;
        if (st.state === 'running' && st.startedAt) ms = Date.now() - st.startedAt;
        else if (st.durationMs !== null && st.durationMs !== undefined) ms = st.durationMs;
        t.textContent = ms === null ? '' : (ms < 1000 && st.state !== 'running' ? '< 1 s' : formatTimerDisplay(ms / 1000));
        t.title = st.state === 'running' ? 'Tempo nesta etapa' : (ms === null ? '' : 'Duração da etapa');
    }

    function newMaintRun(plan) {
        const steps = {};
        for (let s = 1; s <= MAINT_STEPS; s++) {
            steps[s] = { state: 'pending', badge: 'Na fila', detail: '', startedAt: null, durationMs: null, indexes: [] };
        }
        plan.forEach((p, i) => steps[p.step].indexes.push(i));
        return {
            plan, steps, items: {}, current: null, currentStep: null, msg: '',
            lastEventAt: Date.now(), lastChangeAt: Date.now(), alive: null, waitingUac: false, finished: false, cancelPending: false
        };
    }

    function resetMaintenanceUI(plan) {
        if (maintTimerInterval) { clearInterval(maintTimerInterval); maintTimerInterval = null; }
        maintRun = newMaintRun(plan || []);
        maintElapsedSeconds = 0;
        if (maintTimer) maintTimer.innerText = '00:00';
        if (maintPercentText) maintPercentText.innerText = '0%';
        if (maintProgressBar) { maintProgressBar.style.width = '0%'; maintProgressBar.style.background = ''; }
        if (maintFooter) maintFooter.style.display = 'none';
        for (let s = 1; s <= MAINT_STEPS; s++) renderMaintStep(s);
        renderMaintCounter();
        setMaintLive('wait', 'Preparando', 'Iniciando a manutenção. O computador continua utilizável.', '');
    }

    function startMaintenanceUI(plan) {
        resetMaintenanceUI(plan);
        isAppPaused = true;
        [btnCheckup, btnFullMaintenance, btnSchedule].forEach(btn => { if (btn) btn.disabled = true; });
        if (maintenanceModal) maintenanceModal.classList.remove('hidden');
        const startedAt = Date.now();
        // Um relógio só: cronômetro geral, tempo da etapa em curso e "atualizado há"
        maintTimerInterval = setInterval(() => {
            maintElapsedSeconds = Math.floor((Date.now() - startedAt) / 1000);
            if (maintTimer) maintTimer.innerText = formatTimerDisplay(maintElapsedSeconds);
            if (maintRun && maintRun.currentStep) renderMaintStepTime(maintRun.currentStep);
            renderMaintLiveness();
        }, 1000);
    }

    // Contador honesto: quantas etapas terminaram e como, em vez de "Etapa N de 6"
    function renderMaintCounter() {
        if (!maintStepCounter || !maintRun) return;
        const states = Object.values(maintRun.steps).map((s) => s.state);
        const finished = states.filter((s) => ['done', 'warn', 'error', 'skipped'].includes(s)).length;
        const parts = [`${finished} de ${MAINT_STEPS} etapas finalizadas`];
        const err = states.filter((s) => s === 'error').length;
        const warn = states.filter((s) => s === 'warn').length;
        const skip = states.filter((s) => s === 'skipped').length;
        if (err) parts.push(`${err} com falha`);
        if (warn) parts.push(`${warn} parcial${warn > 1 ? 'is' : ''}`);
        if (skip) parts.push(`${skip} não rodou`);
        maintStepCounter.innerText = parts.join(' · ');
    }

    function setMaintLive(mode, meta, text, hint) {
        if (maintLive) maintLive.className = `maint-live live-${mode}`;
        if (maintLiveMeta) maintLiveMeta.textContent = meta || '';
        if (maintTipText && text !== null && text !== undefined) maintTipText.textContent = text;
        if (maintLiveHint) { maintLiveHint.textContent = hint || ''; maintLiveHint.hidden = !hint; }
    }

    // Sinal de vida, recalculado a cada segundo a partir do último evento do main
    function renderMaintLiveness() {
        const run = maintRun;
        if (!run || run.finished) return;
        const now = Date.now();
        const sinceEvent = now - run.lastEventAt;
        const quiet = now - run.lastChangeAt;
        const routine = run.current ? run.current.routineKey : '';
        const label = (run.currentStep && maintStepDefinitions[run.currentStep]) ? maintStepDefinitions[run.currentStep].name : 'a manutenção';
        if (run.waitingUac) {
            setMaintLive('wait', `aguardando você · ${formatAgo(sinceEvent)}`, null,
                'Confirme a janela de Controle de Conta de Usuário (UAC) do Windows. Se ela não apareceu, procure o ícone piscando na barra de tarefas.');
            return;
        }
        if (run.alive === false) {
            setMaintLive('dead', 'o processo não responde', null, `O processo de "${label}" não está mais ativo. O CheckUP vai registrar o resultado e seguir para a próxima etapa.`);
            return;
        }
        if (sinceEvent > MAINT_SILENT_MS) {
            setMaintLive('quiet', `sem sinal há ${formatAgo(sinceEvent)}`, null, 'O CheckUP não recebe notícias do processo. Se continuar assim por vários minutos, use "Cancelar manutenção".');
            return;
        }
        const aliveTxt = run.alive === true ? 'processo ativo · ' : '';
        if (quiet >= MAINT_QUIET_MS) {
            setMaintLive('quiet', `${aliveTxt}sem mensagem nova há ${formatAgo(quiet)}`, null,
                MAINT_QUIET_HINT[routine] || 'Algumas etapas ficam um bom tempo sem mudar de mensagem. Enquanto o processo estiver ativo, ele está trabalhando.');
            return;
        }
        const ago = formatAgo(quiet);
        setMaintLive(run.alive === true ? 'ok' : 'wait', `${aliveTxt}atualizado ${ago === 'agora' ? 'agora' : 'há ' + ago}`, null, run.cancelPending ? 'Cancelamento pedido: a etapa atual termina com segurança antes de parar.' : '');
    }

    // Recalcula o estado de uma etapa a partir dos itens dela (a etapa 2 tem dois: perfil e Windows\Temp)
    function refreshMaintStep(step) {
        const run = maintRun;
        const st = run.steps[step];
        const results = st.indexes.map((i) => run.items[i]).filter(Boolean);
        const allDone = results.length === st.indexes.length && st.indexes.length > 0;
        const running = run.current && st.indexes.includes(run.current.index) && !run.items[run.current.index];
        if (results.length) {
            const durs = results.map((r) => r.durationMs).filter((d) => Number.isFinite(d));
            if (durs.length) st.durationMs = durs.reduce((a, b) => a + b, 0);
        }
        if (allDone) {
            const views = results.map((r) => MAINT_OUTCOME_VIEW[r.outcome] || MAINT_OUTCOME_VIEW.error);
            const ok = views.filter((v) => v.state === 'done' || v.state === 'warn').length;
            let view;
            if (views.every((v) => v.state === 'done')) view = views[0];
            else if (ok > 0) view = views.find((v) => v.state === 'warn') || { state: 'warn', badge: 'Parcial' };
            else if (views.every((v) => v.state === 'skipped')) view = views[0];
            else view = views.find((v) => v.state === 'error') || views[0];
            st.state = view.state;
            st.badge = view.badge;
            // Motivo: a mensagem da própria rotina; com vários itens, cada um com seu rótulo
            const lines = results.map((r) => {
                const v = MAINT_OUTCOME_VIEW[r.outcome] || MAINT_OUTCOME_VIEW.error;
                let why = (r.msg || '').trim() || v.why || '';
                if (r.outcome === 'error' && Number.isInteger(r.exitCode) && r.exitCode !== 0 && !/c[oó]digo/i.test(why)) why += ` (código ${r.exitCode})`;
                if (results.length > 1) {
                    const tag = r.modo === 'user' ? 'Perfil' : (r.modo === 'system' ? 'Windows' : (r.modo || r.routineKey));
                    return `${tag}: ${why}`;
                }
                return why;
            }).filter(Boolean);
            st.detail = lines.join(' · ');
            if (st.durationMs === null && st.startedAt) st.durationMs = Date.now() - st.startedAt;
            if (run.currentStep === step) run.currentStep = null;
        } else if (running) {
            st.state = 'running';
            st.badge = run.waitingUac ? 'Aguardando UAC' : (run.cancelPending ? 'Cancelando...' : 'Em curso');
            if (!st.startedAt) st.startedAt = Date.now();
            st.detail = '';
        } else if (results.length) {
            // Parte da etapa terminou e o resto roda em outro trecho (ex.: Windows\Temp depois do UAC)
            st.state = 'waiting';
            st.badge = 'Continua adiante';
            st.detail = 'Parte desta etapa já rodou; o restante precisa de permissão de administrador e roda em seguida.';
        }
        renderMaintStep(step);
    }

    function applyFinishedItems(list) {
        if (!Array.isArray(list) || !maintRun) return;
        const touched = new Set();
        list.forEach((f) => {
            if (!f || !Number.isInteger(f.index) || !maintRun.plan[f.index]) return;
            const planned = maintRun.plan[f.index];
            maintRun.items[f.index] = { ...f, routineKey: f.routineKey || planned.routineKey, modo: typeof f.modo === 'string' ? f.modo : planned.modo };
            touched.add(maintRun.plan[f.index].step);
        });
        touched.forEach((step) => refreshMaintStep(step));
        if (touched.size) renderMaintCounter();
    }

    function setMaintPercent(percent) {
        const pct = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
        if (maintProgressBar) maintProgressBar.style.width = `${pct}%`;
        if (maintPercentText) maintPercentText.innerText = `${pct}%`;
    }

    function scrollMaintStepIntoView(step) {
        const el = maintStepEl(step);
        if (!el || typeof el.scrollIntoView !== 'function') return;
        const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        el.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
    }

    // Um evento do lote (main): segment-start | progress | heartbeat | segment-end
    function handleMaintProgress(p) {
        const run = maintRun;
        if (!p || !run || run.finished) return;
        const now = Date.now();
        run.lastEventAt = now;
        run.cancelPending = p.cancelPending === true;
        if (Number.isFinite(p.percent)) setMaintPercent(p.percent);
        applyFinishedItems(p.finished);

        if (p.kind === 'segment-end') {
            run.waitingUac = false;
            run.current = null;
            renderMaintLiveness();
            return;
        }

        const item = Number.isInteger(p.index) ? run.plan[p.index] : null;
        if (!item) return;
        const prevStep = run.currentStep;
        run.current = { index: p.index, routineKey: item.routineKey };
        run.waitingUac = p.kind === 'segment-start' && p.viaUac === true;
        if (p.kind === 'heartbeat') {
            run.alive = p.alive === true ? true : (p.alive === false ? false : run.alive);
            run.lastChangeAt = now - (Number(p.quietMs) || 0);
        } else {
            run.alive = p.kind === 'progress' ? true : null;
            run.lastChangeAt = now;
        }

        if (!run.items[p.index]) {
            run.currentStep = item.step;
            refreshMaintStep(item.step);
            if (prevStep !== item.step) { renderMaintCounter(); scrollMaintStepIntoView(item.step); }
        }
        if (prevStep && prevStep !== item.step && run.steps[prevStep].state === 'running') {
            // Etapa anterior saiu de cena sem resultado ainda: deixa de parecer "em curso"
            const st = run.steps[prevStep];
            st.state = 'waiting';
            st.badge = 'Aguardando resultado';
            renderMaintStep(prevStep);
        }

        const def = maintStepDefinitions[item.step];
        let text;
        if (run.waitingUac) text = `Pedindo permissão de administrador para: ${p.indexes ? [...new Set(p.indexes.map((i) => maintStepDefinitions[run.plan[i].step].name))].join(', ') : def.name}.`;
        else if (p.msg) text = String(p.msg).replace(/^Lote: \d+ de \d+ - /, '');
        else text = def ? def.tip : '';
        if (run.cancelPending && text) text = text.replace(/^Cancelamento pedido: /, '');
        if (text) { run.msg = text; if (maintTipText) maintTipText.textContent = run.waitingUac || !def ? text : `${def.name}: ${text}`; }
        renderMaintLiveness();
    }

    // Botão "Cancelar" no painel "Agora" (fica no index.html)
    function ensureMaintCancelButton() {
        const btn = document.getElementById('btnCancelMaintenance');
        if (btn && !btn.dataset.bound) {
            btn.dataset.bound = '1';
            btn.addEventListener('click', () => {
                btn.disabled = true;
                btn.textContent = 'Cancelando...';
                if (maintRun) maintRun.cancelPending = true;
                requestActiveCancel();
            });
        }
        return btn;
    }

    // Resultado final (autoritativo) por etapa a partir do lote
    function finishMaintenanceWithResults(plan, res) {
        if (maintTimerInterval) { clearInterval(maintTimerInterval); maintTimerInterval = null; }
        const run = maintRun || newMaintRun(plan);
        const results = res && Array.isArray(res.results) ? res.results : [];
        run.current = null;
        run.waitingUac = false;
        applyFinishedItems(plan.map((p, i) => {
            const r = results[i] || { routineKey: p.routineKey, modo: p.modo, outcome: 'launch-fail' };
            const st = r.status && typeof r.status === 'object' ? r.status : {};
            const prev = run.items[i];
            return {
                index: i, routineKey: r.routineKey || p.routineKey, modo: r.modo || p.modo, outcome: r.outcome,
                msg: typeof st.msg === 'string' ? st.msg : (prev ? prev.msg : ''),
                durationMs: Number.isFinite(st.durationMs) ? st.durationMs : (prev ? prev.durationMs : null),
                exitCode: Number.isInteger(r.exitCode) ? r.exitCode : null
            };
        }));
        run.finished = true;
        run.currentStep = null;

        const summary = describeBatchResults(results);
        const outcome = res ? res.outcome : 'launch-fail';
        const states = Object.values(run.steps).map((s) => s.state);
        const okSteps = states.filter((s) => s === 'done').length;
        let freed = 0;
        results.forEach((r) => { if (isOkOutcome(r.outcome)) freed += routineFreedMB(r.status).mb; });
        const freedTxt = freed > 0 ? ` ${freed.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB liberados.` : '';

        // Todas as etapas chegaram ao fim (com ou sem falha): a barra fecha; a cor diz como foi
        if (outcome !== 'cancelled') setMaintPercent(100);
        if (maintProgressBar) {
            maintProgressBar.style.background = outcome === 'done'
                ? 'linear-gradient(90deg, var(--copper-primary), var(--emerald-healthy))'
                : (outcome === 'partial' || outcome === 'cancelled' || outcome === 'uac-cancel' ? 'var(--amber-warning)' : 'var(--red-critical)');
        }
        renderMaintCounter();
        const head = {
            done: 'Tudo certo: as 6 etapas foram concluídas.',
            partial: `${okSteps} de ${MAINT_STEPS} etapas concluídas sem ressalvas. Veja o motivo embaixo de cada etapa marcada.`,
            cancelled: 'Manutenção cancelada. As etapas que já tinham rodado mantêm o resultado.',
            'uac-cancel': 'A permissão de administrador foi recusada; só as etapas sem elevação rodaram.'
        }[outcome] || 'A manutenção não conseguiu concluir as etapas. O motivo de cada falha está embaixo dela.';
        setMaintLive('final', `encerrada em ${formatTimerDisplay(maintElapsedSeconds)}`, head + freedTxt, '');
        if (maintSummaryText) {
            maintSummaryText.innerText = outcome === 'done'
                ? `Manutenção concluída em ${formatTimerDisplay(maintElapsedSeconds)}.`
                : `Manutenção encerrada em ${formatTimerDisplay(maintElapsedSeconds)}: ${okSteps} de ${MAINT_STEPS} etapas concluídas.`;
        }
        const summaryBox = maintSummaryText ? maintSummaryText.parentElement : null;
        if (summaryBox) summaryBox.classList.toggle('is-warn', outcome !== 'done');
        if (maintFooter) maintFooter.style.display = 'flex';
        if (outcome === 'done') setStatus('success', 'Manutenção Concluída', summary);
        else if (outcome === 'partial' || outcome === 'cancelled') setStatus('warning', outcome === 'cancelled' ? 'Manutenção Cancelada' : 'Manutenção Concluída com Avisos', summary);
        else if (outcome === 'uac-cancel') setStatus('warning', 'Manutenção Cancelada', 'Permissão de Administrador recusada no UAC; só as etapas sem elevação rodaram.');
        else setStatus('error', 'Erro na Manutenção', summary);
        if (typeof calculateWastedSpace === 'function') calculateWastedSpace(true);
    }

CK_BOOT.push(function manutencaoBoot() {
    // === MODAL DE MANUTENÇÃO COM STEPPER (PROGRESSO EM TEMPO REAL) ===
    maintenanceModal = document.getElementById('maintenanceModal');
    maintTimer = document.getElementById('maintTimer');
    maintStepCounter = document.getElementById('maintStepCounter');
    maintPercentText = document.getElementById('maintPercentText');
    maintProgressBar = document.getElementById('maintProgressBar');
    maintTipText = document.getElementById('maintTipText');
    maintFooter = document.getElementById('maintFooter');
    maintSummaryText = document.getElementById('maintSummaryText');
    btnCloseMaintenance = document.getElementById('btnCloseMaintenance');
    maintLive = document.getElementById('maintLive');
    maintLiveMeta = document.getElementById('maintLiveMeta');
    maintLiveHint = document.getElementById('maintLiveHint');

    maintTimerInterval = null;
    maintElapsedSeconds = 0;
    maintRun = null;

    maintStepDefinitions = {
        1: { name: 'Rede e DNS', tip: 'Liberando o cache de resolução DNS.' },
        2: { name: 'Temporários', tip: 'Apagando arquivos temporários do perfil e do Windows.' },
        3: { name: 'SFC', tip: 'Verificando e reparando arquivos protegidos do Windows (sfc /scannow). Costuma levar de 3 a 15 minutos.' },
        4: { name: 'DISM', tip: 'Reparando a imagem de componentes do Windows (/RestoreHealth). Pode levar vários minutos.' },
        5: { name: 'TRIM', tip: 'ReTrim (SSD) ou desfragmentação (HDD) no volume do sistema.' },
        6: { name: 'Winget', tip: 'Instalando em silêncio as atualizações de programas disponíveis no Winget.' }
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
            startMaintenanceUI(plan);
            setStatus('warning', 'Manutenção em Andamento', 'Executando limpeza, SFC, DISM, TRIM e Winget. Acompanhe as etapas no painel central.');
            isIndividualRoutineRunning = true;
            const cancelBtn = ensureMaintCancelButton();
            if (cancelBtn) { cancelBtn.hidden = false; cancelBtn.disabled = false; cancelBtn.textContent = 'Cancelar manutenção'; }
            const res = await runRoutineBatch(plan.map((p) => ({ routineKey: p.routineKey, modo: p.modo })), {
                onJobId: (jobId) => { activeRoutineJob = { jobId, button: cancelBtn, name: 'Manutenção Geral' }; },
                onProgress: handleMaintProgress
            });
            isIndividualRoutineRunning = false;
            activeRoutineJob = null;
            if (cancelBtn) cancelBtn.hidden = true;
            finishMaintenanceWithResults(plan, res);
        });
    }
});
