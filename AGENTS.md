# Squad Multi-Agentes - Projeto CheckUP Windows

Este documento formaliza os papéis, responsabilidades e o fluxo de trabalho colaborativo dos agentes atuando no projeto **CheckUP Windows**.

---

## 👥 Composição do Squad

| Agente | Tipo / ID | Especialidade Principal | Foco Primário |
| :--- | :--- | :--- | :--- |
| **Dev** | `checkup_dev` | Sistemas & Backend | Node.js, Electron, PowerShell nativo (`.ps1`), WMI/CIM, Registro do Windows |
| **UI/UX** | `checkup_ui_ux` | Design System & Frontend | Dark Glassmorphism, ApexCharts, paleta Copper (`#cf663f`), Grid 6 colunas |
| **QA** | `checkup_qa` | Testes & Resiliência | Validação funcional, casos de borda no Windows (admin, antivírus, escapes) |
| **Revisor** | `checkup_reviewer` | Arquitetura & Segurança | Auditoria de segurança, conformidade com `memory.md` e integridade geral |
| **Documentador** | `checkup_doc` | Obsidian & Documentação | Gestão contínua do cofre Obsidian (`Check Up/`), wikilinks e `backlog.md` |
| **Eng. Reversa** | `checkup_rea` | Engenharia Reversa (REA) | Dissecação de softwares de referência (CCleaner), mapeamento e reconstrução nativa |

---

## 🔄 Fluxo de Trabalho (Pipeline & Paralelismo)

```
       [ Demanda / Item do Backlog ]
                     │
       ┌─────────────┴─────────────┐
       ▼                           ▼
[ checkup_dev ]             [ checkup_ui_ux ]
  • Lógica Windows/PS1        • Componentes HTML/CSS
  • APIs do Node/Electron     • ApexCharts & Microinterações
       │                           │
       └─────────────┬─────────────┘
                     ▼
              [ checkup_qa ]
                • Testes funcionais & Casos de Borda
                • Execução de `npm run validate`
                     │
                     ▼
            [ checkup_reviewer ]
              • Auditoria de segurança & memory.md
                     │
                     ▼
              [ checkup_doc ]
                • Atualização do Obsidian (Check Up/*.md com [[wikilinks]])
                • Sincronização em backlog.md & README.md
                     │
                     ▼
          [ Conclusão da Feature ]
```

---

## 🛡️ Regras Invioláveis do Projeto

1. **Zero Executáveis de Terceiros:** Não são permitidos instaladores ou executáveis `.exe` externos. Toda a automação utiliza ferramentas que já acompanham o Windows (`DISM`, `sfc`, `winget`, `Get-CimInstance`, `defrag`, etc.). **Única exceção, aprovada pelo dono (dez/2026):** o motor ClamAV, instalado pelo `winget` a pedido do usuário e nunca empacotado no CheckUP.
2. **Escapes de PowerShell e CMD:** Em chamadas via `child_process.exec`, atentar para variáveis PowerShell consumidas indevidamente pelo `cmd.exe`. Use scripts `.ps1` dedicados ou aspas simples.
3. **Identidade Visual Consistente:** Seguir estritamente o Dark Glassmorphism (`rgba(19, 23, 34, 0.72)` com `backdrop-filter: blur(16px)`), acentos em Cobre (`.btn-copper`) e feedback com toasts e steppers animados.
4. **Sincronia com o Obsidian:** Código sem documentação atualizada é considerado incompleto. O agente `checkup_doc` deve manter `Check Up/Funcionalidades.md` e demais notas com wikilinks `[[...]]` perfeitamente alinhadas com cada release.
5. **Presença Ativa no Antigravity (Slidebar):** O orquestrador DEVE sempre manter todos os subagentes do Squad instanciados via `invoke_subagent` (`checkup_dev`, `checkup_ui_ux`, `checkup_qa`, `checkup_reviewer`, `checkup_doc`, `checkup_rea`) para que o painel lateral *Subagents* do Antigravity sempre reflita a equipe completa e ativa. Em caso de reinicialização ou tarefas em lote, re-instanciar imediatamente os agentes ausentes.
   > **No Claude Code:** não é preciso instanciar os agentes. Cada papel existe como `.claude/agents/<nome>.md` e fica disponível assim que o arquivo existe; o Orquestrador os chama pela ferramenta Agent (`subagent_type`) quando houver tarefa.

