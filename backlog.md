# 📋 Backlog - Otimizações e Melhorias do CheckUP

Este backlog rastreia as entregas recentes e a evolução contínua do **Projeto CheckUP Windows**.
> 📜 **Memória Histórica:** o detalhamento das Fases 1 a 8 está em **[[Histórico de Sprints]]** (`Check Up/Histórico de Sprints.md`). Decisões travadas da Onda 1 estão em `memory.md` (seção 7).

---

## 🗂️ Resumo Consolidado (Fases 1 a 10 - Concluídas)

- [x] **Fases 1 a 5:** módulos base, offline-first (`apexcharts.min.js` local), telemetria 0% CPU, benchmark e relatórios HTML/PDF, despachante `core/ExecutarRotina.ps1`, 16 rotinas granulares, WinSxS, bateria e perfis de serviços.
- [x] **Fases 6 a 8 (v1.3.0):** agente `checkup_rea`, submódulo `core/RotinasLimpeza.ps1` (CCleaner REA), duplicados, nuvem, drivers, EcoQoS, Squad de 6 agentes e Obsidian modular.
- [x] **Fase 9 e 10:** hardening de elevação UAC, ponto de partida de isolamento via `src/preload.js`, rollback `.reg` e `.gitattributes` com LF.

---

## 🛡️ Fase 11: Onda 1 de Segurança (1.4.0 em preparação)

> Aprovada pelo dono. Versão `package.json` continua em **1.3.0**; o bump para 1.4.0 é decisão do dono.

### Princípio: processo elevado não toca pasta do usuário
- [x] Rotinas de perfil recusam rodar elevadas (exit 6, `requiresNoAdmin`): `temp -Modo user`, `browserclean`, `explorerclean`, `thumbclean`, `cloudclean`, `duplicates`, `battery`, `recyclebin`.
- [x] Rotinas elevadas gravam status em `%SystemRoot%\Temp\checkup-<32hex>` criada pelo próprio elevado (`core/PastaStatusElevada.ps1`, ACL Admins/SYSTEM total, SID do usuário só leitura), apagada no fim.
- [x] Códigos de saída padronizados: 5 = falta de admin, 6 = rotina de perfil com app elevado, 41 = pasta de status recusada, 2 = parâmetros/itens recusados.

### Limpador de registro
- [x] Scan por padrão; prévia na UI; `apply` só com os itens aprovados (`-ItemsB64` ou `-ItemsFile` + `-ItemsSha256`).
- [x] Apenas HKLM; backup `reg export` obrigatório em `%ProgramData%\CheckUP\Backups\Registry` (manifesto v3 com SHA-256).
- [x] `restorereg` só lê essa pasta protegida, com whitelist e cabeçalhos conferidos. Backups antigos em `%LOCALAPPDATA%` não são mais restaurados.

### Limpeza de arquivos
- [x] Não segue junctions (cadeia inteira de ancestrais é checada); `-Exclude *checkup*` mantido.
- [x] `temp` não esvazia mais a Lixeira nem o Prefetch; `cloudclean` não apaga `content_cache` nem `OfficeFileCache`.
- [x] DISM sem watchdog; duplicados corrigido; driveraudit sem dispositivos fantasma.

### Interface
- [x] Selos de risco (Seguro / Atenção / Irreversível) e confirmação antes de rotinas destrutivas (`ROUTINE_RISK` em `src/renderer.js`).
- [x] Diálogo acessível; timeouts por rotina com aviso "ainda em execução"; temporários em duas fases.
- [x] Botões de perfil desabilitados quando o app está elevado.

### Agendamento
- [x] Script em `%ProgramData%\CheckUP` com pasta protegida (`New-CheckupSecureDirectory`); tarefa `CheckUP_Windows_Mensal` com caminhos absolutos.
- [x] `CriarTarefa.bat`, `Instalar_Rotina.ps1`, `Ferramenta_Reparo.bat` e `ExecutarCheckup.bat` desativados.
- [ ] Aviso ao usuário para remover/reagendar tarefas antigas (verificar texto final na UI).

### Dependências, build e segurança geral
- [x] Electron `^44.11.6`, electron-builder `^26.18.0`.
- [x] CSP em `src/index.html`; navegação restrita (`will-navigate`); `get-file-icon` sem UNC/rede; `relaunch-as-admin` corrigido; denylist de processos críticos.
- [x] `core/lib/` (28 DLLs de terceiros) removida; `relatorios/**` saiu do pacote (`extraResources` = só `core/**`).
- [x] `systeminformation` removido de `dependencies`.
- [x] `core/*.ps1` em UTF-8 **com BOM** e CRLF (necessário ao PowerShell 5.1); `.md` seguem sem BOM e LF.
- [x] `npm run validate` ganhou a seção 4 (invariantes da Onda 1: BOM, tarefa SYSTEM em pasta do usuário, `.bat` em TEMP, DLLs em `core/`, versão, CSP, `Remove-Item -Recurse`, `cmd /c` com RunAs, `icacls /T`).

