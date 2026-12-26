# 📋 Backlog - Otimizações e Melhorias do CheckUP

Este backlog rastreia as entregas do **Projeto CheckUP Windows**. A versão **1.4.0** fecha o backlog de desenvolvimento: as Ondas 1 a 3, o Lote 1 do core e as correções da revisão estão concluídos.
> 📜 **Memória Histórica:** o detalhamento das Fases 1 a 12 está em **[[Histórico de Sprints]]** (`Check Up/Histórico de Sprints.md`). Decisões travadas estão em `memory.md` (seção 7).

---

## 🗂️ Resumo Consolidado (Fases 1 a 12 - Concluídas)

- [x] **Fases 1 a 5:** módulos base, offline-first, telemetria 0% CPU, benchmark, relatórios HTML/PDF, despachante `core/ExecutarRotina.ps1`, 16 rotinas granulares, WinSxS, bateria e perfis de serviços.
- [x] **Fases 6 a 8 (v1.3.0):** agente `checkup_rea`, `core/RotinasLimpeza.ps1`, duplicados, nuvem, drivers, EcoQoS, Squad de 6 agentes e Obsidian modular.
- [x] **Fases 9 e 10:** hardening de elevação UAC, rollback `.reg` e `.gitattributes` com LF.
- [x] **Fase 11 (Onda 1 de segurança):** princípio "processo elevado não toca pasta do usuário" (ver abaixo).
- [x] **Fase 12 (1.4.0):** Lote 1 do core, Ondas 2 e 3, correções da revisão, cadeia de confiança do core e build endurecido.

---

## 🛡️ Fase 11: Onda 1 de Segurança (concluída na 1.4.0)

- [x] Rotinas de perfil recusam rodar elevadas (exit 6, `requiresNoAdmin`): `temp -Modo user`, `browserclean`, `explorerclean`, `thumbclean`, `cloudclean`, `duplicates`, `battery`, `recyclebin`.
- [x] Rotinas elevadas gravam status em `%SystemRoot%\Temp\checkup-<32hex>`, criada pelo próprio elevado (`core/PastaStatusElevada.ps1`), apagada no fim.
- [x] Limpador de registro com prévia e apply só dos itens aprovados; só HKLM; backup `reg export` em `%ProgramData%\CheckUP\Backups\Registry` (manifesto v3, SHA-256).
- [x] Limpeza de arquivos sem seguir junctions; `temp` não esvazia Lixeira nem Prefetch; `cloudclean` não apaga `content_cache` nem `OfficeFileCache`.
- [x] Selos de risco e confirmação antes de rotinas destrutivas; timeouts por rotina com aviso "ainda em execução".
- [x] Agendamento em `%ProgramData%\CheckUP` com pasta protegida; tarefa `CheckUP_Windows_Mensal`; `.bat` e `Instalar_Rotina.ps1` desativados.
- [x] Electron `^44.11.6` e electron-builder `^26.18.0`; CSP; `core/lib/` (28 DLLs) removida; `relatorios/**` fora do pacote.

---

## 🚀 Fase 12: Lote 1, Ondas 2 e 3 e correções da revisão (1.4.0)

### Lote 1 (core)
- [x] Remoção por handle (`FILE_FLAG_OPEN_REPARSE_POINT`, `GetFinalPathNameByHandle`, `FileDispositionInfoEx`) contra corrida de arquivos.
- [x] `regclean -Modo applyuser` (HKCU, sem elevação) e `restorereg -Modo user`, com backups em `%LOCALAPPDATA%\CheckUP\Backups\RegistryUser` (manifesto v3 com SHA-256).
- [x] `-StatusReaderSid` só aceita `S-1-5-21-*` de perfil local; senão exit 41.
- [x] Pasta de status vazia apagada se a checagem pós-criação falhar.
- [x] Testes: `npm run test:core`, `npm run test:main`, `scripts/test-static-coherence.js`, `scripts/smoke-electron.js`.

### Ondas 2 e 3
- [x] Status honestos (`done`, `partial`, `error`); antivírus e Core Isolation reais; saúde "Sem diagnóstico" no lugar do 92 fixo.
- [x] Lote de rotinas com um único UAC, progresso real e `item_i.json`.
- [x] Cancelamento por `cancel\cancel.flag` e `jobId` (exit 8).
- [x] Duplicados com prévia (scan, aprovação, Lixeira; só `Downloads`; `ItemsFile` + `ItemsSha256`).
- [x] Economia medida pelo espaço livre antes e depois; `dns -Modo flush` sem admin; TRIM no volume do sistema.
- [x] Benchmark sem cache (`NO_BUFFERING` e `WRITE_THROUGH`).
- [x] Manutenção e tarefa mensal pelo lote `temp:system,sfc,dism,trim`.
- [x] Bug antigo corrigido: `$preview` contra `-Preview` nos duplicados.
- [x] Desempenho: 6 para 3 PowerShell na abertura; 0 processos por clique na Otimização; sem `netstat`; 0 processos com app minimizado.
- [x] Acessibilidade: `:focus-visible`, abas e perfis por teclado, modais com focus trap, Esc e `inert`, `prefers-reduced-motion`, fonte mínima 11 px.
- [x] Contraste: `--text-subtle` `#8f8e96` (5,0:1), substituindo `#71717a`.
- [x] Design system: tokens em `:root` (rgba soltos de 359 para 23); blur da Otimização de 67 para 2; sidebar vira trilho abaixo de 1080 px; gráficos com `updateSeries`.
- [x] Fontes e ícones locais (`@fontsource`, Material Symbols em subset); CSP sem domínios externos.

