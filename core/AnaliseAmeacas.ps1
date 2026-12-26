# =====================================================================
# CheckUP Windows - Análise de sinais suspeitos (rotina 'analise')
# Segunda opinião própria, independente do antivírus instalado. SÓ LEITURA: não apaga, não encerra
# e não envia nada. Roda sem elevação (lê pastas do usuário) e cada achado diz o motivo.
# Sinal suspeito não é prova de vírus, e nenhum sinal não é prova de PC limpo.
# =====================================================================

# Pastas usadas nas regras. Hashtable para o teste poder trocar por pastas de mentira.
function Get-CheckupAnalysisDirs {
    $sf = [Environment+SpecialFolder]
    $userHome = [Environment]::GetFolderPath($sf::UserProfile)
    $windows = [Environment]::GetFolderPath($sf::Windows)
    $public = $env:PUBLIC
    if (-not $public) { $public = "$([IO.Path]::GetPathRoot($windows))Users\Public" }
    return @{
        windows   = $windows
        temp      = @([IO.Path]::GetTempPath().TrimEnd('\'), "$windows\Temp")
        roaming   = [Environment]::GetFolderPath($sf::ApplicationData)
        local     = [Environment]::GetFolderPath($sf::LocalApplicationData)
        programData = [Environment]::GetFolderPath($sf::CommonApplicationData)
        public    = $public
        downloads = "$userHome\Downloads"
        desktop   = [Environment]::GetFolderPath($sf::DesktopDirectory)
        startup   = @([Environment]::GetFolderPath($sf::Startup), [Environment]::GetFolderPath($sf::CommonStartup))
    }
}

function Test-CheckupUnder([string]$Path, [string]$Dir) {
    if (-not $Path -or -not $Dir) { return $false }
    return $Path.StartsWith($Dir.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)
}

# "temp" | "user" (gravável sem administrador) | "" (Windows, Arquivos de Programas e o resto)
function Get-CheckupPathZone([string]$Path) {
    $d = $script:AnalysisDirs
    foreach ($t in $d.temp) { if (Test-CheckupUnder $Path $t) { return "temp" } }
    # Apps da Loja: o pacote inteiro é assinado, mas o arquivo sozinho aparece como "não assinado"
    if ($Path -match '\\WindowsApps\\') { return "" }
    foreach ($u in @($d.roaming, $d.local, $d.programData, $d.public, $d.downloads, $d.desktop)) { if (Test-CheckupUnder $Path $u) { return "user" } }
    return ""
}

function Add-CheckupFinding {
    param([string]$Level, [string]$Area, [string]$Title, [string]$Reason, [string]$Target)
    if ($Target.Length -gt 400) { $Target = $Target.Substring(0, 400) }
    $key = ("$Area|$Title|$Target").ToLowerInvariant()
    if ($script:FindingKeys.Contains($key)) { return }
    [void]$script:FindingKeys.Add($key)
    [void]$script:Findings.Add([ordered]@{ level = $Level; area = $Area; title = $Title; reason = $Reason; target = $Target })
}

# "ok" | "none" (sem assinatura) | "bad" (alterado depois de assinado) | "unknown" (não deu para ler)
function Get-CheckupSignatureState([string]$Path) {
    $k = $Path.ToLowerInvariant()
    if ($script:SignatureCache.ContainsKey($k)) { return $script:SignatureCache[$k] }
    $state = "unknown"
    try {
        switch ([string](Get-AuthenticodeSignature -LiteralPath $Path -ErrorAction Stop).Status) {
            "Valid" { $state = "ok" }
            "HashMismatch" { $state = "bad" }
            "NotSigned" { $state = "none" }
            "NotTrusted" { $state = "none" }
        }
    } catch {}
    $script:SignatureCache[$k] = $state
    return $state
}

$script:SystemProcessNames = @("svchost.exe", "lsass.exe", "csrss.exe", "winlogon.exe", "services.exe", "smss.exe", "wininit.exe",
    "explorer.exe", "dwm.exe", "taskhostw.exe", "conhost.exe", "spoolsv.exe", "sihost.exe", "ctfmon.exe", "dllhost.exe", "runtimebroker.exe")

# Regras de um programa que está rodando ou que abre sozinho. Devolve $true se achou algo.
function Test-CheckupProgram {
    param([string]$Path, [string]$Area, [string]$Origin, [bool]$AutoStart)
    if (-not $Path) { return $false }
    # O Windows às vezes devolve \\?\C:\... ou \??\C:\...: sem o prefixo, as pastas são reconhecidas
    $Path = $Path -replace '^\\(\\|\?)\?\\(?=[A-Za-z]:\\)', ''
    # O Defender já conhece: não reabre o arquivo (leria de novo e geraria outro alerta)
    if ($script:KnownDetections.Contains($Path.ToLowerInvariant())) { return $false }
    $name = ($Path -split '\\')[-1].ToLowerInvariant()
    if ($script:SystemProcessNames -contains $name -and -not (Test-CheckupUnder $Path $script:AnalysisDirs.windows)) {
        Add-CheckupFinding "alto" $Area "Programa com nome de componente do Windows fora da pasta do Windows" "$Origin. O '$name' verdadeiro fica na pasta do Windows." $Path
        return $true
    }
    $zone = Get-CheckupPathZone $Path
    if (-not $zone -or -not (Test-CheckupFileExists $Path)) { return $false }
    if ($name -notmatch '\.(exe|dll|scr|com|pif|cpl|sys)$') { return $false }
    $sig = Get-CheckupSignatureState $Path
    if ($sig -eq "bad") {
        Add-CheckupFinding "alto" $Area "Programa alterado depois de assinado" "$Origin. O conteúdo não bate com a assinatura do fabricante." $Path
        return $true
    }
    if ($sig -ne "none") { return $false }
    if ($zone -eq "temp") {
        Add-CheckupFinding $(if ($AutoStart) { "alto" } else { "medio" }) $Area "Programa sem assinatura na pasta temporária" "$Origin. Programas instalados não costumam ficar em pasta temporária." $Path
    } else {
        Add-CheckupFinding "medio" $Area "Programa sem assinatura em pasta comum" "$Origin. Programas pequenos ou caseiros podem ser assim; confira se você reconhece." $Path
    }
    return $true
}

function Test-CheckupFileExists([string]$Path) {
    try { return [IO.File]::Exists($Path) } catch { return $false }
}

# Motivo pelo qual uma linha de comando é suspeita ("" = nenhum)
function Get-CheckupCommandReason([string]$Command, [bool]$AutoStart) {
    if (-not $Command) { return "" }
    $text = $Command
    $encoded = [regex]::Match($Command, '(?i)powershell.*?\s-e[a-z]*\s+"?([A-Za-z0-9+/=]{40,})')
    if ($encoded.Success) {
        try { $text += " " + [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($encoded.Groups[1].Value)) } catch {}
    }
    if ($text -match '(?i)\bmshta(\.exe)?"?\s+.*(https?:|javascript:|vbscript:)') { return "Usa o mshta para rodar código da internet ou embutido." }
    if ($text -match '(?i)\bregsvr32(\.exe)?"?\s.*https?:') { return "Usa o regsvr32 para rodar código da internet." }
    if ($text -match '(?i)\brundll32(\.exe)?"?\s+.*(javascript:|https?:)') { return "Usa o rundll32 para rodar código da internet ou embutido." }
    if ($text -match '(?i)powershell' -and $text -match '(?i)https?://' -and $text -match '(?i)(download(string|file|data)|invoke-webrequest|invoke-restmethod|\biwr\b|\birm\b)' -and $text -match '(?i)(\biex\b|invoke-expression|start-process)') { return "Baixa um programa ou código da internet e executa." }
    if ($text -match '(?i)\b[wc]script(\.exe)?"?\s') {
        foreach ($p in (Get-CheckupCommandPaths $text)) { if ((Get-CheckupPathZone $p) -and $p -match '(?i)\.(vbs|vbe|js|jse|wsf)$') { return "Roda um script guardado em pasta comum ou temporária." } }
    }
    if ($AutoStart -and $encoded.Success) { return "Abre sozinho com um comando escondido em código (Base64)." }
    return ""
}

# Caminhos completos de arquivos executáveis citados em uma linha de comando
function Get-CheckupCommandPaths([string]$Command) {
    if (-not $Command) { return @() }
    $c = [Environment]::ExpandEnvironmentVariables($Command) -replace '^\\\?\?\\', '' -replace '(?i)^\\SystemRoot\\', "$($script:AnalysisDirs.windows)\"
    return @([regex]::Matches($c, '(?i)[a-z]:\\[^"<>|*?,;]*?\.(exe|dll|scr|com|pif|cpl|bat|cmd|ps1|vbs|vbe|js|jse|wsf|hta)(?=$|["\s,;])') | ForEach-Object { $_.Value })
}

function Test-CheckupAutoStart {
    param([string]$Command, [string]$Area, [string]$Origin)
    $why = Get-CheckupCommandReason $Command $true
    if ($why) { Add-CheckupFinding "alto" $Area "Comando suspeito que abre sozinho" "$Origin. $why" $Command; return }
    foreach ($p in (Get-CheckupCommandPaths $Command)) { [void](Test-CheckupProgram -Path $p -Area $Area -Origin $Origin -AutoStart $true) }
}

# ---- áreas ----
function Invoke-CheckupProcessCheck {
    $procs = @(Get-CimInstance Win32_Process -ErrorAction Stop)
    # O próprio CheckUP (janela, esta rotina e os PowerShell que ele abre) não entra na análise
    $byId = @{}; foreach ($p in $procs) { $byId[[int]$p.ProcessId] = $p }
    $own = New-Object 'System.Collections.Generic.HashSet[int]'
    $id = $PID
    for ($i = 0; $i -lt 6 -and $byId.ContainsKey($id) -and $own.Add($id); $i++) {
        $parent = [int]$byId[$id].ParentProcessId
        if (-not $byId.ContainsKey($parent) -or [string]$byId[$parent].Name -notmatch '^(checkup.*|electron|powershell)\.exe$') { break }
        $id = $parent
    }
    foreach ($p in $procs) {
        if ($own.Contains([int]$p.ProcessId) -or $own.Contains([int]$p.ParentProcessId)) { continue }
        $origin = "Está aberto agora ($($p.Name))"
        [void](Test-CheckupProgram -Path ([string]$p.ExecutablePath) -Area "Programas abertos" -Origin $origin -AutoStart $false)
        $why = Get-CheckupCommandReason ([string]$p.CommandLine) $false
        if ($why) { Add-CheckupFinding "alto" "Programas abertos" "Comando suspeito em execução" "$origin. $why" ([string]$p.CommandLine) }
    }
}

function Invoke-CheckupStartupCheck {
    $area = "Inicialização"
    foreach ($root in @("HKCU:\Software", "HKLM:\Software", "HKLM:\Software\WOW6432Node")) {
        foreach ($leaf in @("Run", "RunOnce")) {
            $key = Get-Item -LiteralPath "$root\Microsoft\Windows\CurrentVersion\$leaf" -ErrorAction SilentlyContinue
            if (-not $key) { continue }
            foreach ($n in $key.GetValueNames()) { Test-CheckupAutoStart ([string]$key.GetValue($n)) $area "Abre com o Windows ('$n')" }
        }
    }
    $shell = New-Object -ComObject WScript.Shell
    foreach ($dir in $script:AnalysisDirs.startup) {
        if (-not $dir -or -not [IO.Directory]::Exists($dir)) { continue }
        foreach ($f in [IO.Directory]::GetFiles($dir)) {
            $origin = "Está na pasta Inicializar"
            if ($f -match '(?i)\.lnk$') {
                $lnk = $shell.CreateShortcut($f)
                Test-CheckupAutoStart "`"$($lnk.TargetPath)`" $($lnk.Arguments)" $area $origin
            } elseif ($f -match '(?i)\.(vbs|vbe|js|jse|wsf|hta|ps1|bat|cmd|scr|pif|com)$') {
                Add-CheckupFinding "medio" $area "Script que abre com o Windows" "$origin. Confira se foi você ou um programa conhecido que o colocou." $f
            } else { [void](Test-CheckupProgram -Path $f -Area $area -Origin $origin -AutoStart $true) }
        }
    }
    $wl = Get-ItemProperty -LiteralPath "HKLM:\Software\Microsoft\Windows NT\CurrentVersion\Winlogon" -ErrorAction Stop
    if ($wl.Shell -and $wl.Shell.Trim() -ne "explorer.exe") { Add-CheckupFinding "alto" $area "Tela de entrada do Windows alterada" "O Windows abre outro programa junto ou no lugar do Explorer." ([string]$wl.Shell) }
    if ($wl.Userinit -and $wl.Userinit.Trim().TrimEnd(',') -notmatch '^(?i)([a-z]:\\windows\\system32\\)?userinit\.exe$') { Add-CheckupFinding "alto" $area "Entrada do usuário no Windows alterada" "Há outro programa junto do userinit." ([string]$wl.Userinit) }
    foreach ($k in @(Get-ChildItem -LiteralPath "HKLM:\Software\Microsoft\Windows NT\CurrentVersion\Image File Execution Options" -ErrorAction SilentlyContinue)) {
        $dbg = [string]$k.GetValue("Debugger")
        if (-not $dbg) { continue }
        $level = if ($k.PSChildName -match '^(?i)(sethc|utilman|osk|narrator|magnify|displayswitch|atbroker)\.exe$') { "alto" } else { "medio" }
        Add-CheckupFinding $level $area "Programa trocado por outro ao abrir" "Quando '$($k.PSChildName)' abre, o Windows roda este comando no lugar." $dbg
    }
}

function Invoke-CheckupTaskCheck {
    foreach ($t in @(Get-ScheduledTask -ErrorAction Stop)) {
        if ([string]$t.State -eq "Disabled") { continue }
        foreach ($a in @($t.Actions)) {
            if (-not $a -or -not $a.Execute) { continue }
            Test-CheckupAutoStart "$($a.Execute) $($a.Arguments)" "Tarefas agendadas" "Tarefa '$($t.TaskPath)$($t.TaskName)'"
        }
    }
}

function Invoke-CheckupServiceCheck {
    foreach ($s in @(Get-CimInstance Win32_Service -ErrorAction Stop)) {
        if ($s.StartMode -eq "Disabled") { continue }
        Test-CheckupAutoStart ([string]$s.PathName) "Serviços" "Serviço '$($s.DisplayName)'"
    }
}

function Invoke-CheckupNetworkCheck {
    $area = "Rede"
    $hosts = "$($script:AnalysisDirs.windows)\System32\drivers\etc\hosts"
    foreach ($line in [IO.File]::ReadAllLines($hosts)) {
        $parts = @(($line -replace '#.*$', '').Trim() -split '\s+')
        if ($parts.Count -lt 2) { continue }
        $local = $parts[0] -match '^(127\.|0\.0\.0\.0$|::1?$)'
        foreach ($h in ($parts | Select-Object -Skip 1)) {
            $protected = $h -match '(?i)(^|\.)(microsoft|windowsupdate|windows|kaspersky|avast|avg|bitdefender|eset|malwarebytes|norton|mcafee|virustotal)\.com$'
            if ($protected) { Add-CheckupFinding "alto" $area "Site de segurança bloqueado ou desviado" "O arquivo hosts muda o endereço de '$h'. Isso pode impedir atualizações e antivírus." $line.Trim() }
            elseif (-not $local -and $parts[0] -notmatch '^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|fe80:|fd)') { Add-CheckupFinding "medio" $area "Site desviado para outro endereço" "O arquivo hosts manda '$h' para $($parts[0])." $line.Trim() }
        }
    }
    $net = Get-ItemProperty -LiteralPath "HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings" -ErrorAction Stop
    if ($net.ProxyEnable -eq 1 -and $net.ProxyServer) { Add-CheckupFinding "medio" $area "Navegação passa por um proxy" "Se você não configurou isso, alguém pode ver ou mudar o que você acessa." ([string]$net.ProxyServer) }
    if ($net.AutoConfigURL) { Add-CheckupFinding "medio" $area "Navegação usa um script de proxy" "Se você não configurou isso, alguém pode ver ou mudar o que você acessa." ([string]$net.AutoConfigURL) }
}

# Nome e conteúdo que enganam. Lê só os 2 primeiros bytes, e só de tipos que não deveriam ser programa.
function Test-CheckupFileDisguise([IO.FileInfo]$File) {
    $area = "Arquivos"
    $n = $File.Name
    if ($n.Contains([string][char]0x202E)) { Add-CheckupFinding "alto" $area "Nome de arquivo invertido" "Usa um caractere invisível que esconde a extensão verdadeira." $File.FullName; return }
    if ($n -match '(?i)\.(pdf|docx?|xlsx?|pptx?|jpe?g|png|gif|txt|mp3|mp4|avi|mkv)\s*\.(exe|scr|com|pif|bat|cmd|js|jse|vbs|vbe|wsf|hta|ps1)$') { Add-CheckupFinding "alto" $area "Programa disfarçado de documento" "O nome tem duas extensões; a última é a de um programa." $File.FullName; return }
    if ($n -match '(?i)\.(scr|pif)$') { Add-CheckupFinding "medio" $area "Tipo de programa muito usado por vírus" "Arquivos .scr e .pif são programas, e quase ninguém os distribui assim." $File.FullName; return }
    if ($n -notmatch '(?i)\.(pdf|docx?|xlsx?|pptx?|jpe?g|png|gif|txt|mp3|mp4|avi|mkv)$' -or $File.Length -lt 2) { return }
    # Arquivo só na nuvem (OneDrive): ler baixaria o conteúdo. 0x1000 offline, 0x40000 e 0x400000 recall
    if (([int]$File.Attributes -band 0x441000) -ne 0) { return }
    $fs = $null
    try {
        $fs = New-Object IO.FileStream($File.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, ([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
        if ($fs.ReadByte() -eq 0x4D -and $fs.ReadByte() -eq 0x5A) { Add-CheckupFinding "alto" $area "Programa disfarçado de documento" "A extensão é de documento ou mídia, mas o conteúdo é de um programa." $File.FullName }
    } catch { $script:FilesUnread++ } finally { if ($fs) { $fs.Dispose() } }
}

function Invoke-CheckupFileCheck {
    param([int]$MaxFiles = 30000, [int]$MaxSeconds = 120, [int]$MaxDepth = 4)
    $d = $script:AnalysisDirs
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $queue = New-Object System.Collections.Queue
    foreach ($r in (@($d.downloads, $d.desktop, $d.public) + $d.startup + @($d.roaming) + $d.temp[0])) { if ($r) { $queue.Enqueue(@($r, 0)) } }
    $seen = New-Object 'System.Collections.Generic.HashSet[string]'
    while ($queue.Count) {
        $item = $queue.Dequeue()
        if (-not $seen.Add($item[0].ToLowerInvariant())) { continue }
        $dir = New-Object IO.DirectoryInfo($item[0])
        if (-not $dir.Exists) { continue }
        # Nunca segue atalho de pasta (junction/symlink)
        if (($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -and $item[1] -gt 0) { continue }
        try { $entries = $dir.GetFileSystemInfos() } catch { $script:FilesUnread++; continue }
        foreach ($e in $entries) {
            if ($script:FilesSeen -ge $MaxFiles -or $clock.Elapsed.TotalSeconds -ge $MaxSeconds) { $script:FilesTruncated = $true; return }
            if ($e -is [IO.DirectoryInfo]) { if ($item[1] -lt $MaxDepth) { $queue.Enqueue(@($e.FullName, ($item[1] + 1))) }; continue }
            $script:FilesSeen++
            if ($script:KnownDetections.Contains($e.FullName.ToLowerInvariant())) { continue }
            Test-CheckupFileDisguise $e
        }
    }
}

function Get-CheckupKnownDetections {
    $set = New-Object 'System.Collections.Generic.HashSet[string]'
    try {
        foreach ($d in @(Get-MpThreatDetection -ErrorAction Stop)) {
            foreach ($r in @($d.Resources)) { if ($r) { [void]$set.Add((([string]$r) -replace '^[a-z]+:_', '').ToLowerInvariant()) } }
        }
    } catch {}
    return , $set
}

function Invoke-CheckupThreatAnalysis {
    $script:AnalysisDirs = Get-CheckupAnalysisDirs
    $script:Findings = New-Object System.Collections.ArrayList
    $script:FindingKeys = New-Object 'System.Collections.Generic.HashSet[string]'
    $script:SignatureCache = @{}
    $script:FilesSeen = 0; $script:FilesUnread = 0; $script:FilesTruncated = $false
    $script:KnownDetections = Get-CheckupKnownDetections
    $areas = @(
        @("Programas abertos", { Invoke-CheckupProcessCheck }), @("Inicialização", { Invoke-CheckupStartupCheck }),
        @("Tarefas agendadas", { Invoke-CheckupTaskCheck }), @("Serviços", { Invoke-CheckupServiceCheck }),
        @("Rede", { Invoke-CheckupNetworkCheck }), @("Arquivos", { Invoke-CheckupFileCheck })
    )
    $failed = @()
    for ($i = 0; $i -lt $areas.Count; $i++) {
        Write-RoutineLog "running" "Analisando: $($areas[$i][0].ToLowerInvariant())..." (10 + 15 * $i) -processId $PID
        # Área que falha é dita na tela: nunca conta como "nada encontrado"
        try { & $areas[$i][1] | Out-Null } catch { $failed += $areas[$i][0] }
    }
    $high = @($script:Findings | Where-Object { $_.level -eq "alto" })
    $list = @($high) + @($script:Findings | Where-Object { $_.level -ne "alto" })
    $extra = @{ findings = @($list | Select-Object -First 200); findingsTotal = $list.Count; highCount = $high.Count
        failedAreas = @($failed); filesSeen = $script:FilesSeen; filesUnread = $script:FilesUnread; filesTruncated = $script:FilesTruncated }
    if ($failed.Count -eq $areas.Count) {
        Write-RoutineLog "error" "Não foi possível analisar nenhuma área do PC." 100 -exitCode 1 -extra $extra
        return 1
    }
    $msg = if ($list.Count -eq 0) { "Nenhum sinal suspeito nas áreas analisadas." } else { "$($list.Count) sinal(is) para conferir, $($high.Count) de risco alto." }
    if ($failed.Count) { $msg += " Não foi possível analisar: $($failed -join ', ')." }
    if ($script:FilesTruncated) { $msg += " A busca em arquivos parou no limite e não viu todas as pastas." }
    $status = if ($failed.Count) { "partial" } elseif ($list.Count) { "warning" } else { "done" }
    Write-RoutineLog $status $msg 100 -itemsAffected $list.Count -extra $extra
    return 0
}
