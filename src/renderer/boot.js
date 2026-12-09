// CheckUP Windows - Renderer: executa o boot de cada área, em ordem, no DOMContentLoaded.
// Uma área que falhar não impede as seguintes (o erro vai para o console).
window.addEventListener('DOMContentLoaded', () => {
    for (const fn of CK_BOOT) {
        try { fn(); } catch (err) { console.error(`CheckUP: falha no boot de ${fn.name}:`, err); }
    }
});
