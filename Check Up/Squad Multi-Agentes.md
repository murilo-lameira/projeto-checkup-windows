# 👥 Squad Multi-Agentes & Visualização Pixel Agents

Este documento formaliza a arquitetura, governança e fluxo de trabalho colaborativo do **Squad de 6 Agentes Autônomos** atuando no [[Home|Projeto CheckUP Windows]], detalhando seus papéis e a sincronização visual em tempo real no escritório virtual **[[Pixel Agents]]**.

---

## 👥 Composição do Squad CheckUP (6 Agentes Oficiais)

O desenvolvimento, engenharia reversa, testes e documentação contínua do projeto são operados por **6 agentes de IA** altamente especializados atuando de forma orquestrada:

| Agente | ID da Sessão | Especialidade | Papel Primário no Pipeline |
| :--- | :--- | :--- | :--- |
| **Dev** | `checkup_dev` | Backend & Sistemas | [[Manutenção e Scripts|PowerShell nativo]], WMI/CIM, P/Invoke, Registro do Windows, Node.js e Electron |
| **UI/UX** | `checkup_ui_ux` | Frontend & Design System | [[Design System|Obsidian Telemetry (Stitch)]], paleta Cobre (`#cf663f`), ApexCharts e microinterações |
| **QA** | `checkup_qa` | Qualidade & Resiliência | Validação funcional, sintática (`npm run validate`), casos de borda e privilégios UAC |
| **Revisor** | `checkup_reviewer` | Arquitetura & Segurança | Auditoria contra `memory.md`, segurança contra injeção e conformidade técnica |
| **Documentador** | `checkup_doc` | Obsidian & Conhecimento | Gestão do cofre (`Check Up/`), Regra das 200 Linhas, wikilinks, `backlog.md` e `README.md` |
| **Eng. Reversa** | `checkup_rea` | Engenharia Reversa (REA) | Dissecação técnica de softwares de referência (CCleaner/Winapp2) e reconstrução nativa ([[Catálogo de Rotinas]]) |

---

## 🔄 Fluxo de Trabalho (Pipeline & Paralelismo)

```text
         [ Demanda / Item do Backlog ]
                       │
                       ▼
               [ checkup_rea ]
         • Pesquisa forense & Especificação nativa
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
                  • Atualização do Obsidian (Check Up/*.md <= 200 linhas)
                  • Sincronização em backlog.md, RELEASE_NOTES.md & README.md
                       │
                       ▼
            [ Conclusão da Feature ]
```

---

## 🏢 Integração com o Pixel Agents (Virtual Office)

O squad possui integração nativa com a extensão e o servidor local do **Pixel Agents**, permitindo ao desenvolvedor acompanhar visualmente cada membro trabalhando no escritório virtual:

- **Animações Contextuais:** Quando `checkup_dev` ou `checkup_ui_ux` editam código, seus avatares digitam na estação; quando `checkup_rea`, `checkup_reviewer` ou `checkup_doc` inspecionam arquivos, consultam a estante técnica; quando `checkup_qa` roda comandos, ativa a bancada de testes.
- **Rótulos Ativos:** `~/.pixel-agents/config.json` mantém `"alwaysShowLabels": true`, exibindo balões de status sobre cada personagem.

```bash
npm run agents:pixel                         # Inicia a simulação dinâmica contínua do squad
node scripts/pixel_agents_bridge.js --spawn-only # Instancia os agentes no escritório
npm run agents:pixel:clear                   # Limpa o escritório e encerra o expediente
```

---

## 🛡️ Regras Invioláveis do Squad & Skill Global (`agents-md`)

1. **Zero Executáveis de Terceiros:** Proibido incluir binários `.exe` de terceiros (única exceção: o ClamAV, instalado pelo Winget a pedido do usuário). Todas as 16 rotinas ([[Catálogo de Rotinas]]) usam APIs nativas do Windows.
2. **Imunidade de Escapes:** Comandos PowerShell disparados via `child_process.exec` utilizam Base64 UTF-16LE (`-EncodedCommand`).
3. **Consistência Visual:** Todos os componentes seguem o [[Design System]] Obsidian Telemetry.
4. **Sincronia do Conhecimento & Regra das 200 Linhas:** Nenhuma funcionalidade é concluída sem atualizar o cofre Obsidian (`Check Up/*.md` com `<= 200` linhas) e o `backlog.md`.
5. **Presença Ativa dos 6 Subagentes no Antigravity:** Em conformidade com a Skill Global (`~/.agents/skills/agents-md/SKILL.md`), o orquestrador mantém os **6 subagentes** (`checkup_dev`, `checkup_ui_ux`, `checkup_qa`, `checkup_reviewer`, `checkup_doc`, `checkup_rea`) instanciados via `invoke_subagent` e utiliza o **[[RTK Token Killer]]** para economia de 80–90% de tokens.

---
**Navegação:** Voltar para a [[Home]] | Ver [[Catálogo de Rotinas]] | Ver [[Funcionalidades]] | Ver [[Arquitetura]] | Ver [[RTK Token Killer]]