### Correções da revisão
- [x] Com app elevado não grava nem abre nada no perfil (relatório e relatório de bateria recusados; diagnóstico, agendamento, auditoria e log só em memória).
- [x] Desinstalação de entrada HKCU bloqueada com app elevado.
- [x] "Relançar como Administrador" desativado no portátil (usar o instalador).
- [x] Encerrar processo confere nome, hora de criação e PPL pelo mesmo handle; denylist com Defender e antivírus comuns.
- [x] Relatório exportado salvo em `%USERPROFILE%\checkup_relatorios`.
- [x] Mensagens novas na UI: Exportação Indisponível, Desinstalação Bloqueada, Versão Portátil, Processo Mudou.

### Cadeia de confiança e build
- [x] `scripts/gen-core-manifest.js` (`npm run manifest:core`, roda no build) grava o SHA-256 dos `.ps1` em `src/main/core-manifest.json`.
- [x] O bootstrap elevado cria `%ProgramData%\CheckUP\core`, copia e confere (exit 42 adulterado, exit 43 pasta recusada) antes do dot-source. Fecha as pendências de integridade do core e da base de confiança.
- [x] `npm run verify:package` reprova asar com dados pessoais, arquivos internos ou fuses errados.
- [x] Build: NSIS perMachine, portable, `build.files` em whitelist e fuses ativos.
- [x] Versão `1.4.0` em `package.json`.

---

## 🧭 Pós-1.4.0

- [x] **Modal da Manutenção Geral:** resultado e motivo por etapa na hora, tempo por etapa, painel "Agora" com sinal de vida do processo e contador de etapas finalizadas (antes, etapas do trecho elevado ficavam "Pendente" quando ele falhava).
- [x] **Rotinas elevadas com exit 43:** no bootstrap de `src/main/coreTrust.js`, os SIDs `$S`, `$A` e `$U` eram sombreados por variáveis locais `$s`, `$a` e `$u` (o PowerShell ignora maiúsculas). Renomeados para `$ckSidSys`, `$ckSidAdm` e `$ckSidUsr`, com teste de regressão em `npm run test:main`.
- [x] **`dns -Modo flush` sem admin:** usa `Clear-DnsClientCache`, com `ipconfig /flushdns` como alternativa, porque o `ipconfig` pede elevação em builds recentes do Windows 11.

---

## 🛡️ Fase 11: aba Antivírus (1.5.0, em desenvolvimento)

- [x] Rotina `antivirus`, tela, IPC e testes com Defender simulado (`npm run test:antivirus`).
- [x] Verificação offline com confirmação e recusa em caso de BitLocker, WinRE, ARM ou Defender passivo.
- [x] Análise própria de sinais suspeitos (`analise`).
- [x] Segundo antivírus ClamAV (`clamav`): instalar, atualizar lista, verificação rápida e completa.
- [ ] Quarentena dos arquivos achados pelo ClamAV (mover com confirmação e poder desfazer). Hoje só avisa.

**Teste manual no Windows (nenhum item foi executado ainda):**
- [ ] `npm run validate`, `npm run test:core`, `npm run test:main` e `npm run test:antivirus` no Windows PowerShell 5.1.
- [ ] Estado da proteção confere com a Segurança do Windows; repetir com outro antivírus ativo, se houver.
- [ ] Verificação rápida com UAC aceito e com UAC recusado.
- [ ] Iniciar a verificação completa e cancelar; confirmar na Segurança do Windows que ela parou.
- [ ] Atualizar definições.
- [ ] Pontos de atenção: ameaças permitidas e desligamentos conferem com a Segurança do Windows e o Visualizador de Eventos.
- [ ] Conferir como Administrador lista as mesmas exclusões da Segurança do Windows.
- [ ] Arquivo de teste EICAR: a ameaça aparece na lista (com e sem Administrador) e Remover trata o que estiver ativo.
- [ ] Verificação offline com BitLocker ativo ou WinRE desligado (`reagentc /info`): deve recusar sem reiniciar.
- [ ] Verificação offline permitida, com tudo salvo: o PC reinicia, verifica e volta ao Windows.
- [ ] Análise do CheckUP em Windows real: conferir falsos positivos e se o Defender não bloqueia o script.
- [ ] ClamAV: instalar pela aba (UAC aceito e recusado); conferir se a assinatura dos `.exe` é aceita.
- [ ] ClamAV: baixar a lista, verificação rápida, cancelar a completa e conferir que o `clamscan` fechou.
- [ ] ClamAV: nome de arquivo com acento aparece certo e a pasta do OneDrive não é lida.
- [ ] Revisão cruzada do Gemini (não disponível no ambiente em que a aba foi feita).