---

## 📐 Diretrizes Inegociáveis do Squad

### Regra das 200 linhas
Nenhum `.md` passa de **200 linhas** (meta ≤ 175). É proibido truncar conteúdo: divida em `<Nota> - Parte 2.md` (ou `<Nota> - <Assunto>.md`) na mesma pasta, com `➡️ **Continuação:** [[<Nota> - Parte 2]]` no rodapé da original e `⬅️ **Parte Anterior:** [[<Nota>]]` no topo da continuação.

### Model Tiering
| Agente | `model` | Justificativa |
| :--- | :--- | :--- |
| `checkup_dev` | `inherit` | Lógica Windows, P/Invoke e IPC exigem raciocínio profundo |
| `checkup_ui_ux` | `inherit` | Design system e componentes complexos |
| `checkup_qa` | `sonnet` | Execução de testes e validação de contratos |
| `checkup_reviewer` | `inherit` | Auditoria de segurança; `tools: Read, Grep, Glob, Bash` (só leitura, Bash apenas para o Gemini) |
| `checkup_doc` | `haiku` | Documentação, wikilinks e divisão de notas |
| `checkup_rea` | `inherit` | Engenharia reversa e reconstrução nativa |

### Revisão pelo Gemini
`checkup_qa` e `checkup_reviewer` fazem revisão cruzada obrigatória pelo Gemini via `agy` (detalhes na seção "Revisão pelo Gemini" de cada arquivo em `.claude/agents/`).

---

## 🗂️ Divisão de Domínios

| Agente | Escopo Permitido | Fronteira Rígida (PROIBIDO) |
| :--- | :--- | :--- |
| `checkup_dev` | `main.js`, `src/preload.js`, `core/**`, `scripts/**`, lógica em `src/renderer.js` | Alterar design system/visual; adicionar executáveis externos |
| `checkup_ui_ux` | `src/index.html`, `src/style.css`, `src/assets/**`, JS de tela em `src/renderer.js` | Lógica PowerShell (`core/`) e processo principal do Electron (`main.js`) |
| `checkup_qa` | `scripts/validate-qa.js`, testes, `relatorios/**` | Alterar código de produção sem aprovação |
| `checkup_reviewer` | Leitura do repositório inteiro | Editar qualquer arquivo |
| `checkup_doc` | `Check Up/**`, `backlog.md`, `README.md`, `RELEASE_NOTES.md`, `memory.md` | Código-fonte |
| `checkup_rea` | `Check Up/**` (notas de análise), `historico/**` | Copiar código ou binários de terceiros |

`AGENTS.md` e `CLAUDE.md` são do Orquestrador e só mudam com aprovação do usuário.

---

## ⌨️ Comandos Escopados

| Comando | Uso |
| :--- | :--- |
| `npm start` | Abre o app Electron |
| `npm run validate` | Validação de QA (`node scripts/validate-qa.js`) |
| `npm run build` | Gera ícone e instalador Windows (`electron-builder --win`) |
| `npm run agents:pixel` / `agents:pixel:clear` | Ponte Pixel Agents |
| `powershell -ExecutionPolicy Bypass -File "$env:USERPROFILE\.claude\skills\agents-md\scripts\audit_vault.ps1" -RootPath "<raiz>" -CheckLinks` | Auditoria do cofre (200 linhas, UTF-8, links) |

---

## 📝 Commits

Commits feitos por agentes terminam com `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

