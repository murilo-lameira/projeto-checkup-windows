// =====================================================================
// CheckUP Windows - Renderer: aba Antivírus (Microsoft Defender)
// Script clássico (sandbox, sem require). Estado e leitura: checkupAPI.getSecurityStatus e
// getAntivirusDetails (sem elevação). Ações: rotina 'antivirus' do core (elevada pelo main).
// =====================================================================
let avElapsedTimer = null;
let avPageLoading = null;
// Última lista lida com elevação nesta sessão: tem precedência sobre a leitura sem Administrador
let avElevatedReport = null;
// Última resposta de checkupAPI sobre o ClamAV: { installed, elevated, dbUpdated }
let clamState = null;
// Exclusões lidas com elevação nesta sessão: null = ainda não lidas
let avExclusions = null;

const AV_SEVERITY = { 1: 'Baixa', 2: 'Moderada', 4: 'Alta', 5: 'Grave' };
// ThreatStatusID de MSFT_MpThreatDetection -> [texto, nível]
const AV_THREAT_STATUS = {
    1: ['Detectada', 'warn'], 2: ['Limpa', 'good'], 3: ['Em quarentena', 'good'], 4: ['Removida', 'good'],
    5: ['Permitida', 'warn'], 6: ['Bloqueada', 'good'], 102: ['Falha na quarentena', 'bad'],
    103: ['Falha na remoção', 'bad'], 104: ['Falha ao permitir', 'warn'], 105: ['Abandonada', 'warn'], 107: ['Falha no bloqueio', 'bad']
};

    function avFormatDate(iso, empty) {
        const t = iso ? new Date(iso) : null;
        if (!t || Number.isNaN(t.getTime())) return empty;
        return t.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    }

    function avSetFact(id, text, level) {
        const el = document.getElementById(id);
        if (!el) return;
        el.textContent = text;
        el.title = text;
        el.dataset.level = level || '';
    }

    // Veredito da proteção a partir de security:status. Sem dado = "não deu para ler", nunca "protegido".
    function describeProtection(sec) {
        const data = sec && sec.ok && sec.data ? sec.data : null;
        if (!data) return { level: 'unknown', title: 'Não foi possível ler a proteção', sub: 'O Windows não respondeu. Clique em Atualizar para tentar de novo.', name: 'Indisponível', defenderUsable: null };
        const avs = (Array.isArray(data.av) ? data.av : (data.av ? [data.av] : [])).filter((a) => a && a.name);
        const third = avs.find((a) => !a.defender && a.enabled);
        const def = data.defender && typeof data.defender === 'object' ? data.defender : null;
        const defenderUsable = def ? def.antivirus === true : false;
        if (third) {
            return third.upToDate
                ? { level: 'good', title: 'PC protegido', sub: `Quem cuida deste PC é o ${third.name}.`, name: third.name, defenderUsable }
                : { level: 'warn', title: 'Antivírus desatualizado', sub: `Abra o ${third.name} e atualize as definições dele.`, name: third.name, defenderUsable };
        }
        const name = 'Microsoft Defender';
        if (def && def.realTime === true) {
            const age = Number(def.signatureAgeDays);
            return age > 7
                ? { level: 'warn', title: 'Definições de vírus antigas', sub: `A última atualização foi há ${age} dias. Clique em Atualizar definições.`, name, defenderUsable }
                : { level: 'good', title: 'PC protegido', sub: 'O Microsoft Defender está ligado e atualizado.', name, defenderUsable };
        }
        if (def) return { level: 'bad', title: 'PC desprotegido', sub: 'A proteção em tempo real está desligada. Ligue em Otimização, no Escudo de Segurança.', name: `${name} (desligado)`, defenderUsable };
        return { level: 'unknown', title: 'Nenhum antivírus identificado', sub: 'O Windows não informou qual antivírus está ativo.', name: 'Não identificado', defenderUsable };
    }

    // "file:_C:\pasta\x.exe" -> "C:\pasta\x.exe"
    function avCleanResource(r) {
        return String(r || '').replace(/^[a-z]+:_/i, '');
    }

    function renderAvThreats(report, elevatedRead) {
        const note = document.getElementById('avThreatsNote');
        const wrap = document.getElementById('avThreatsWrap');
        const body = document.getElementById('avThreatsBody');
        const btnRemove = document.getElementById('btnAvRemove');
        if (!note || !wrap || !body) return;
        const list = report && Array.isArray(report.threats) ? report.threats : [];
        const active = report ? Number(report.activeCount) || 0 : 0;
        const total = report ? Math.max(Number(report.threatTotal) || 0, list.length) : 0;

        // "Permitida" e falhas não são "tratada", mesmo quando o Defender não as conta como ativas
        const allowed = list.filter((t) => !t.active && t.status === 5).length;
        const untreated = list.filter((t) => !t.active && t.status !== 5 && (AV_THREAT_STATUS[t.status] || ['', 'warn'])[1] !== 'good').length;
        const pending = [
            allowed ? `${allowed} detecção(ões) com ameaça permitida, que o Defender deixa passar` : '',
            untreated ? `${untreated} detecção(ões) sem confirmação de tratamento` : ''
        ].filter(Boolean).join(' e ');
        const recent = total > list.length ? ` Mostrando as ${list.length} detecções mais recentes de ${total}.` : '';

        if (active > 0) note.textContent = `${active} ameaça(s) ainda ativa(s) neste PC.${recent}`;
        else if (pending) note.textContent = `Nenhuma ameaça ativa, mas há ${pending}. Confira na Segurança do Windows.${recent}`;
        else if (recent) note.textContent = `Nenhuma ameaça ativa.${recent}`;
        else if (list.length) note.textContent = 'Nenhuma ameaça ativa. Estas já foram tratadas ou ficaram no histórico.';
        else if (elevatedRead) note.textContent = 'O Microsoft Defender não tem nenhuma ameaça registrada.';
        else note.textContent = 'Nada apareceu na leitura comum, mas o Windows pode esconder ameaças de quem não é Administrador. Para ter certeza, clique em Conferir como Administrador.';

        body.replaceChildren(...list.map((t) => {
            const tr = document.createElement('tr');
            const [label, level] = t.active ? ['Ativa', 'bad'] : (AV_THREAT_STATUS[t.status] || ['Desconhecida', 'warn']);
            const cell = (text, cls) => {
                const td = document.createElement('td');
                td.textContent = text;
                if (cls) td.className = cls;
                tr.appendChild(td);
                return td;
            };
            cell(t.name || `Ameaça ${t.id}`);
            cell(AV_SEVERITY[t.severity] || 'Não informada');
            const badge = document.createElement('span');
            badge.className = `smart-badge ${{ good: 'badge-healthy', warn: 'badge-warning', bad: 'badge-critical' }[level]}`;
            badge.textContent = label;
            cell('').appendChild(badge);
            cell(avFormatDate(t.time, '--'));
            const res = Array.isArray(t.resources) ? t.resources : (t.resources ? [t.resources] : []);
            cell(res.map(avCleanResource).join('\n') || '--', 'av-path').style.whiteSpace = 'pre-line';
            return tr;
        }));
        wrap.hidden = list.length === 0;
        if (btnRemove) btnRemove.hidden = active === 0;
    }

    // Riscos que o Defender não destaca. Leitura que falhou (null) vira aviso, nunca "tudo certo".
    function describeAvRisks(d) {
        if (!d) return [];
        const day = (iso) => avFormatDate(iso, '').split(',')[0];
        const items = [];
        // O PowerShell pode serializar uma lista de um item como objeto
        const allowed = d.allowed == null ? null : [].concat(d.allowed);
        if (!allowed) items.push('Não foi possível ler as ameaças permitidas.');
        else if (allowed.length) {
            const names = allowed.slice(0, 5).map((t) => t.name || `Ameaça ${t.id}`).join(', ');
            const more = allowed.length > 5 ? ` e mais ${allowed.length - 5}` : '';
            items.push(`Ameaças permitidas (${allowed.length}): ${names}${more}. O Defender deixa passar novos arquivos delas. Para desfazer, abra Segurança do Windows > Proteção contra vírus e ameaças > Ameaças permitidas.`);
        }
        const off = d.rtpOff;
        if (!off) items.push('Não foi possível ler se a proteção já foi desligada.');
        else if (Number(off.count) > 0) items.push(`A proteção em tempo real foi desligada ${off.count} ${Number(off.count) === 1 ? 'vez' : 'vezes'} desde ${day(off.since)}. A última foi em ${avFormatDate(off.last, 'data não informada')}.`);
        if (!d.fullScanEnd) items.push('Nenhuma verificação completa registrada neste PC.');
        return items;
    }

    function renderAvList(ul, items) {
        ul.replaceChildren(...items.map((text) => {
            const li = document.createElement('li');
            li.textContent = text;
            return li;
        }));
    }

    function renderAvExclusions() {
        const note = document.getElementById('avExclusionsNote');
        const ul = document.getElementById('avExclusionsList');
        if (!note || !ul) return;
        const list = avExclusions && avExclusions.ok ? avExclusions.list : [];
        if (!avExclusions) note.textContent = 'São pastas e arquivos que o Defender não verifica. O Windows só mostra a lista em Conferir como Administrador.';
        else if (!avExclusions.ok) note.textContent = 'Não foi possível ler as exclusões, mesmo como Administrador.';
        else if (!list.length) note.textContent = 'Nenhuma exclusão configurada.';
        else note.textContent = `O Defender não verifica ${avExclusions.total} item(ns)${avExclusions.total > list.length ? `. Mostrando ${list.length}` : ''}. Se não reconhecer algum, remova em Segurança do Windows > Proteção contra vírus e ameaças > Exclusões.`;
        const kind = { path: 'Pasta ou arquivo', extension: 'Extensão', process: 'Processo', ipaddress: 'Endereço IP' };
        renderAvList(ul, list.map((e) => `${kind[e.type] || 'Item'}: ${e.value}`));
        ul.hidden = list.length === 0;
    }

    function loadAntivirusPage(fresh) {
        if (avPageLoading) return avPageLoading;
        const force = fresh === true;
        const safe = (p) => p.catch(() => ({ ok: false }));
        avPageLoading = Promise.all([
            safe(checkupAPI.getSecurityStatus(force)),
            safe(checkupAPI.getAntivirusDetails(force)),
            isAppElevated()
        ]).then(([sec, det, elevated]) => {
            clamState = det && det.clamav ? det.clamav : null;
            renderClamState();
            const p = describeProtection(sec);
            const data = sec && sec.ok && sec.data ? sec.data : {};
            const def = data.defender || null;
            const d = det && det.ok && det.data ? det.data : null;

            const report = avElevatedReport || (d && d.threatsOk ? d : null);
            const active = report ? Number(report.activeCount) || 0 : 0;
            const hero = active > 0
                ? { level: 'bad', title: 'Ameaça ativa no PC', sub: 'Veja a lista abaixo e clique em Remover ameaças ativas.' }
                : (p.level === 'good' && p.defenderUsable !== false && d && d.allowed && [].concat(d.allowed).length
                    ? { level: 'warn', title: 'Proteção com ressalvas', sub: 'O antivírus está ligado, mas há ameaças permitidas no Microsoft Defender. Veja os pontos de atenção.' }
                    : p);
            const heroEl = document.getElementById('avHero');
            if (heroEl) heroEl.dataset.level = hero.level;
            document.getElementById('avHeroIcon').textContent = { good: 'verified_user', warn: 'warning', bad: 'error', unknown: 'shield' }[hero.level];
            document.getElementById('avHeroTitle').textContent = hero.title;
            document.getElementById('avHeroSub').textContent = hero.sub;

            avSetFact('avFactName', p.name, p.level === 'unknown' ? '' : p.level);
            const viaOther = p.level === 'good' && def && def.realTime !== true;
            if (!def) avSetFact('avFactRealtime', 'Indisponível');
            else if (def.realTime === true) avSetFact('avFactRealtime', 'Ligada', 'good');
            else avSetFact('avFactRealtime', viaOther ? 'Pelo outro antivírus' : 'Desligada', viaOther ? '' : 'bad');
            if (data.cloud === true) avSetFact('avFactCloud', 'Ligada', 'good');
            else if (data.cloud === false) avSetFact('avFactCloud', 'Desligada', p.defenderUsable ? 'warn' : '');
            else avSetFact('avFactCloud', 'Indisponível');
            avSetFact('avFactSignatures', d && d.signatureVersion ? `${avFormatDate(d.signatureUpdated, 'Data não informada')} (${d.signatureVersion})` : 'Indisponível', def && Number(def.signatureAgeDays) > 7 ? 'warn' : '');
            avSetFact('avFactQuick', d ? avFormatDate(d.quickScanEnd, 'Nunca') : 'Indisponível');
            avSetFact('avFactFull', d ? avFormatDate(d.fullScanEnd, 'Nunca') : 'Indisponível', d && !d.fullScanEnd && p.defenderUsable !== false ? 'warn' : '');

            // Outro antivírus no comando: as ações do Defender não funcionam
            const blocked = p.defenderUsable === false;
            const risks = blocked ? [] : describeAvRisks(d);
            renderAvList(document.getElementById('avRisksList'), risks);
            document.getElementById('avRisks').hidden = risks.length === 0;
            renderAvExclusions();
            ['btnAvQuick', 'btnAvFull', 'btnAvOffline', 'btnAvUpdate', 'btnAvThreats', 'btnAvRemove'].forEach((id) => {
                const b = document.getElementById(id);
                if (!b || (activeRoutineJob && activeRoutineJob.button === b)) return;
                b.disabled = blocked;
                b.title = blocked ? 'O Microsoft Defender está desligado neste PC. Use o antivírus ativo.' : '';
            });

            if (blocked) {
                renderAvThreats(null, false);
                document.getElementById('avThreatsNote').textContent = 'O Microsoft Defender está desligado neste PC. Veja as ameaças no antivírus ativo.';
            } else {
                renderAvThreats(report, !!avElevatedReport || (elevated && !!report));
            }
        }).finally(() => { avPageLoading = null; });
        return avPageLoading;
    }

    // Achados da rotina 'analise'. Interrompida ou com falha, não sobra tabela de uma análise antiga.
    function renderAvAnalysis(st, text) {
        const list = st && st.findings ? [].concat(st.findings) : [];
        const total = Math.max(Number(st && st.findingsTotal) || 0, list.length);
        let note = text;
        if (list.length) note += ' Um sinal suspeito não prova que há vírus: confira o que você não reconhece antes de apagar qualquer coisa.';
        else if (st && st.outcome === 'done') note += ' Isso não garante que o PC está sem vírus; use também as verificações do antivírus.';
        if (total > list.length) note += ` Mostrando ${list.length} de ${total}.`;
        document.getElementById('avAnalysisNote').textContent = note;
        document.getElementById('avAnalysisBody').replaceChildren(...list.map((f) => {
            const tr = document.createElement('tr');
            const high = f.level === 'alto';
            const badge = document.createElement('span');
            badge.className = `smart-badge ${high ? 'badge-critical' : 'badge-warning'}`;
            badge.textContent = high ? 'Alto' : 'Médio';
            tr.appendChild(document.createElement('td')).appendChild(badge);
            [`${f.area}: ${f.title}`, f.reason, f.target].forEach((value, i) => {
                const td = document.createElement('td');
                td.textContent = value || '--';
                if (i === 2) td.className = 'av-path';
                tr.appendChild(td);
            });
            return tr;
        }));
        document.getElementById('avAnalysisWrap').hidden = list.length === 0;
    }

    // Painel do ClamAV: sem ele instalado, só aparece o botão de instalar
    function renderClamState() {
        const s = clamState;
        const installed = !!(s && s.installed);
        const elevated = !!(s && s.elevated);
        ['btnClamInstall', 'btnClamQuick', 'btnClamFull', 'btnClamUpdate'].forEach((id) => {
            const b = document.getElementById(id);
            if (!b || (activeRoutineJob && activeRoutineJob.button === b)) return;
            b.hidden = (id === 'btnClamInstall') === installed;
            b.disabled = elevated;
            b.title = elevated ? 'Abra o CheckUP sem administrador para usar o ClamAV.' : '';
        });
        let note = 'Não foi possível conferir se o ClamAV está instalado.';
        if (s && !installed) note = 'O ClamAV não está instalado neste PC.';
        else if (elevated) note = 'Abra o CheckUP sem administrador para usar o ClamAV.';
        else if (installed) note = s.dbUpdated ? `Lista de vírus atualizada em ${avFormatDate(s.dbUpdated, 'data não informada')}. Depois de um dia, ela é renovada antes da verificação.` : 'A lista de vírus ainda não foi baixada. Ela é baixada na primeira verificação.';
        document.getElementById('clamNote').textContent = note;
    }

    function renderClamFindings(st) {
        const list = st && st.clamFindings ? [].concat(st.clamFindings) : [];
        const total = Math.max(Number(st && st.clamFindingsTotal) || 0, list.length);
        document.getElementById('clamBody').replaceChildren(...list.map((f) => {
            const tr = document.createElement('tr');
            [f.name, f.path].forEach((value, i) => {
                const td = document.createElement('td');
                td.textContent = value || '--';
                if (i === 1) td.className = 'av-path';
                tr.appendChild(td);
            });
            return tr;
        }));
        document.getElementById('clamWrap').hidden = list.length === 0;
        if (!list.length) return '';
        return ` Pode haver engano: confira o arquivo antes de apagar.${total > list.length ? ` Mostrando ${list.length} de ${total}.` : ''}`;
    }

    function setAvResult(level, text, id = 'avResult') {
        const el = document.getElementById(id);
        if (!el) return;
        el.hidden = false;
        el.dataset.level = level;
        el.textContent = text;
    }

    // Executa um modo da rotina 'antivirus'. O Defender não dá percentual: mostra o tempo decorrido.
    async function runAntivirusAction(btn, modo, name, riskKey, routineKey = 'antivirus') {
        if (activeRoutineJob && activeRoutineJob.button === btn) {
            const canStop = routineKey === 'analise' || (routineKey === 'clamav' && modo === 'atualizar') || modo === 'rapida' || modo === 'completa';
            if (!canStop) { showToast('info', name, 'Esta etapa termina sozinha.'); return; }
            const stop = await showDialog({ title: 'Cancelar verificação', icon: '⏹️', message: 'Parar a verificação agora? A parte que falta do PC não será verificada.', confirmText: 'Parar verificação', cancelText: 'Continuar', initialFocus: 'cancel', returnFocus: btn });
            if (stop) requestActiveCancel();
            return;
        }
        if (isRoutineBusy()) return;
        if (riskKey && !(await confirmRoutineRisk(riskKey, btn))) return;
        if (isRoutineBusy()) return;

        const analysis = routineKey === 'analise';
        const clam = routineKey === 'clamav';
        const setResult = clam ? (level, text) => setAvResult(level, text, 'clamResult') : setAvResult;
        const show = analysis ? (_, text) => { document.getElementById('avAnalysisNote').textContent = text; } : setResult;
        if (clam) renderClamFindings(null);
        const startedAt = Date.now();
        const tick = () => {
            const s = Math.floor((Date.now() - startedAt) / 1000);
            const two = (n) => String(n).padStart(2, '0');
            const h = Math.floor(s / 3600);
            show('', `${name} em andamento há ${h ? `${h}:` : ''}${two(Math.floor(s / 60) % 60)}:${two(s % 60)}.${analysis || (clam && modo !== 'instalar') ? '' : ' Se o Windows pedir permissão de Administrador, aceite.'}`);
        };
        tick();
        avElapsedTimer = setInterval(tick, 1000);
        let st = null;
        try {
            st = await executeIndividualRoutine(routineKey, { name, button: btn, modo });
        } finally {
            clearInterval(avElapsedTimer);
            avElapsedTimer = null;
        }
        const outcome = st ? st.outcome : 'launch-fail';
        const level = outcome === 'done' ? 'good' : (outcome === 'error' || outcome === 'launch-fail' || outcome === 'stalled' ? 'bad' : 'warn');
        const fallback = outcome === 'uac-cancel' ? 'A permissão de Administrador foi recusada. Nada foi feito.' : `${name}: não foi possível concluir.`;
        const text = (st && outcome !== 'uac-cancel' && st.msg) || fallback;
        if (analysis) {
            renderAvAnalysis(st, text);
            return;
        }
        if (clam) {
            setResult(level, text + renderClamFindings(st));
            loadAntivirusPage(true);
            return;
        }
        setResult(level, text);
        if (st && Array.isArray(st.threats)) avElevatedReport = { threats: st.threats, threatTotal: st.threatTotal, activeCount: st.activeCount };
        if (st && typeof st.exclusionsOk === 'boolean') {
            const list = st.exclusions ? [].concat(st.exclusions) : [];
            avExclusions = { ok: st.exclusionsOk, list, total: Number(st.exclusionsTotal) || list.length };
        }
        loadAntivirusPage(true);
    }

