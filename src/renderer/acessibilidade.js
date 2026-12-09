// =====================================================================
// CheckUP Windows - Renderer: acessibilidade de tela (só DOM, sem IPC)
//  - Modais: escondido = inert + aria-hidden; aberto = fundo inert, foco preso, Esc tratado pela
//    área dona do modal, foco volta ao gatilho ao fechar. Funciona para qualquer [role="dialog"]
//    e para o overlay de carregamento, observando a classe .hidden (não depende de quem abre).
//  - Abas (role="tablist"): setas, Home/End, tabindex itinerante.
//  - Sidebar em trilho (janela estreita): botão expande/recolhe, Esc e clique fora recolhem.
// =====================================================================
const CK_FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

function ckVisibleFocusable(scope) {
    return Array.from(scope.querySelectorAll(CK_FOCUSABLE))
        .filter((el) => !el.disabled && !el.hidden && el.getClientRects().length > 0);
}

// Movimento reduzido também nos gráficos (padrão global lido pelo ApexCharts)
if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    window.Apex = Object.assign({}, window.Apex, { chart: { animations: { enabled: false } } });
}

CK_BOOT.push(function acessibilidadeBoot() {
    const appLayout = document.querySelector('.app-layout');
    const overlays = Array.from(document.querySelectorAll('[role="dialog"], #loadingOverlay'));
    const stack = []; // modais abertos, o último fica por cima
    const openers = new Map();

    const isOpen = (el) => !el.classList.contains('hidden') && el.style.display !== 'none';

    function sync() {
        for (const el of overlays) {
            const open = isOpen(el);
            const idx = stack.indexOf(el);
            if (open && idx === -1) {
                stack.push(el);
                openers.set(el, document.activeElement instanceof HTMLElement ? document.activeElement : null);
            } else if (!open && idx !== -1) {
                stack.splice(idx, 1);
            }
        }
        const top = stack[stack.length - 1] || null;
        for (const el of overlays) {
            const active = el === top;
            el.inert = !active;
            if (el.getAttribute('role') === 'dialog') el.setAttribute('aria-hidden', active ? 'false' : 'true');
        }
        if (appLayout) appLayout.inert = stack.length > 0;
        if (top && top.id === 'loadingOverlay') top.setAttribute('aria-busy', 'true');
        return top;
    }

    function focusInto(modal) {
        // O diálogo customizado foca o próprio botão (dialogos.js); os demais recebem foco aqui
        if (modal.id === 'customDialogModal' || modal.id === 'loadingOverlay') return;
        requestAnimationFrame(() => {
            if (modal.contains(document.activeElement)) return;
            const list = ckVisibleFocusable(modal);
            const target = list.find((el) => el.matches('.btn-close-modal')) || list[0];
            if (target) target.focus();
            else {
                const card = modal.firstElementChild;
                if (card) { card.setAttribute('tabindex', '-1'); card.focus(); }
            }
        });
    }

    const observer = new MutationObserver((records) => {
        const before = stack.slice();
        const top = sync();
        // Fechados: devolve o foco ao gatilho (o fundo acabou de sair de inert)
        for (const el of before) {
            if (stack.includes(el)) continue;
            const opener = openers.get(el);
            openers.delete(el);
            const lost = !document.activeElement || document.activeElement === document.body || el.contains(document.activeElement);
            if (lost && opener && document.contains(opener) && !opener.closest('[inert]')) {
                try { opener.focus(); } catch (_) {}
            }
        }
        if (top && !before.includes(top)) focusInto(top);
        void records;
    });
    for (const el of overlays) observer.observe(el, { attributes: true, attributeFilter: ['class', 'style'] });
    sync();

    // Foco preso no modal de cima (o diálogo customizado tem o próprio, em captura)
    document.addEventListener('keydown', (ev) => {
        if (ev.key !== 'Tab') return;
        const top = stack[stack.length - 1];
        if (!top || top.id === 'customDialogModal') return;
        const list = ckVisibleFocusable(top);
        if (list.length === 0) { ev.preventDefault(); return; }
        const first = list[0];
        const last = list[list.length - 1];
        const inside = top.contains(document.activeElement);
        if (ev.shiftKey && (document.activeElement === first || !inside)) { ev.preventDefault(); last.focus(); }
        else if (!ev.shiftKey && (document.activeElement === last || !inside)) { ev.preventDefault(); first.focus(); }
    });

    // === Abas: setas / Home / End, tabindex itinerante ===
    const tabs = Array.from(document.querySelectorAll('.top-nav [role="tab"]'));
    const syncTabIndex = () => tabs.forEach((t) => t.setAttribute('tabindex', t.getAttribute('aria-selected') === 'true' ? '0' : '-1'));
    tabs.forEach((tab) => {
        tab.addEventListener('click', () => requestAnimationFrame(syncTabIndex));
        tab.addEventListener('keydown', (ev) => {
            const i = tabs.indexOf(tab);
            let next = -1;
            if (ev.key === 'ArrowRight') next = (i + 1) % tabs.length;
            else if (ev.key === 'ArrowLeft') next = (i - 1 + tabs.length) % tabs.length;
            else if (ev.key === 'Home') next = 0;
            else if (ev.key === 'End') next = tabs.length - 1;
            if (next < 0) return;
            ev.preventDefault();
            tabs[next].focus();
            tabs[next].click();
        });
    });
    syncTabIndex();

    // === Sidebar em trilho (janela estreita) ===
    const toggle = document.getElementById('btnSidebarToggle');
    const sidebar = document.getElementById('appSidebar');
    if (toggle && sidebar && appLayout) {
        const icon = toggle.querySelector('.material-symbols-outlined');
        const setExpanded = (on) => {
            appLayout.classList.toggle('sidebar-expanded', on);
            toggle.setAttribute('aria-expanded', on ? 'true' : 'false');
            const label = on ? 'Recolher painel lateral' : 'Expandir painel lateral';
            toggle.setAttribute('aria-label', label);
            toggle.title = label;
            if (icon) icon.textContent = on ? 'left_panel_close' : 'left_panel_open';
        };
        toggle.addEventListener('click', () => setExpanded(!appLayout.classList.contains('sidebar-expanded')));
        document.addEventListener('keydown', (ev) => {
            if (ev.key === 'Escape' && appLayout.classList.contains('sidebar-expanded') && stack.length === 0) {
                setExpanded(false);
                toggle.focus();
            }
        });
        document.addEventListener('pointerdown', (ev) => {
            if (appLayout.classList.contains('sidebar-expanded') && !sidebar.contains(ev.target)) setExpanded(false);
        });
        // Voltou a ficar larga: painel normal, sem sobreposição
        const wide = window.matchMedia('(min-width: 1081px)');
        wide.addEventListener('change', (e) => { if (e.matches) setExpanded(false); });
    }
});
