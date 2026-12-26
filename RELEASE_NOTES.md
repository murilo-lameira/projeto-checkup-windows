# 🛡️ CheckUP Windows 1.4.0 - Segurança, Lote de Rotinas & Design Acessível

> **Status:** concluída, pendente de distribuição até o checklist manual com UAC de `backlog.md` ser executado. Versão `package.json`: **1.4.0**.  
> **Target OS:** Windows 10 e Windows 11 (64-bit).  
> **Build:** instalador NSIS per-machine (`CheckUP Windows Setup 1.4.0.exe`) e portátil (`CheckUP Windows 1.4.0.exe`).

## 🌟 Destaques da 1.4.0
A 1.4.0 fecha o backlog de desenvolvimento. O CheckUP deixa de mexer em pastas do usuário com privilégio de Administrador, passa a pedir confirmação antes de qualquer ação irreversível e fica mais honesto sobre o resultado de cada rotina.

### 🔐 Segurança e elevação
- **Limpeza de perfil sem Administrador:** temporários do usuário, caches de navegadores, Explorer, miniaturas, nuvem, duplicados, bateria e lixeira rodam sem UAC. Com o app aberto como Administrador, esses botões ficam desativados (exit 6).
- **Pasta de status protegida:** rotinas elevadas gravam o status numa pasta criada por elas mesmas, só com acesso de Administradores, SYSTEM e leitura do seu usuário. A pasta é apagada no fim.
- **Core com cadeia de confiança:** o build grava o SHA-256 dos scripts PowerShell. Antes de uma rotina elevada, o app confere os hashes; um core adulterado é recusado (exit 42).
- **Renderer isolado:** `contextIsolation`, `sandbox` e `nodeIntegration` desligado. O renderer conversa com o processo principal só por `window.checkupAPI`, com canais fixos e validação estrita.
- **Agendamento seguro:** a tarefa mensal `CheckUP_Windows_Mensal` fica em `C:\ProgramData\CheckUP`, com caminhos absolutos. Os `.bat` antigos foram desativados.
- **Desinstalação e exportação:** com o app elevado, a desinstalação de programas do HKCU e a exportação de relatórios para o perfil são bloqueadas, com mensagem explicando o motivo.
- **Encerrar processo:** confere nome, hora de criação e proteção PPL pelo mesmo handle, e tem denylist com Microsoft Defender e antivírus comuns.

### 🧹 Limpeza e registro
- **Limpador de registro com prévia:** a varredura é só leitura. Você aprova os itens e só eles são alterados. Há versão para HKLM (com UAC) e para HKCU (sem UAC).
- **Backup antes de remover:** o `.reg` é salvo com verificação SHA-256. HKLM em `%ProgramData%\CheckUP\Backups\Registry`; HKCU em `%LOCALAPPDATA%\CheckUP\Backups\RegistryUser`. Restaurar lê só essas pastas.
- **Duplicados seguros:** só em `Downloads`. A prévia mostra os grupos, você aprova e os arquivos vão para a Lixeira. A cópia mantida não pode ser aprovada.
- **Limpeza mais segura:** não segue junctions, preserva `*checkup*`, não mexe no cache do OneDrive nem do Office.

### ⚡ Lote, status e desempenho
- **Lote de rotinas:** várias rotinas em sequência, com um único UAC, progresso real e cancelamento (exit 8). Cancelar duas vezes não gera erro.
- **Status honesto:** cada rotina termina como `done`, `partial` ou `error`. Antivírus e Core Isolation são lidos de verdade. A saúde mostra "Sem diagnóstico" quando não há dados, no lugar do valor fixo.
- **Economia medida:** o ganho aparece pelo espaço livre antes e depois da rotina.
- **Desempenho:** a abertura passa de 6 para 3 processos PowerShell. Clicar na Otimização não abre processos. Com a janela minimizada, a telemetria não consome processos.
- **Manutenção geral e tarefa mensal:** usam o lote `temp:system,sfc,dism,trim`.
- **Flush de DNS sem administrador:** `dns -Modo flush` limpa o cache sem UAC, com `Clear-DnsClientCache` (o `ipconfig /flushdns` pede elevação em builds recentes do Windows 11).
- **Tela de progresso da manutenção:** cada etapa mostra resultado, motivo e tempo assim que termina. O painel "Agora" indica se o processo continua ativo.
- **Correção nas rotinas elevadas:** SFC, DISM, TRIM e temporários do sistema falhavam com exit 43 no primeiro build da 1.4.0. Se você instalou esse build, gere e instale o atual.

### 🖥️ Interface e acessibilidade
- **Navegação por teclado:** foco visível, abas e perfis por teclado, modais com foco preso, Esc para fechar e `prefers-reduced-motion`.
- **Legibilidade:** fonte mínima de 11 px, texto de leitura em 12 px e cinza secundário com contraste 5,0:1.
- **Design system:** cores em tokens únicos, fontes e ícones locais (sem Google Fonts) e sidebar em trilho abaixo de 1080 px.
- **Selos de risco** agora cobrem também `profile`, `restore` e `shield`.

### ⚙️ Build e qualidade
- `npm run verify:package` reprova o pacote se trouxer dados pessoais, arquivos internos ou fuses do Electron fora do padrão.
- Novos testes: `npm run test:core`, `npm run test:main`, `scripts/test-static-coherence.js` e `scripts/smoke-electron.js`.
- Pacote só com `main.js`, `package.json` e `src/**`, mais `core/**` como recurso extra.
- Scripts `core/*.ps1` seguem UTF-8 com BOM e CRLF, necessário para o PowerShell 5.1.

## ⚠️ Atenção ao atualizar
- **Tarefa antiga:** se você criou a tarefa `ProjetoCheckUP_Automatico`, remova-a. A UI avisa. A nova tarefa é `CheckUP_Windows_Mensal`.
- **Executáveis antigos:** os `.exe` 1.2.x e 1.3.0 empacotavam dados pessoais (histórico com nome do PC e uso de CPU e RAM), o cofre Obsidian, `.agents/` e `.vscode/`. **Não redistribua** esses arquivos; use a 1.4.0.
- **Versão portátil:** "Relançar como Administrador" fica desativado. Para elevar, use o instalador.
- **Com app como Administrador:** relatórios, desinstalação de programas do HKCU e rotinas de perfil ficam indisponíveis, com a mensagem correspondente. Os logs de diagnóstico ficam só na memória.

## 🧪 Antes de distribuir
O checklist manual com UAC (instalação, lote com UAC negado, cancelamento, backup e restauração de registro, duplicados com arquivos de teste, acessibilidade e conta com acento) está em `backlog.md`, seção "Checklist manual com UAC". Ele ainda não foi executado.

## 🔓 Limitações conhecidas
- Logs do app elevado ficam só em memória, e o histórico do perfil não aparece com o app elevado.
- Usuários do Entra ID (`S-1-12-*`) são recusados na pasta de status elevada.
- A versão portátil não protege contra malware do mesmo usuário que altere o app antes de abrir; o instalador per-machine fecha esse risco.
- O texto em cobre `#cf663f` tem contraste de 4,31:1 no canto mais claro do fundo.

---
➡️ **Continuação:** [[RELEASE_NOTES - Parte 2]] (versão 1.3.0 e anteriores)