---

## 🔴 Pendências (após a Onda 1)

- [ ] **(a) Isolamento do renderer:** migrar para `contextIsolation: true` + `sandbox`, com IPC por rotina. Hoje `main.js` usa `nodeIntegration: true` e `contextIsolation: false`; `src/preload.js` só expõe `checkupBridge` (`getFileIcon`, `relaunchAsAdmin`) pelo fallback `window.checkupBridge`. Não há `checkupAPI` nem whitelist de canais.
- [ ] **(b) Integridade dos scripts do core:** no build portable, `core/` fica em pasta gravável. Conferir hash no build ou usar instalador per-machine.
- [ ] **(c) Corrida teórica** em `C:\Windows\Temp` no `Remove-CheckupFsEntrySafe`.
- [ ] **(d) Limpeza de chaves órfãs do HKCU:** hoje só aparecem na prévia.
- [ ] **(e) Fontes e ícones locais (offline-first):** remover `fonts.googleapis.com` / `fonts.gstatic.com` da CSP e empacotar as fontes.
- [ ] **(f) Ondas 2 e 3 da revisão:** Onda 2 (status honestos, telemetria persistente, desempenho de inicialização); Onda 3 (design system, acessibilidade).
- [ ] **(g) Mapeamento de rotinas sem selo:** `profile`, `restore` e `shield` não aparecem em `ROUTINE_RISK`; definir nível de risco e confirmação.
- [ ] **(h) Restringir `-StatusReaderSid`** (`core/PastaStatusElevada.ps1:26`): hoje aceita grupos (ex.: S-1-1-0, S-1-5-32-545). Limitar a `S-1-5-21-*` e conferir contra a identidade do processo.
- [ ] **(i) Limpeza no catch da pasta de status:** se a checagem pós-criação falhar, a pasta vazia fica em `C:\Windows\Temp`. Apagar no `catch`.
- [ ] **(j) Testes isolados:** exit 41 (pasta de status recusada) e hash errado em `-ItemsFile` (`-ItemsSha256` divergente), usando rotina inofensiva.
- [ ] **(k) Base de confiança dos dot-sources elevados:** a gravabilidade da pasta de instalação continua sendo a premissa dos scripts carregados por ponto (dot-source) em processo elevado. Só vira fechado junto com o item (b).
- [ ] **(h2) Bump de versão** para 1.4.0 (`package.json`, `memory.md`, `RELEASE_NOTES.md`), decisão do dono.

### ✅ Checklist manual com UAC (antes do release)
- [ ] `regclean` apply (com itens aprovados) e depois `restorereg` a partir de `%ProgramData%\CheckUP\Backups\Registry`.
- [ ] `temp` nas duas fases (usuário sem UAC; sistema com UAC).
- [ ] Agendar e remover a tarefa; conferir a ACL de `C:\ProgramData\CheckUP`.
- [ ] Diagnóstico elevado: o relatório deve ser importado para `%USERPROFILE%\checkup_relatorios`.
- [ ] Desinstalar programa: entrada HKCU sem UAC; entrada HKLM com UAC.
- [ ] Usuário com apóstrofo ou acento no nome (`C:\Users\...`) em todas as rotinas.
- [ ] Abrir o app como Administrador e confirmar que os botões de perfil ficam desativados.

---

## 🟢 Fases 6 a 10 (resumo)

- [x] **Fase 6 (REA / CCleaner):** `checkup_rea`, `core/RotinasLimpeza.ps1`, correção da trava de diagnóstico (watchdog 35s, teste de velocidade 3.5s).
- [x] **Fase 7 (módulos avançados):** duplicados em 3 estágios, limpeza de nuvem, auditoria de drivers WHQL, EcoQoS e RAM trimming.
- [x] **Fase 8 (revisão v1.3.0):** GPU shader cache, Delivery Optimization, notas modulares do Obsidian.
- [x] **Fase 9 (hardening):** gate `Test-CheckupAdminPrivilege`, sem download de LibreHardwareMonitor, contrato JSON com métricas, selo de privilégio.
- [x] **Fase 10 (v1.4.0 base):** `src/preload.js`, auto-elevação UAC, rollback `.reg`, Pixel Agents e `.gitattributes`. O rollback `.reg` desta fase usava `%USERPROFILE%\checkup_relatorios` e foi substituído pela Onda 1.

---
**Navegação:** ⬅️ Ver [[Histórico de Sprints]] | [[Releases]] | [[Home]] | Regras em `memory.md`