---

## 🔴 Pendências residuais (abertas na 1.4.0)

Itens que a revisão deixou em aberto e que não bloqueiam a release.

- [ ] **Log do app elevado** fica só em memória. Não há registro persistente de diagnósticos feitos como Administrador.
- [ ] **Histórico do perfil** não aparece com o app elevado, porque o processo elevado não lê o perfil do usuário.
- [ ] **Usuários Entra ID** (`S-1-12-*`) são recusados na pasta de status elevada.
- [ ] **Risco residual do portátil:** malware do mesmo usuário pode alterar o app antes do launch. O instalador per-machine fecha esse risco.
- [ ] **Contraste do cobre:** `#cf663f` tem 4,31:1 no canto mais claro do fundo, abaixo de 4,5:1 (WCAG AA) para texto pequeno.
- [ ] **Revisão cruzada do Gemini** falha por timeout. O modelo de reserva `gemini-4-argon-high` não existe mais.
- [x] **AGENTS.md** citava `rgba(24, 24, 27, 0.82)`, que não existe no CSS. Corrigido para `rgba(19, 23, 34, 0.72)` (`--surface-card`), com aprovação do dono.

---

## ✅ Checklist manual com UAC (antes de distribuir a 1.4.0)

Testes que dependem de interação real com UAC e com o Windows. Nenhum foi executado pela documentação.

- [ ] Instalar o NSIS (pede UAC, Program Files) e abrir sem UAC.
- [ ] Portátil abre e não se apaga.
- [ ] Manutenção 6 em 1 com UAC aceito: nenhuma etapa com exit 43, e cada etapa mostra tempo e resultado ao terminar.
- [ ] Manutenção 6 em 1 com UAC recusado: as etapas de administrador viram "UAC recusado" na hora.
- [ ] Lote `temp(user)` + `sfc` + `dism` com um só UAC e progresso real.
- [ ] Lote misto com UAC negado resulta em status parcial.
- [ ] App como Administrador pula rotinas de perfil (exit 6) e bloqueia exportação e desinstalação HKCU.
- [ ] Cancelar lote longo (exit 8); cancelar duas vezes sem erro.
- [ ] `regclean` HKCU sem UAC, com backup em `%LOCALAPPDATA%\CheckUP\Backups\RegistryUser`; `regclean` HKLM com UAC, com backup em `%ProgramData%\CheckUP\Backups\Registry`; restaurar os dois.
- [ ] Duplicados em Downloads com arquivos de teste: a prévia não apaga; aplicar manda para a Lixeira; cópia mantida não pode ser aprovada.
- [ ] Telemetria pausa com a janela minimizada.
- [ ] Auditoria lista as rotinas executadas.
- [ ] Navegação só por teclado.
- [ ] Janela estreita (760 px) e reduzir movimento.
- [ ] Usuário com apóstrofo ou acento no nome (`C:\Users\...`) em todas as rotinas.
- [ ] Agendar e remover a tarefa; conferir a ACL de `C:\ProgramData\CheckUP`.
- [ ] Remover a tarefa antiga `ProjetoCheckUP_Automatico` pelo aviso da UI.
- [ ] Abrir o app como Administrador e confirmar que os botões de perfil ficam desativados.

---

## 🟢 Fases 6 a 10 (resumo)

- [x] **Fase 6 (REA / CCleaner):** `checkup_rea`, `core/RotinasLimpeza.ps1`, correção da trava de diagnóstico (watchdog de 35 s, teste de velocidade de 3,5 s).
- [x] **Fase 7 (módulos avançados):** duplicados em 3 estágios, limpeza de nuvem, auditoria de drivers WHQL, EcoQoS e RAM trimming.
- [x] **Fase 8 (revisão v1.3.0):** GPU shader cache, Delivery Optimization, notas modulares do Obsidian.
- [x] **Fase 9 (hardening):** gate `Test-CheckupAdminPrivilege`, sem download de LibreHardwareMonitor, contrato JSON com métricas, selo de privilégio.
- [x] **Fase 10:** `src/preload.js`, auto-elevação UAC, rollback `.reg`, Pixel Agents e `.gitattributes`.

---
**Navegação:** ⬅️ Ver [[Histórico de Sprints]] | [[Releases]] | [[Home]] | Regras em `memory.md`
