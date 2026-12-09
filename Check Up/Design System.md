# 🎨 Design System & Experiência UI/UX (Obsidian Telemetry)

A identidade visual do **Projeto CheckUP** segue o padrão **Obsidian Telemetry**, adaptado das diretrizes do **Google Stitch**. O sistema combina estética industrial, dark glassmorphism, acentos metálicos em cobre e iluminação atmosférica âmbar. Na 1.4.0, a interface ganhou tokens únicos, fontes locais e acessibilidade de teclado.

---

## 🎨 Identidade Visual "Obsidian Telemetry" & Atmosfera

O design é construído sobre uma tela de fundo industrial:
- **Base Obsidian Industrial:** gradiente angular escuro (`linear-gradient(135deg, rgb(18, 12, 10) 0%, rgb(24, 15, 12) 35%, rgb(32, 18, 14) 65%, rgb(12, 14, 20) 100%)`) sobre `--bg-obsidian: #0c0e14`.
- **Stitch Ambient Glow:** iluminação radial âmbar e cobre no canto superior direito da viewport.
- **Superfícies de vidro escuro:** cards translúcidos com `--surface-card: rgba(19, 23, 34, 0.72)` e `backdrop-filter: blur(16px)`. A aba Otimização usa blur de 2 px por desempenho. Microbordas em `--border-glass` e realce cobre no hover (`--border-glass-hover`).
- **Divergência resolvida:** `AGENTS.md` citava `rgba(24, 24, 27, 0.82)`, que não existe no CSS; agora cita a cor canônica `--surface-card` (`rgba(19, 23, 34, 0.72)`).

---

## ✍️ Tipografia Tríade de Alta Precisão

| Família Tipográfica | Variável CSS | Pesos Utilizados | Aplicação / Finalidade |
| :--- | :--- | :--- | :--- |
| **Space Grotesk** | `--font-display` | `500`, `600`, `700` | Números heróicos, scores de saúde, métricas primárias e títulos de impacto. |
| **Geist** | `--font-body` | `400`, `500`, `600`, `700` | Interface, textos corridos, labels de cards, botões e modais. |
| **JetBrains Mono** | `--font-mono` | `400`, `500`, `600` | Telemetria, clocks, endereços de rede, timestamps e valores brutos. |

As fontes são empacotadas localmente em `src/assets/fonts/` (via `@fontsource`). Não há requisição a Google Fonts. Tamanho mínimo de texto: **11 px**; texto de leitura: **12 px**.

```css
:root {
    --font-display: 'Space Grotesk', -apple-system, sans-serif;
    --font-body: 'Geist', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    --font-mono: 'JetBrains Mono', monospace;
}
```

---

## 🎨 Paleta de Cores & Tokens Visuais

Os tokens ficam em `:root`. Os `rgba` soltos no CSS caíram de 359 para 23, e a paleta tem um só ciano, um só verde esmeralda, um cobre, um âmbar e um vermelho.

| Token CSS | Valor | Finalidade / Aplicação |
| :--- | :--- | :--- |
| `--bg-obsidian` | `#0c0e14` | Cor base de fundo. |
| `--surface-card` | `rgba(19, 23, 34, 0.72)` | Cor de vidro canônica dos cards, com `backdrop-filter: blur(16px)`. |
| `--surface-card-hover` | `rgba(26, 31, 46, 0.85)` | Estado de foco e hover. |
| `--surface-container-low` | `#191b22` | Superfície secundária para trilhos e áreas recuadas. |
| `--surface-container-high` | `#282a30` | Superfície terciária para chips e cabeçalhos internos. |
| `--copper-primary` | `#cf663f` | Acento primário: botões `.btn-copper`, spinners e bordas ativas. Contraste de 4,31:1 no canto mais claro do fundo (pendência em `backlog.md`). |
| `--copper-bright` | `#ff9364` | Realce para hovers e alertas térmicos. |
| `--copper-glow` | `rgba(207, 102, 63, 0.35)` | Iluminação, pulsos radiais e sombras de botões. |
| `--emerald-healthy` | `#10b981` | Integridade, beacons de segurança e badges S.M.A.R.T. |
| `--cyan-telemetry` | `#06b6d4` | Tráfego de rede, conexões ativas e métricas de SSD. |
| `--amber-warning` | `#fbbf24` | Atenção, calor intermediário e heurísticas moderadas. |
| `--red-critical` | `#f87171` | Falhas, setores críticos e ações destrutivas. |
| `--text-primary` | `#f4f4f5` | Textos principais e valores de destaque. |
| `--text-secondary` | `#cbd5e1` | Rótulos de hardware e legendas. |
| `--text-muted` | `#94a3b8` | Unidades técnicas, timestamps e rodapés. |
| `--text-subtle` | `#8f8e96` | Texto secundário com contraste de 5,0:1. Substitui `#71717a` (3,7:1). |
| `--border-glass` | `rgba(255, 255, 255, 0.07)` | Delimitação sutil de cards e divisórias. |
| `--border-glass-hover` | `rgba(207, 102, 63, 0.4)` | Borda em cobre durante a interação. |

---

## 📐 Grid System de 6 Colunas (Layout Stitch)

O Dashboard usa **CSS Grid de 6 colunas fracionárias** (`grid-template-columns: repeat(6, 1fr)`), distribuindo a telemetria por densidade de informação:

```text
[ Layout do Dashboard v1.4.0 - Telas >= 1440px ]
┌──────────────────────────────── 6 Colunas (repeat(6, 1fr)) ────────────────────────────────┐
│ Linha 1: TELEMETRIA HERO                                                                   │
│ [ 1. Saúde Hero: span 2 ]   │ [ 2. Live Load: span 2 ]    │ [ 3. Rede & Conexão: span 2 ]  │
├─────────────────────────────┴─────────────────────────────┴────────────────────────────────┤
│ Linha 2: OPERACIONAL & RECOMENDAÇÕES                                                       │
│ [ 4. Limpeza Profunda: span 2 ] │ [ 5. Recomendações Sugeridas: span 4 ]                   │
├─────────────────────────────────┴──────────────────────────────────────────────────────────┤
│ Linha 3: HARDWARE & SENSORES                                                               │
│ [ 6. Hardware Detectado & Specs: span 4 ]                 │ [ 7. Sensores Térmicos: span 2]│
│                                                           │ [ 8. Uptime & Bateria: span 2 ]│
├───────────────────────────────────────────────────────────┴────────────────────────────────┤
│ Linha 4: DRILLDOWN DE TELEMETRIA AVANÇADA                                                  │
│ [ 9. Consumo de RAM: span 3 ]               │ [ 10. Discos & Partições: span 3 ]           │
└─────────────────────────────────────────────┴──────────────────────────────────────────────┘
```

### 📱 Adaptação Responsiva por Breakpoints

1. **Monitores amplos (`> 1440px`):** grid completo de 6 colunas.
2. **Notebooks (`<= 1200px`):**
   - Cards Hero (`health-hero-panel`, `live-load-panel`): `span 2`.
   - Cards operacionais e de hardware (`network-hero-panel`, `deepclean-panel`, `recommendations-panel`, `hardware-panel`, `thermals-uptime-col`): `span 4`.
   - Cards de detalhamento (`ram-panel`, `disks-panel`): `span 2`.
3. **Displays compactos (`<= 950px` e `<= 768px`):** coluna única com `span 1`, scroll vertical e `min-width: 0`.
4. **Trilho lateral (`< 1080px`):** a sidebar vira um trilho de 76 px.
5. **Janela mínima:** 760 x 560 px.

---

## 🧩 Componentes de Interface Notáveis

### 1. 🎯 Widget Saúde Hero com Gauge Circular SVG
- Anel SVG (`#healthScoreCircle`) com `stroke-dasharray: 264`, colorido em esmeralda, âmbar ou vermelho.
- Score em `Space Grotesk` (`#healthScoreNumber`) e base `/100` em `JetBrains Mono`.
- Badge de estado (`#healthBadgeStatus`): `● Excelente`, `● Atenção` ou `● Crítico`.
- Sem diagnóstico, o painel mostra "Sem diagnóstico", em vez de um valor fixo.
- Rodapé com `#healthPillText` (`SISTEMA ESTÁVEL` ou `Integridade do Sistema: Estável / Atenção / Crítico`) e botão "Reavaliar" (`#btnRetest`).

### 2. ⚡ Live Load Sensors, 💡 Recomendações, 📋 Copiar Specs & 🧹 Donut
- **Live Load:** gráfico radial ApexCharts (`#radialChart`), amostragem de 1 s e três mini-cards (CPU em cobre com `#valCpuTempBadge`, RAM em esmeralda e SSD em ciano). Os dados são atualizados com `updateSeries` (`ckUpsertChart`), sem recriar o gráfico.
- **Recomendações & Copiar Specs:** cartões com chips de impacto, atalho para a aba Otimização e botão `#btnCopySpecs` (Clipboard API).
- **Grid das 16 rotinas & toasts:** cards `.opt-individual-panel` com spinners e toasts (`.toast-success`, `.toast-warning`). A Otimização tem blur reduzido, para não pesar na renderização.

---

## 🏷️ Selos de Risco & Confirmação

Cada rotina mostra um selo na UI. Os rótulos e ícones vêm de `RISK_LABELS` e `RISK_ICONS`, e a classificação de cada rotina vem de `ROUTINE_RISK`, ambos em `src/renderer/rotinas.js`. A cobertura é completa: `profile`, `restore` e `shield` também têm selo.

| Nível | Rótulo | Ícone | Uso | Confirmação |
| :--- | :--- | :--- | :--- | :--- |
| `safe` | Seguro | 🛡️ | Só leitura ou reparo nativo do Windows. | Não. |
| `caution` | Atenção | ⚠️ | Apaga ou altera algo de baixo impacto ou reversível. | Sim (modal com `confirmText`). |
| `irreversible` | Irreversível | ⛔ | Apaga sem possibilidade de recuperação (`winsxs`, `recyclebin`). | Sim, com aviso explícito. |

- **Modal:** título, mensagem do risco e botão com o nome da ação (`confirm.confirmText`). A confirmação do `profile` é montada no clique, porque depende do perfil escolhido.
- **Estado do app elevado:** os botões das rotinas de perfil ficam desativados quando o CheckUP roda como Administrador.

---

## ♿ Acessibilidade & Movimento (Onda 3)

- **Foco visível:** `:focus-visible` em todos os controles.
- **Teclado:** abas e perfis são controlados pelo teclado (`radiogroup`). Os modais têm focus trap, fecham com Esc e deixam o restante da página `inert`.
- **Movimento:** `prefers-reduced-motion` reduz as animações.
- **Leitura:** fonte mínima de 11 px e texto de leitura em 12 px. O cinza secundário tem 5,0:1.
- **Pendência de contraste:** o cobre `#cf663f` tem 4,31:1 no canto mais claro do fundo. Está em `backlog.md`.

---
**Navegação:** Voltar para a [[Home]] | Ver [[Funcionalidades]] | Ver [[Catálogo de Rotinas]] | Ver [[Arquitetura]] | Ver [[Squad Multi-Agentes]]
