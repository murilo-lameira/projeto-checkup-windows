// =====================================================================
// CheckUP Windows - Renderer: Rotinas individuais, selos de risco e prévia do limpador de registro
// Script clássico (sandbox, sem require). Funções e estado são globais compartilhados entre os
// scripts de src/renderer/ (ordem em index.html); o boot da área roda no DOMContentLoaded.
// =====================================================================
let btnTriggerFullMaint, isIndividualRoutineRunning, singleRoutineButtons, RISK_LABELS, RISK_ICONS, ROUTINE_RISK, REG_PREVIEW_VISIBLE_ROWS, REG_HKCU_ELEVATED_TEXT, BATCHABLE_ROUTINES, DUP_PREVIEW_MAX_GROUPS;
// Rotina/lote em andamento: { jobId, button, name } (cancelamento só pelo jobId)
let activeRoutineJob = null;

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
                    let res = null;
                    try { res = await checkupAPI.relaunchAsAdmin(); } catch (_) { res = null; }
                    if (res && res.portable) {
                        // Versão portátil: o main não relança elevado (pasta temporária gravável)
                        setStatus('warning', 'Versão Portátil', res.error);
                        showAlert(res.error, 'Versão Portátil', 'ℹ️');
                    } else if (!res || !res.ok) {
                        showToast('warning', 'Elevação UAC', (res && res.error) || 'Não foi possível elevar automaticamente.');
                    }
                }
            );
        }
    }

    // Converte o resultado de um lote (ex.: Temporários = temp user + temp system) num resultado único
    // no formato de uma rotina: outcome do lote (done | partial | error | cancelled | uac-cancel...) e
    // MB medidos pelo espaço livre somados.
    function batchToSingleResult(routineKey, batchRes) {
        const results = batchRes && Array.isArray(batchRes.results) ? batchRes.results : [];
        let measured = 0;
        let counted = 0;
        let items = 0;
        results.forEach((r) => {
            if (!isOkOutcome(r.outcome) || !r.status) return;
            const m = Number(r.status.measuredFreedMB);
            if (Number.isFinite(m) && m > 0) measured += m;
            const c = Number(r.status.metricDeltaMB);
            if (Number.isFinite(c) && c > 0) counted += c;
            const n = Number(r.status.itemsAffected);
            if (Number.isFinite(n) && n > 0) items += n;
        });
        const outcome = batchRes ? batchRes.outcome : 'launch-fail';
        const round = (n) => Math.round(n * 100) / 100;
        return {
            outcome,
            exitCode: outcome === 'done' ? 0 : null,
            status: {
                rotina: routineKey,
                status: outcome,
                msg: describeBatchResults(results),
                percent: 100,
                measuredFreedMB: round(measured),
                metricDeltaMB: round(counted),
                itemsAffected: items,
                phases: results.map((r) => ({ modo: r.modo, outcome: r.outcome }))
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
     * acrescido de `outcome` (done|warning|partial|error|cancelled|admin|no-admin|uac-cancel|stalled|launch-fail|busy).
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
            // Fica clicável durante a execução: o clique oferece cancelar
            btnEl.disabled = false;
            btnEl.innerHTML = '<span class="material-symbols-outlined" style="font-size: 15px;">progress_activity</span> Executando... (cancelar)';
        }

        if (!options.silent) showToast('info', routineName, 'Iniciando rotina do Windows em segundo plano...');
        setStatus('action', `Executando: ${routineName}`, 'Aguarde a finalização da rotina nativa...');

        const runOnce = async (modo) => {
            try {
                return await runRoutineProcess(routineKey, {
                    modo,
                    timeout: options.timeout,
                    itemsPayload: options.itemsPayload,
                    backupName: options.backupName,
                    onJobId: (jobId) => { activeRoutineJob = { jobId, button: btnEl, name: routineName }; },
                    onProgress: (st) => {
                        if (!st) return;
                        const pct = Number(st.percent);
                        const pctTxt = Number.isFinite(pct) && pct > 0 && pct < 100 ? ` (${Math.round(pct)}%)` : '';
                        if (st.msg) setStatus('action', `Rotina: ${routineName}${pctTxt}`, st.msg);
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
                return { outcome: 'launch-fail', status: null, exitCode: null, elevated: routineNeedsElevation(routineKey, modo || '') };
            }
        };

        let result;
        if (routineKey === 'temp' && !options.modo) {
            // Um lote só: %TEMP% do perfil sem elevação e %SystemRoot%\Temp no trecho elevado (um UAC).
            // App elevado: o main pula a fase do perfil (o core recusaria com exit 6).
            const batchRes = await runRoutineBatch([{ routineKey: 'temp', modo: 'user' }, { routineKey: 'temp', modo: 'system' }], {
                onJobId: (jobId) => { activeRoutineJob = { jobId, button: btnEl, name: routineName }; },
                onProgress: (p) => { if (p && p.msg) setStatus('action', `Rotina: ${routineName} (${Math.max(0, Math.min(100, Number(p.percent) || 0))}%)`, p.msg); }
            });
            result = batchToSingleResult('temp', batchRes);
        } else if (isProfileRoutine(routineKey, options.modo) && await isAppElevated()) {
            // Nem chega a iniciar: elevado, o core recusaria com exit 6
            result = { outcome: 'no-admin', status: { rotina: routineKey, status: 'error', requiresNoAdmin: true, msg: 'O CheckUP está rodando como Administrador.' }, exitCode: 6 };
        } else {
            // A elevação é decidida pelo main (mapa do memory.md seção 7): sem "tentar de novo com UAC"
            result = await runOnce(options.modo);
        }

        isIndividualRoutineRunning = false;
        activeRoutineJob = null;

        const outcome = result.outcome;
        const finalStatus = result.status && typeof result.status === 'object'
            ? { ...result.status, outcome }
            : { rotina: routineKey, status: 'error', msg: '', exitCode: result.exitCode, outcome };

        if (isOkOutcome(outcome)) {
            const freed = routineFreedMB(finalStatus);
            const deltaMB = freed.mb > 0 ? Math.round(freed.mb * 10) / 10 : 0;
            const freedWord = freed.measured ? 'liberados (medido)' : 'liberados';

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
                    const deltaTag = `+${deltaMB} MB ${freedWord}`;
                    btnEl.innerHTML = `<span class="material-symbols-outlined" style="font-size: 15px; color: var(--emerald-healthy);">check_circle</span> Concluído! <span class="font-mono" style="font-size: 11px; color: var(--emerald-healthy); margin-left: 4px; font-weight: 600;">(${deltaTag})</span>`;
                    const cardEl = btnEl.closest('.opt-single-card');
                    if (cardEl) {
                        let deltaBadge = cardEl.querySelector('.opt-metric-delta');
                        if (!deltaBadge) {
                            deltaBadge = document.createElement('span');
                            deltaBadge.className = 'opt-metric-delta font-mono';
                            deltaBadge.style.cssText = 'font-size: 11px; color: var(--emerald-healthy); background: var(--emerald-10); border: 1px solid var(--emerald-30); border-radius: 4px; padding: 2px 6px;';
                            const topEl = cardEl.querySelector('.opt-single-top-meta') || cardEl.querySelector('.opt-single-top');
                            if (topEl) topEl.appendChild(deltaBadge);
                        }
                        deltaBadge.innerText = `+${deltaMB} MB`;
                    }
                } else {
                    btnEl.innerHTML = '<span class="material-symbols-outlined" style="font-size: 15px; color: var(--emerald-healthy);">check_circle</span> Concluído!';
                }
            }
            if (deltaMB > 0) successMsg = `${successMsg} (+${deltaMB} MB ${freedWord})`;

            if (outcome === 'warning' || outcome === 'partial') {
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

        if (outcome === 'cancelled') {
            const msg = finalStatus.msg || 'Cancelada pelo usuário.';
            showToast('warning', routineName, msg);
            setStatus('warning', 'Rotina Cancelada', `${routineName}: ${msg}`);
        } else if (outcome === 'no-admin') {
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

    function isRoutineBusy() {
        if (isIndividualRoutineRunning || isAppPaused) {
            showToast('warning', 'Operação em Andamento', 'Aguarde a conclusão da tarefa atual antes de iniciar outra.');
            return true;
        }
        return false;
    }

    // Resolve true quando a rotina pode seguir (segura ou confirmada pelo usuário)
    async function confirmRoutineRisk(routineKey, originBtn) {
        // routineKey aqui é a chave de ROUTINE_RISK (ex.: restoreregUser para o lado HKCU)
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

    function isHkcuRegKey(key) {
        return /^(HKEY_CURRENT_USER|HKCU)(\\|:|$)/i.test(String(key || '').trim());
    }

    function isHklmRegKey(key) {
        return /^(HKEY_LOCAL_MACHINE|HKLM)(\\|:|$)/i.test(String(key || '').trim());
    }

    // Monta o corpo da prévia. Devolve { root, getSelection() } com a escolha de cada lado.
    function buildRegistryPreviewBody(items, total, truncated, { hklmCount, hkcuCount, hkcuAllowed, onChange }) {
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
        summary.textContent = `${total} entrada(s) órfã(s) em ${groups.size} categoria(s): ${hklmCount} do sistema (HKLM) e ${hkcuCount} do seu perfil (HKCU).`
            + (hkcuCount > 0 && !hkcuAllowed ? ` As do HKCU aparecem marcadas: o perfil ${REG_HKCU_ELEVATED_TEXT}.` : '');
        root.appendChild(summary);

        // Escolha por lado (sistema com UAC; perfil sem UAC)
        const sides = document.createElement('div');
        sides.className = 'reg-preview-sides';
        const makeSide = (id, labelText, count, allowed, hint) => {
            const wrap = document.createElement('label');
            wrap.className = 'reg-preview-side';
            wrap.htmlFor = id;
            wrap.style.cssText = 'display:flex;align-items:flex-start;gap:8px;margin:6px 0;font-size:12px;cursor:pointer;';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.id = id;
            cb.checked = allowed && count > 0;
            cb.disabled = !allowed || count === 0;
            const txt = document.createElement('span');
            txt.textContent = `${labelText} (${count})`;
            if (hint) {
                const small = document.createElement('small');
                small.style.cssText = 'display:block;opacity:0.75;';
                small.textContent = hint;
                txt.appendChild(small);
            }
            wrap.append(cb, txt);
            cb.addEventListener('change', () => { if (typeof onChange === 'function') onChange(); });
            sides.appendChild(wrap);
            return cb;
        };
        const cbHklm = makeSide('regPreviewSideHklm', 'Remover itens do sistema (HKLM)', hklmCount, true, 'O Windows pede permissão de Administrador (UAC).');
        const cbHkcu = makeSide('regPreviewSideHkcu', 'Remover itens do seu perfil (HKCU)', hkcuCount, hkcuAllowed,
            hkcuAllowed ? 'Roda sem Administrador.' : `Desativado: o CheckUP está rodando como Administrador. ${ELEVATED_APP_PROFILE_HINT}`);
        root.appendChild(sides);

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
                if (isHkcuRegKey(it.key) && !hkcuAllowed) {
                    row.classList.add('reg-preview-row-skipped');
                    const skipEl = document.createElement('span');
                    skipEl.className = 'reg-preview-skip';
                    skipEl.textContent = `HKCU: ${REG_HKCU_ELEVATED_TEXT}`;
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
                : `Mostrando ${shown} de ${total}. Todas as entradas desta prévia dos lados marcados serão removidas.`;
            root.appendChild(warn);
        }

        const note = document.createElement('p');
        note.className = 'reg-preview-note';
        note.textContent = 'Antes de remover, o CheckUP cria um backup de cada chave (sistema em ProgramData\\CheckUP\\Backups\\Registry; perfil em AppData\\Local\\CheckUP\\Backups\\RegistryUser). Para desfazer, use os botões de restauração HKLM e HKCU ao lado de "Limpar Registro".';
        root.appendChild(note);

        return {
            root,
            getSelection: () => ({ hklm: !!(cbHklm && cbHklm.checked && !cbHklm.disabled), hkcu: !!(cbHkcu && cbHkcu.checked && !cbHkcu.disabled) })
        };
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
        const valid = items
            .filter(it => it && typeof it.category === 'string' && typeof it.key === 'string' && typeof it.name === 'string')
            .map(it => ({ category: it.category, key: it.key, name: it.name }));
        const approvedHklm = valid.filter(it => isHklmRegKey(it.key));
        const approvedHkcu = valid.filter(it => isHkcuRegKey(it.key));
        const hkcuAllowed = !(await isAppElevated());
        if (approvedHklm.length === 0 && (approvedHkcu.length === 0 || !hkcuAllowed)) {
            showToast('warning', routineName, approvedHkcu.length > 0
                ? `A prévia só encontrou itens do HKCU (seu perfil), que ${REG_HKCU_ELEVATED_TEXT}. ${ELEVATED_APP_PROFILE_HINT}`
                : 'A prévia não trouxe itens válidos; nada foi alterado.');
            return;
        }

        const confirmLabel = (sel) => {
            const n = (sel.hklm ? approvedHklm.length : 0) + (sel.hkcu ? approvedHkcu.length : 0);
            return n > 0 ? `Remover ${n} ${n === 1 ? 'item' : 'itens'}` : 'Nada selecionado';
        };
        let preview = null;
        const onChange = () => {
            const btnConfirm = document.getElementById('btnDialogConfirm');
            if (!btnConfirm || !preview) return;
            const sel = preview.getSelection();
            btnConfirm.innerText = confirmLabel(sel);
            btnConfirm.disabled = !sel.hklm && !sel.hkcu;
        };
        preview = buildRegistryPreviewBody(items, total, scan.truncated === true, {
            hklmCount: approvedHklm.length,
            hkcuCount: approvedHkcu.length,
            hkcuAllowed,
            onChange
        });

        const confirmed = await showDialog({
            title: 'Prévia da Limpeza de Registro',
            message: 'Estas referências apontam para programas ou arquivos que não existem mais no disco. Só os itens desta prévia que ainda existirem serão removidos.',
            icon: RISK_ICONS.caution,
            confirmText: confirmLabel(preview.getSelection()),
            cancelText: 'Cancelar',
            initialFocus: 'cancel',
            body: preview.root,
            wide: true,
            returnFocus: btn
        });
        const dlgConfirm = document.getElementById('btnDialogConfirm');
        if (dlgConfirm) dlgConfirm.disabled = false;
        const sel = preview.getSelection();
        if (!confirmed || (!sel.hklm && !sel.hkcu)) {
            setStatus('info', 'Limpeza de Registro Cancelada', 'Nada foi alterado no Registro.');
            return;
        }

        // Sistema primeiro (UAC), depois o perfil (sem elevação); cada lado com o seu backup
        if (sel.hklm && approvedHklm.length > 0) {
            await executeIndividualRoutine('regclean', {
                name: `${routineName} (sistema)`,
                button: btn,
                modo: 'apply',
                itemsPayload: { format: 'checkup-regclean-approved', version: 1, items: approvedHklm }
            });
        }
        if (sel.hkcu && approvedHkcu.length > 0) {
            await executeIndividualRoutine('regclean', {
                name: `${routineName} (perfil)`,
                button: btn,
                modo: 'applyuser',
                itemsPayload: { format: 'checkup-regclean-approved', version: 1, items: approvedHkcu }
            });
        }
    }

    // --- Duplicados: varredura (só leitura) -> lista por grupo -> confirmação -> envio à Lixeira ---
    // O core devolve os grupos (mesmo SHA-256). O usuário escolhe, por grupo, a cópia que fica; as
    // demais do grupo marcado vão para a Lixeira (recuperáveis). O main valida tudo e passa os itens por
    // -ItemsFile + -ItemsSha256; o core confere de novo tamanho e hash antes de mover cada arquivo.
    function buildDuplicatesPreviewBody(items, scan) {
        const root = document.createElement('div');
        root.className = 'reg-preview';
        const groups = new Map();
        items.forEach((it) => {
            const g = Number(it.group);
            if (!groups.has(g)) groups.set(g, []);
            groups.get(g).push(it);
        });
        const shownGroups = [...groups.entries()].filter(([, list]) => list.length >= 2).slice(0, DUP_PREVIEW_MAX_GROUPS);
        const fmt = (bytes) => {
            const mb = bytes / (1024 * 1024);
            return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
        };

        const summary = document.createElement('p');
        summary.className = 'reg-preview-summary';
        summary.textContent = `${groups.size} grupo(s) de arquivos idênticos em ${scan.root || 'Downloads'} (~${Number(scan.redundantMB) || 0} MB em cópias redundantes). Marque os grupos a limpar e escolha a cópia que fica em cada um.`;
        root.appendChild(summary);

        const listEl = document.createElement('div');
        listEl.className = 'reg-preview-list';
        listEl.tabIndex = 0;
        listEl.setAttribute('role', 'region');
        listEl.setAttribute('aria-label', 'Grupos de duplicados');

        const state = [];
        shownGroups.forEach(([gid, list], gi) => {
            // Mantém por padrão a cópia mais antiga (provável original)
            const sorted = [...list].sort((a, b) => String(a.mtime).localeCompare(String(b.mtime)));
            const head = document.createElement('label');
            head.className = 'reg-preview-group';
            head.style.cssText = 'display:flex;align-items:center;gap:8px;cursor:pointer;';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = true;
            const headTxt = document.createElement('span');
            headTxt.textContent = `Grupo ${gi + 1}: ${list.length} cópias de ${fmt(Number(list[0].size) || 0)}`;
            head.append(cb, headTxt);
            listEl.appendChild(head);
            const entry = { cb, keep: sorted[0].path, files: sorted };
            sorted.forEach((it, idx) => {
                const row = document.createElement('label');
                row.className = 'reg-preview-row';
                row.style.cursor = 'pointer';
                const radio = document.createElement('input');
                radio.type = 'radio';
                radio.name = `dupKeep${gid}`;
                radio.checked = idx === 0;
                radio.title = 'Manter esta cópia';
                radio.addEventListener('change', () => { if (radio.checked) entry.keep = it.path; });
                const pathEl = document.createElement('span');
                pathEl.className = 'reg-preview-key font-mono';
                pathEl.textContent = String(it.path || '');
                pathEl.title = String(it.path || '');
                const dateEl = document.createElement('span');
                dateEl.className = 'reg-preview-name';
                const d = new Date(it.mtime);
                dateEl.textContent = Number.isNaN(d.getTime()) ? '' : d.toLocaleString('pt-BR');
                row.append(radio, pathEl, dateEl);
                listEl.appendChild(row);
            });
            state.push(entry);
        });
        root.appendChild(listEl);

        if (scan.truncated === true || shownGroups.length < groups.size) {
            const warn = document.createElement('p');
            warn.className = 'reg-preview-warn';
            warn.textContent = `Mostrando ${shownGroups.length} de ${groups.size} grupo(s). Só os grupos mostrados e marcados serão limpos; rode de novo para o restante.`;
            root.appendChild(warn);
        }
        const note = document.createElement('p');
        note.className = 'reg-preview-note';
        note.textContent = 'As cópias removidas vão para a Lixeira (dá para restaurar). O espaço só é liberado de fato quando a Lixeira for esvaziada. Antes de mover, o CheckUP confere de novo o tamanho e o SHA-256 de cada arquivo e da cópia mantida.';
        root.appendChild(note);

        return {
            root,
            getApproved: () => {
                const out = [];
                state.forEach((g) => {
                    if (!g.cb.checked) return;
                    g.files.forEach((f) => {
                        if (f.path === g.keep) return;
                        out.push({ path: String(f.path), sha256: String(f.sha256 || '').toLowerCase(), size: Number(f.size), keepPath: String(g.keep) });
                    });
                });
                return out;
            }
        };
    }

    async function runDuplicatesWithPreview(btn, routineName) {
        if (isRoutineBusy()) return;
        const originalHtml = btn ? btn.innerHTML : '';
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<span class="material-symbols-outlined" style="font-size: 15px;">progress_activity</span> Analisando...';
        }
        let scan;
        try {
            scan = await executeIndividualRoutine('duplicates', { name: `${routineName} (varredura)`, silent: true });
        } finally {
            restoreRoutineButton(btn, originalHtml);
        }
        if (!scan || !isOkOutcome(scan.outcome)) return; // erro já sinalizado
        const items = (Array.isArray(scan.items) ? scan.items : [])
            .filter((it) => it && typeof it.path === 'string' && typeof it.sha256 === 'string' && Number.isFinite(Number(it.size)));
        if (items.length === 0) {
            showToast('info', routineName, 'Nenhum arquivo duplicado encontrado em Downloads.');
            return;
        }
        const preview = buildDuplicatesPreviewBody(items, scan);
        const confirmed = await showDialog({
            title: 'Duplicados em Downloads',
            message: 'Escolha o que manter. As outras cópias dos grupos marcados vão para a Lixeira.',
            icon: RISK_ICONS.caution,
            confirmText: 'Enviar cópias para a Lixeira',
            cancelText: 'Cancelar',
            initialFocus: 'cancel',
            body: preview.root,
            wide: true,
            returnFocus: btn
        });
        const approved = confirmed ? preview.getApproved() : [];
        if (!confirmed || approved.length === 0) {
            setStatus('info', 'Duplicados', 'Nada foi alterado.');
            return;
        }
        await executeIndividualRoutine('duplicates', {
            name: `${routineName} (remoção)`,
            button: btn,
            modo: 'apply',
            itemsPayload: { items: approved }
        });
    }

    // --- Execução em lote das rotinas selecionadas (um processo por trecho de elevação, um UAC) ---
    // Rotinas que precisam de prévia/itens (registro, duplicados, restauração) não entram no lote.
    function expandBatchPick(key) {
        // Temporários = %TEMP% do perfil (sem elevação) + C:\Windows\Temp (elevado)
        if (key === 'temp') return [{ routineKey: 'temp', modo: 'user' }, { routineKey: 'temp', modo: 'system' }];
        return [{ routineKey: key, modo: '' }];
    }

    function setBatchProgress(ui, percent, text) {
        if (!ui) return;
        const pct = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
        ui.bar.style.width = `${pct}%`;
        ui.percent.textContent = `${pct}%`;
        if (text !== undefined) ui.label.textContent = text;
    }

    async function runSelectedRoutines(ui) {
        if (isRoutineBusy()) return;
        const picked = [...document.querySelectorAll('.opt-batch-pick')].filter((cb) => cb.checked && !cb.disabled);
        if (picked.length === 0) {
            showToast('info', 'Execução em Lote', 'Marque ao menos uma rotina.');
            return;
        }
        const keys = picked.map((cb) => cb.dataset.routine);
        const names = picked.map((cb) => cb.dataset.name || cb.dataset.routine);
        const risky = keys.map((k, i) => ({ k, risk: ROUTINE_RISK[k], name: names[i] })).filter((x) => x.risk && x.risk.confirm);
        const needsUac = keys.some((k) => expandBatchPick(k).some((r) => routineNeedsElevation(r.routineKey, r.modo)));
        const lines = names.map((n) => `• ${n}`).join('\n');
        const riskTxt = risky.length ? `\n\nAtenção:\n${risky.map((x) => `• ${x.name}: ${x.risk.hint || ''}`).join('\n')}` : '';
        const uacTxt = needsUac ? '\n\nAs rotinas de sistema rodam juntas num único processo de Administrador (um só UAC).' : '';
        const ok = await showDialog({
            title: 'Executar Rotinas Selecionadas',
            message: `Serão executadas, nesta ordem:\n${lines}${riskTxt}${uacTxt}`,
            icon: risky.some((x) => x.risk.level === 'irreversible') ? RISK_ICONS.irreversible : RISK_ICONS.caution,
            confirmText: `Executar ${keys.length}`,
            cancelText: 'Cancelar',
            initialFocus: 'cancel',
            returnFocus: ui ? ui.run : null
        });
        if (!ok) return;

        const list = keys.flatMap(expandBatchPick);
        isIndividualRoutineRunning = true;
        if (ui) {
            ui.wrap.style.display = '';
            ui.run.disabled = true;
            ui.cancel.style.display = '';
            ui.cancel.disabled = false;
            setBatchProgress(ui, 0, `Iniciando ${list.length} etapa(s)...`);
        }
        setStatus('action', 'Execução em Lote', `Executando ${keys.length} rotina(s)...`);
        let res;
        try {
            res = await runRoutineBatch(list, {
                onJobId: (jobId) => { activeRoutineJob = { jobId, button: ui ? ui.run : null, name: 'Execução em lote' }; },
                onProgress: (p) => {
                    if (!p) return;
                    const step = Number.isInteger(p.index) ? `${Math.min(p.index + 1, p.total)} de ${p.total}` : '';
                    const label = p.cancelPending ? 'Cancelando: aguardando a etapa atual terminar com segurança...' : `${step ? `Etapa ${step}: ` : ''}${p.msg || p.current || ''}`;
                    setBatchProgress(ui, p.percent, label);
                    setStatus('action', `Execução em Lote (${Math.round(Number(p.percent) || 0)}%)`, label);
                }
            });
        } finally {
            isIndividualRoutineRunning = false;
            activeRoutineJob = null;
            if (ui) {
                ui.run.disabled = false;
                ui.cancel.style.display = 'none';
            }
        }
        const summary = describeBatchResults(res.results);
        setBatchProgress(ui, res.outcome === 'done' ? 100 : (ui ? parseInt(ui.percent.textContent, 10) : 0), summary);
        if (res.outcome === 'done') { setStatus('success', 'Lote Concluído', summary); showToast('success', 'Execução em Lote', 'Todas as rotinas concluídas.'); }
        else if (res.outcome === 'partial') { setStatus('warning', 'Lote Concluído com Avisos', summary); showToast('warning', 'Execução em Lote', 'Algumas rotinas não terminaram como esperado.'); }
        else if (res.outcome === 'cancelled') { setStatus('warning', 'Lote Cancelado', summary); }
        else if (res.outcome === 'uac-cancel') { setStatus('warning', 'Lote Cancelado', 'Permissão de Administrador recusada no prompt UAC do Windows.'); }
        else { setStatus('error', 'Lote Interrompido', summary); }
        // Selo de MB por card (quando a rotina liberou espaço)
        res.results.forEach((r) => {
            const freed = routineFreedMB(r.status);
            if (!isOkOutcome(r.outcome) || freed.mb <= 0) return;
            const cb = picked.find((c) => c.dataset.routine === r.routineKey);
            const card = cb ? cb.closest('.opt-single-card') : null;
            const meta = card ? (card.querySelector('.opt-single-top-meta') || card.querySelector('.opt-single-top')) : null;
            if (!meta) return;
            let badge = card.querySelector('.opt-metric-delta');
            if (!badge) {
                badge = document.createElement('span');
                badge.className = 'opt-metric-delta font-mono';
                badge.style.cssText = 'font-size: 11px; color: var(--emerald-healthy); background: var(--emerald-10); border: 1px solid var(--emerald-30); border-radius: 4px; padding: 2px 6px;';
                meta.appendChild(badge);
            }
            badge.dataset.mb = String((Number(badge.dataset.mb) || 0) + freed.mb);
            badge.innerText = `+${(Number(badge.dataset.mb)).toFixed(1)} MB`;
        });
        if (typeof calculateWastedSpace === 'function') calculateWastedSpace(true);
    }

    // Pede o cancelamento da rotina/lote em andamento (só o jobId vai ao main)
    async function requestActiveCancel() {
        const job = activeRoutineJob;
        if (!job) return;
        let res = null;
        try { res = await checkupAPI.cancelRoutine(job.jobId); } catch (_) { res = null; }
        if (res && res.ok) {
            const msg = res.cancellable === false
                ? 'Esta etapa não pode ser interrompida com segurança; o CheckUP para assim que ela terminar.'
                : 'Cancelando: etapas de reparo do Windows em andamento (SFC, DISM, Winget...) terminam antes de parar.';
            showToast('info', `${job.name}: cancelamento pedido`, msg, 6000);
            setStatus('action', 'Cancelamento Solicitado', msg);
        } else {
            showToast('warning', 'Cancelamento', 'Não há rotina em andamento para cancelar.');
        }
    }

    // Monta a seleção múltipla: uma caixa por card elegível + barra com Executar/Cancelar e progresso
    function setupBatchSelection() {
        const panel = document.querySelector('.opt-individual-panel');
        const header = panel ? panel.querySelector('.opt-section-header') : null;
        if (!panel || !header || document.getElementById('optBatchBar')) return null;
        singleRoutineButtons.forEach((item) => {
            if (!BATCHABLE_ROUTINES.has(item.key) || item.modo) return;
            const btn = document.getElementById(item.id);
            const card = btn ? btn.closest('.opt-single-card') : null;
            const top = card ? card.querySelector('.opt-single-top') : null;
            if (!top) return;
            const meta = top.querySelector('.opt-single-top-meta') || top;
            const label = document.createElement('label');
            label.className = 'opt-badge-time font-mono';
            label.style.cssText = 'display:inline-flex;align-items:center;gap:4px;cursor:pointer;';
            label.title = 'Incluir na execução em lote';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.className = 'opt-batch-pick';
            cb.dataset.routine = item.key;
            cb.dataset.name = item.name;
            cb.setAttribute('aria-label', `Selecionar ${item.name} para o lote`);
            const txt = document.createElement('span');
            txt.textContent = 'Lote';
            label.append(cb, txt);
            meta.appendChild(label);
        });

        const bar = document.createElement('div');
        bar.id = 'optBatchBar';
        bar.style.cssText = 'display:flex;flex-direction:column;gap:8px;margin-top:10px;';
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;';
        const run = document.createElement('button');
        run.type = 'button';
        run.id = 'btnRunSelectedRoutines';
        run.className = 'btn-copper';
        run.textContent = 'Executar selecionadas';
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.id = 'btnCancelSelectedRoutines';
        cancel.className = 'btn-copper';
        cancel.textContent = 'Cancelar';
        cancel.style.display = 'none';
        row.append(run, cancel);
        const wrap = document.createElement('div');
        wrap.className = 'maint-progress-wrap';
        wrap.style.display = 'none';
        const labels = document.createElement('div');
        labels.className = 'maint-progress-labels';
        const lbl = document.createElement('span');
        lbl.className = 'maint-step-count';
        const pct = document.createElement('span');
        pct.className = 'maint-percent';
        pct.textContent = '0%';
        labels.append(lbl, pct);
        const bg = document.createElement('div');
        bg.className = 'maint-progress-bar-bg';
        const fill = document.createElement('div');
        fill.className = 'maint-progress-bar-fill';
        fill.style.width = '0%';
        bg.appendChild(fill);
        wrap.append(labels, bg);
        bar.append(row, wrap);
        header.insertAdjacentElement('afterend', bar);

        const ui = { run, cancel, wrap, bar: fill, percent: pct, label: lbl };
        const refreshCount = () => {
            const n = document.querySelectorAll('.opt-batch-pick:checked').length;
            run.textContent = n > 0 ? `Executar selecionadas (${n})` : 'Executar selecionadas';
        };
        document.querySelectorAll('.opt-batch-pick').forEach((cb) => cb.addEventListener('change', refreshCount));
        run.addEventListener('click', () => runSelectedRoutines(ui));
        cancel.addEventListener('click', () => { cancel.disabled = true; requestActiveCancel(); });
        return ui;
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

CK_BOOT.push(function rotinasBoot() {
    // =========================================================
    // === ROTINAS INDIVIDUAIS DE MELHORIA & MASTER TRIGGER ===
    // =========================================================
    btnTriggerFullMaint = document.getElementById('btnTriggerFullMaint');
    if (btnTriggerFullMaint && btnFullMaintenance) {
        btnTriggerFullMaint.addEventListener('click', () => {
            btnFullMaintenance.click();
        });
    }

    isIndividualRoutineRunning = false;

    // Exposto para a futura tela de prévia/confirmação (ex.: regclean com -Modo apply)
    window.executeIndividualRoutine = executeIndividualRoutine;

    // Vinculação dos Botões Individuais da Aba Otimização
    singleRoutineButtons = [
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
        { id: 'btnSingleRegRestore', key: 'restorereg', name: 'Restauração do Registro do Sistema (HKLM)' },
        { id: 'btnSingleRegRestoreUser', key: 'restorereg', modo: 'user', riskKey: 'restoreregUser', name: 'Restauração do Registro do Perfil (HKCU)' },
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
    RISK_LABELS = { safe: 'Seguro', caution: 'Atenção', irreversible: 'Irreversível' };
    RISK_ICONS = { safe: '🛡️', caution: '⚠️', irreversible: '⛔' };

    ROUTINE_RISK = {
        sfc: { level: 'safe', hint: 'Só repara arquivos do Windows a partir das cópias oficiais.' },
        dism: { level: 'safe', hint: 'Repara a imagem do Windows (/RestoreHealth); não remove nada seu.' },
        trim: { level: 'safe', hint: 'ReTrim (SSD) ou desfragmentação (HDD) nativa do volume do sistema.' },
        winget: { level: 'safe', hint: 'Atualiza os programas instalados pelo Winget.' },
        wupdate: { level: 'safe', hint: 'O cache de download do Windows Update é baixado de novo quando preciso.' },
        driveraudit: { level: 'safe', hint: 'Somente leitura: lista falhas de drivers.' },
        battery: { level: 'safe', hint: 'Somente leitura: relatório de bateria.' },
        duplicates: { level: 'caution', hint: 'Varre Downloads, mostra os grupos e só envia à Lixeira as cópias que você confirmar.' },
        // Painéis fora da grade de cards: o selo entra no slot [data-risk-slot] do cabeçalho
        restore: { level: 'safe', hint: 'Criar Ponto só adiciona um ponto de restauração; Restaurar abre a ferramenta do Windows, que pede confirmação própria.' },
        shield: { level: 'safe', hint: 'Reativa a proteção em tempo real e a proteção de nuvem do Microsoft Defender (padrão do Windows).' },
        avFull: {
            level: 'safe',
            hint: 'O Defender lê todos os arquivos do PC.',
            confirm: {
                title: 'Verificação completa',
                message: 'O Microsoft Defender vai ler todos os arquivos do PC. Isso pode levar horas e deixar o computador mais lento.\n\nVocê pode continuar usando o PC, mas o CheckUP não inicia outras rotinas até terminar. Dá para cancelar a qualquer momento.',
                confirmText: 'Iniciar verificação'
            }
        },
        clamInstall: {
            level: 'safe',
            hint: 'Baixa e instala o ClamAV, da Cisco.',
            confirm: {
                title: 'Instalar o ClamAV',
                message: 'O CheckUP vai baixar o ClamAV, um antivírus gratuito da Cisco, pelo Winget (o instalador de programas da Microsoft), e depois a lista de vírus. O Windows vai pedir permissão de Administrador.\n\nO Microsoft Defender continua ligado. Para tirar o ClamAV depois, use a lista de programas do CheckUP ou do Windows.',
                confirmText: 'Baixar e instalar'
            }
        },
        clamFull: {
            level: 'safe',
            hint: 'O ClamAV lê os discos internos do PC.',
            confirm: {
                title: 'Verificação completa do ClamAV',
                message: 'O ClamAV vai ler os discos internos do PC. Isso pode levar várias horas e deixar o computador mais lento.\n\nO OneDrive fica de fora, para não baixar seus arquivos da nuvem. Você pode continuar usando o PC, mas o CheckUP não inicia outras rotinas até terminar. Dá para cancelar a qualquer momento.',
                confirmText: 'Iniciar verificação'
            }
        },
        avOffline: {
            level: 'caution',
            hint: 'Reinicia o PC e verifica antes de o Windows carregar.',
            confirm: {
                title: 'Verificação offline',
                message: 'O PC vai reiniciar assim que você aceitar o pedido de Administrador. Salve seus arquivos e feche os programas antes: o que não estiver salvo se perde.\n\nA verificação roda fora do Windows, leva cerca de 15 minutos e o PC volta sozinho. Antes de reiniciar, o CheckUP confere se o BitLocker ou outra configuração pode atrapalhar.',
                confirmText: 'Já salvei, reiniciar'
            }
        },
        avRemove: {
            level: 'irreversible',
            hint: 'O Defender trata todas as ameaças ativas.',
            confirm: {
                title: 'Remover ameaças ativas',
                message: 'O Microsoft Defender vai tratar todas as ameaças que ainda estão ativas. Os arquivos infectados podem ser apagados ou postos em quarentena.\n\nO que for apagado não pode ser recuperado pelo CheckUP. Confira a lista antes de continuar.',
                confirmText: 'Remover ameaças'
            }
        },
        // A confirmação do profile é montada no clique (texto depende do perfil escolhido)
        profile: { level: 'caution', hint: 'Altera serviços do Windows e o plano de energia. O perfil Equilibrado desfaz.' },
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
            hint: 'Reimporta o backup mais recente do limpador de registro (sistema, HKLM).',
            confirm: {
                title: 'Restaurar Backup do Registro do Sistema',
                message: 'Reimporta o backup mais recente das chaves do sistema (HKLM) removidas pelo limpador de registro do CheckUP, recriando as chaves e valores que foram removidos.\n\nRequer Administrador. Só chaves das categorias auditadas pelo CheckUP são restauradas.',
                confirmText: 'Restaurar backup'
            }
        },
        restoreregUser: {
            level: 'caution',
            hint: 'Reimporta o backup mais recente das chaves do seu perfil (HKCU), sem Administrador.',
            confirm: {
                title: 'Restaurar Backup do Registro do Perfil',
                message: 'Reimporta o backup mais recente das chaves do seu perfil (HKCU) removidas pelo limpador de registro do CheckUP (pasta AppData\\Local\\CheckUP\\Backups\\RegistryUser).\n\nRoda sem Administrador. Só chaves das categorias auditadas pelo CheckUP são restauradas.',
                confirmText: 'Restaurar backup do perfil'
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

    // --- Prévia do limpador de registro (scan -> modal -> apply) ---
    // HKLM: apply elevado (-Modo apply). HKCU: apply SEM elevação (-Modo applyuser), porque processo
    // elevado não toca o perfil; com o CheckUP rodando como Administrador o lado HKCU fica desativado.
    REG_PREVIEW_VISIBLE_ROWS = 100;
    REG_HKCU_ELEVATED_TEXT = 'não é removido com o CheckUP aberto como Administrador';
    DUP_PREVIEW_MAX_GROUPS = 300;
    // Rotinas que entram na execução em lote (sem prévia nem itens aprovados)
    BATCHABLE_ROUTINES = new Set(['dns', 'temp', 'trim', 'sfc', 'dism', 'winget', 'wupdate', 'winsxs', 'battery', 'browserclean', 'explorerclean', 'thumbclean', 'cloudclean', 'driveraudit', 'processfreeze']);

    // Selo de risco nos painéis com slot próprio (perfis de serviços, restauração, escudo)
    document.querySelectorAll('[data-risk-slot]').forEach((slot) => {
        const risk = ROUTINE_RISK[slot.dataset.riskSlot];
        if (!risk || slot.querySelector('.opt-risk-badge')) return;
        const badge = document.createElement('span');
        badge.className = `opt-risk-badge risk-${risk.level} font-mono`;
        badge.textContent = RISK_LABELS[risk.level] || '';
        badge.title = risk.hint || '';
        slot.insertBefore(badge, slot.firstChild);
    });

    // Restauração do Registro: um botão por lado (HKLM elevado; HKCU sem elevação)
    (function setupRegRestoreButtons() {
        const hklmBtn = document.getElementById('btnSingleRegRestore');
        if (!hklmBtn || document.getElementById('btnSingleRegRestoreUser')) return;
        const addSideTag = (b, text) => {
            const tag = document.createElement('span');
            tag.className = 'font-mono';
            tag.style.cssText = 'font-size: 11px; margin-left: 2px; opacity: 0.85;';
            tag.textContent = text;
            b.appendChild(tag);
        };
        const userBtn = hklmBtn.cloneNode(true);
        userBtn.id = 'btnSingleRegRestoreUser';
        hklmBtn.title = 'Restaurar último backup do Registro do sistema (HKLM, pede Administrador)';
        hklmBtn.setAttribute('aria-label', hklmBtn.title);
        userBtn.title = 'Restaurar último backup do Registro do seu perfil (HKCU, sem Administrador)';
        userBtn.setAttribute('aria-label', userBtn.title);
        addSideTag(hklmBtn, 'HKLM');
        addSideTag(userBtn, 'HKCU');
        hklmBtn.insertAdjacentElement('afterend', userBtn);
    })();

    singleRoutineButtons.forEach(item => {
        const btn = document.getElementById(item.id);
        if (!btn) return;
        // O botão de restauração divide o card com o limpador de registro: o selo é do limpador
        if (item.key !== 'restorereg') attachRiskBadge(btn, item.key);

        btn.addEventListener('click', async () => {
            // Clique no botão da rotina em andamento: oferece cancelar (só o jobId vai ao main)
            if (activeRoutineJob && activeRoutineJob.button === btn) {
                const stop = await showDialog({ title: 'Cancelar rotina', icon: '⏹️', message: `Cancelar "${item.name}"? Limpezas param no próximo ponto seguro; reparos do Windows (SFC, DISM, Winget, Windows Update) terminam antes de parar.`, confirmText: 'Cancelar rotina', cancelText: 'Continuar', initialFocus: 'cancel', returnFocus: btn });
                if (stop) requestActiveCancel();
                return;
            }
            if (item.key === 'regclean') {
                runRegistryCleanWithPreview(btn, item.name);
                return;
            }
            if (item.key === 'duplicates') {
                runDuplicatesWithPreview(btn, item.name);
                return;
            }
            if (isRoutineBusy()) return;
            const ok = await confirmRoutineRisk(item.riskKey || item.key, btn);
            if (!ok) return;
            executeIndividualRoutine(item.key, item.name, btn, item.modo ? { modo: item.modo } : undefined);
        });
    });

    setupBatchSelection();

    // App elevado: desabilita as rotinas de perfil (sem tentar de-elevar o token)
    isAppElevated().then((elevated) => {
        if (!elevated) return;
        singleRoutineButtons.filter((item) => isProfileRoutine(item.key, item.modo)).forEach((item) => {
            const cb = document.querySelector(`.opt-batch-pick[data-routine="${item.key}"]`);
            if (cb) { cb.checked = false; cb.disabled = true; }
        });
        const profileButtons = singleRoutineButtons
            .filter(item => isProfileRoutine(item.key, item.modo))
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
        showToast('warning', 'CheckUP como Administrador', `As limpezas do seu perfil (navegadores, Explorer, miniaturas, nuvem, duplicados, bateria, %TEMP% e Registro do HKCU) ficam desativadas. ${ELEVATED_APP_PROFILE_HINT}`, 8000);
    });
});
