// =====================================================================
// CheckUP Windows - Renderer: Diálogos modais (confirmação/alerta) com foco preso
// Script clássico (sandbox, sem require). Funções e estado são globais compartilhados entre os
// scripts de src/renderer/ (ordem em index.html); o boot da área roda no DOMContentLoaded.
// =====================================================================
let activeDialogCancel;

    /**
     * Diálogo modal acessível.
     *  - initialFocus: 'cancel' (padrão nas confirmações) | 'confirm' (padrão nos alertas)
     *  - body: nó DOM opcional exibido entre a mensagem e os botões (ex.: prévia do registro)
     *  - wide: card mais largo, para listas
     *  - returnFocus: elemento que recebe o foco ao fechar (padrão: o que estava focado ao abrir)
     * Esc cancela, Tab/Shift+Tab ficam presos dentro do card.
     */
    function showDialog({ title = 'Confirmação', message = '', icon = '🔔', confirmText = 'Confirmar', cancelText = 'Cancelar', isAlert = false, initialFocus, body = null, wide = false, returnFocus = null }) {
        if (typeof activeDialogCancel === 'function') activeDialogCancel();
        return new Promise((resolve) => {
            const modal = document.getElementById('customDialogModal');
            const card = modal ? modal.querySelector('.custom-dialog-card') : null;
            const iconEl = document.getElementById('dialogIcon');
            const titleEl = document.getElementById('dialogTitle');
            const msgEl = document.getElementById('dialogMessage');
            const bodyEl = document.getElementById('dialogBody');
            const btnCancel = document.getElementById('btnDialogCancel');
            const btnConfirm = document.getElementById('btnDialogConfirm');

            if (!modal || !btnConfirm) {
                if (isAlert) {
                    alert(message);
                    resolve(true);
                } else {
                    resolve(confirm(message));
                }
                return;
            }

            if (iconEl) iconEl.innerText = icon;
            if (titleEl) titleEl.innerText = title;
            if (msgEl) msgEl.innerText = message;
            if (btnConfirm) btnConfirm.innerText = confirmText;

            if (btnCancel) {
                if (isAlert) {
                    btnCancel.style.display = 'none';
                } else {
                    btnCancel.style.display = 'inline-flex';
                    btnCancel.innerText = cancelText;
                }
            }

            if (bodyEl) {
                bodyEl.replaceChildren();
                if (body instanceof Node) {
                    bodyEl.appendChild(body);
                    bodyEl.hidden = false;
                } else {
                    bodyEl.hidden = true;
                }
            }
            if (card) card.classList.toggle('custom-dialog-card--wide', !!wide);

            const opener = (returnFocus instanceof HTMLElement)
                ? returnFocus
                : (document.activeElement instanceof HTMLElement ? document.activeElement : null);

            modal.classList.remove('hidden');
            modal.setAttribute('aria-hidden', 'false');

            const focusTarget = (isAlert || initialFocus === 'confirm' || !btnCancel) ? btnConfirm : btnCancel;
            // Aguarda o overlay sair de visibility:hidden antes de focar
            requestAnimationFrame(() => { try { focusTarget.focus(); } catch (_) {} });

            function getFocusable() {
                const scope = card || modal;
                return Array.from(scope.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'))
                    .filter(el => !el.disabled && !el.hidden && el.offsetParent !== null);
            }

            function onKeyDown(ev) {
                if (ev.key === 'Escape') {
                    ev.preventDefault();
                    ev.stopPropagation();
                    cleanup(isAlert ? true : false);
                    return;
                }
                if (ev.key !== 'Tab') return;
                const focusable = getFocusable();
                if (focusable.length === 0) { ev.preventDefault(); return; }
                const first = focusable[0];
                const last = focusable[focusable.length - 1];
                const inside = (card || modal).contains(document.activeElement);
                if (ev.shiftKey && (document.activeElement === first || !inside)) {
                    ev.preventDefault();
                    last.focus();
                } else if (!ev.shiftKey && (document.activeElement === last || !inside)) {
                    ev.preventDefault();
                    first.focus();
                }
            }

            let closed = false;
            function cleanup(result) {
                if (closed) return;
                closed = true;
                activeDialogCancel = null;
                modal.classList.add('hidden');
                modal.setAttribute('aria-hidden', 'true');
                btnConfirm.removeEventListener('click', onConfirm);
                if (btnCancel) btnCancel.removeEventListener('click', onCancel);
                document.removeEventListener('keydown', onKeyDown, true);
                if (bodyEl) { bodyEl.replaceChildren(); bodyEl.hidden = true; }
                if (card) card.classList.remove('custom-dialog-card--wide');
                if (opener && document.contains(opener)) {
                    try { opener.focus(); } catch (_) {}
                }
                resolve(result);
            }

            function onConfirm() { cleanup(true); }
            function onCancel() { cleanup(false); }

            activeDialogCancel = () => cleanup(false);
            btnConfirm.addEventListener('click', onConfirm);
            if (btnCancel) btnCancel.addEventListener('click', onCancel);
            document.addEventListener('keydown', onKeyDown, true);
        });
    }

    function showConfirm(arg1, arg2 = 'Confirmação', arg3 = '⚠️') {
        if (typeof arg3 === 'function') {
            const title = arg1;
            const message = arg2;
            const callback = arg3;
            return showDialog({ title, message, icon: '🛡️', isAlert: false }).then(async (confirmed) => {
                if (confirmed && typeof callback === 'function') {
                    await callback();
                }
                return confirmed;
            });
        }
        return showDialog({ title: arg2, message: arg1, icon: arg3, isAlert: false });
    }

    function showAlert(message, title = 'Aviso do Sistema', icon = 'ℹ️') {
        return showDialog({ title, message, icon, confirmText: 'Entendido', isAlert: true });
    }

CK_BOOT.push(function dialogosBoot() {
    // === SISTEMA DE DIÁLOGOS MODAIS (DARK GLASSMORPHISM) ===
    // Fecha (como "Cancelar") um diálogo que ainda esteja aberto quando outro é pedido
    activeDialogCancel = null;
});