CK_BOOT.push(function antivirusBoot() {
    [
        ['btnAvQuick', 'rapida', 'Verificação rápida'],
        ['btnAvFull', 'completa', 'Verificação completa', 'avFull'],
        ['btnAvOffline', 'offline', 'Verificação offline', 'avOffline'],
        ['btnAvUpdate', 'atualizar', 'Atualização das definições'],
        ['btnAvThreats', 'ameacas', 'Leitura das ameaças'],
        ['btnAvRemove', 'remover', 'Remoção de ameaças', 'avRemove']
    ].forEach(([id, modo, name, riskKey]) => {
        const btn = document.getElementById(id);
        if (btn) btn.addEventListener('click', () => runAntivirusAction(btn, modo, name, riskKey));
    });
    const analyze = document.getElementById('btnAvAnalyze');
    if (analyze) analyze.addEventListener('click', () => runAntivirusAction(analyze, '', 'Análise do CheckUP', null, 'analise'));
    [
        ['btnClamInstall', 'instalar', 'Instalação do ClamAV', 'clamInstall'],
        ['btnClamQuick', 'rapida', 'Verificação rápida do ClamAV'],
        ['btnClamFull', 'completa', 'Verificação completa do ClamAV', 'clamFull'],
        ['btnClamUpdate', 'atualizar', 'Atualização da lista de vírus']
    ].forEach(([id, modo, name, riskKey]) => {
        const btn = document.getElementById(id);
        if (btn) btn.addEventListener('click', () => runAntivirusAction(btn, modo, name, riskKey, 'clamav'));
    });
    document.getElementById('btnAvRefresh')?.addEventListener('click', () => loadAntivirusPage(true));
});
