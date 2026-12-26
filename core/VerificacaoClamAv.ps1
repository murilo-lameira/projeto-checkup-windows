# =====================================================================
# CheckUP Windows - Segundo antivírus: motor ClamAV (rotina 'clamav')
# Única exceção à regra de zero executáveis de terceiros, aprovada pelo dono do projeto.
# O ClamAV não acompanha o CheckUP: o Winget baixa do fornecedor e confere o hash. Só verifica e
# avisa: não apaga nem move arquivos, não fica ligado e só ocupa memória durante a verificação.
# Sem elevação; o que o Windows não deixa ler é contado e dito na tela.
# =====================================================================
$script:ClamPackageId = "Cisco.ClamAV"
$script:ClamMaxDbAgeHours = 24
$script:ClamMinFreeMemoryMB = 2048
$script:ClamMaxFileMB = 400

function Get-CheckupClamPaths {
    $sf = [Environment+SpecialFolder]
    $root = Join-Path ([Environment]::GetFolderPath($sf::LocalApplicationData)) "CheckUP\clamav"
    $install = "$([Environment]::GetFolderPath($sf::ProgramFiles))\ClamAV"
    return @{
        root = $root; db = (Join-Path $root "db"); tmp = (Join-Path $root "tmp"); stamp = (Join-Path $root "atualizado.txt"); conf = (Join-Path $root "freshclam.conf")
        scanner = (Join-Path $install "clamscan.exe"); updater = (Join-Path $install "freshclam.exe"); certs = (Join-Path $install "certs")
    }
}

function Initialize-CheckupClamDirs {
    foreach ($d in @($script:Clam.db, $script:Clam.tmp)) { $null = [IO.Directory]::CreateDirectory($d) }
    # Uma verificação morta no meio pode deixar arquivos descompactados (até vírus) aqui
    Clear-CheckupDirectorySafe -LiteralPath $script:Clam.tmp | Out-Null
}

# "" = pode usar; senão, o motivo. Só roda o que está em Arquivos de Programas com assinatura válida.
function Get-CheckupClamProblem {
    foreach ($exe in @($script:Clam.scanner, $script:Clam.updater)) {
        if (-not [IO.File]::Exists($exe)) { return "O ClamAV não está instalado." }
        if ([string](Get-AuthenticodeSignature -LiteralPath $exe).Status -ne "Valid") { return "A assinatura digital do ClamAV não foi confirmada. Por segurança, ele não foi aberto. Desinstale e instale de novo." }
    }
    return ""
}

function Format-CheckupClamArg([string]$Value) {
    # Barra invertida antes da aspa final escaparia a aspa ("C:\")
    return '"' + ($Value -replace '(\\+)$', '$1$1') + '"'
}

# Expressão que casa a pasta e tudo dentro dela, com qualquer separador
function Get-CheckupClamDirRegex([string]$Dir) {
    $parts = @($Dir -split '[\\/]+' | ForEach-Object { $_ -replace '([.^$|?*+()\[\]{}])', '\$1' })
    return '^' + (($parts -join '[\\/]+') -replace '(\[\\\\/\]\+)$', '') + '([\\/]|$)'
}

function Test-CheckupClamCancel {
    if (-not $script:StatusFileFull) { return $false }
    return [IO.File]::Exists((Join-Path ([IO.Path]::GetDirectoryName($script:StatusFileFull)) "cancel\cancel.flag"))
}

# O programa pode escrever em UTF-8 ou na página de código do Windows
function Read-CheckupClamOutput([string]$Path) {
    if (-not [IO.File]::Exists($Path)) { return @() }
    $bytes = [IO.File]::ReadAllBytes($Path)
    try { $text = (New-Object Text.UTF8Encoding($false, $true)).GetString($bytes) } catch { $text = [Text.Encoding]::Default.GetString($bytes) }
    return @($text -split '\r?\n' | Where-Object { $_ })
}

# Roda clamscan/freshclam com a saída em arquivo. Cancelar encerra só o processo aberto aqui.
function Invoke-CheckupClamTool {
    param([string]$Exe, [string[]]$Arguments, [string]$Message, [int]$Percent)
    $out = Join-Path $script:Clam.root "saida.txt"
    $err = Join-Path $script:Clam.root "erros.txt"
    $env:TEMP = $script:Clam.tmp; $env:TMP = $script:Clam.tmp
    Write-RoutineLog "running" $Message $Percent -processId $PID
    $proc = Start-Process -FilePath $Exe -ArgumentList $Arguments -PassThru -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err -ErrorAction Stop
    $null = $proc.Handle
    try { $proc.PriorityClass = [Diagnostics.ProcessPriorityClass]::BelowNormal } catch {}
    $cancelled = $false
    while (-not $proc.WaitForExit(500)) {
        if (-not $cancelled -and (Test-CheckupClamCancel)) {
            $cancelled = $true
            try { $proc.Kill() } catch {}
        }
    }
    $proc.WaitForExit()
    $code = if ($null -eq $proc.ExitCode) { -1 } else { [int]$proc.ExitCode }
    return @{ code = $code; cancelled = $cancelled; lines = @(Read-CheckupClamOutput $out); errors = @(Read-CheckupClamOutput $err) }
}

function Test-CheckupClamDb {
    foreach ($n in @("main", "daily")) {
        if (-not ([IO.File]::Exists((Join-Path $script:Clam.db "$n.cvd")) -or [IO.File]::Exists((Join-Path $script:Clam.db "$n.cld")))) { return $false }
    }
    return $true
}

function Get-CheckupClamCertArgs {
    if ([IO.Directory]::Exists($script:Clam.certs)) { return @("--cvdcertsdir=$(Format-CheckupClamArg $script:Clam.certs)") }
    return @()
}

# O freshclam confere a assinatura da base antes de aceitá-la. Devolve @{ ok; cancelled; detail }.
function Update-CheckupClamDb([int]$Percent) {
    [IO.File]::WriteAllText($script:Clam.conf, "DatabaseMirror database.clamav.net`r`n", [Text.Encoding]::ASCII)
    $list = @("--config-file=$(Format-CheckupClamArg $script:Clam.conf)", "--datadir=$(Format-CheckupClamArg $script:Clam.db)", "--stdout") + @(Get-CheckupClamCertArgs)
    $r = Invoke-CheckupClamTool -Exe $script:Clam.updater -Arguments $list -Message "Baixando a lista de vírus do ClamAV..." -Percent $Percent
    if ($r.cancelled) { return @{ ok = $false; cancelled = $true; detail = "" } }
    if ($r.code -eq 0 -and (Test-CheckupClamDb)) {
        [IO.File]::WriteAllText($script:Clam.stamp, [DateTime]::UtcNow.ToString("o"), [Text.Encoding]::ASCII)
        return @{ ok = $true; cancelled = $false; detail = "" }
    }
    $why = @(@($r.lines) + @($r.errors) | Where-Object { $_ -match '^ERROR: ' } | Select-Object -Last 1)
    $detail = if ($why.Count) { ([string]$why[0]) -replace '^ERROR: ', '' } else { "código $($r.code)" }
    return @{ ok = $false; cancelled = $false; detail = $detail }
}

function Get-CheckupClamDbAgeHours {
    if (-not (Test-CheckupClamDb) -or -not [IO.File]::Exists($script:Clam.stamp)) { return [double]::MaxValue }
    return ([DateTime]::UtcNow - [IO.File]::GetLastWriteTimeUtc($script:Clam.stamp)).TotalHours
}

function Test-CheckupClamUnder([string]$Path, [string]$Dir) {
    return [bool]($Path -match ('(?i)' + (Get-CheckupClamDirRegex $Dir)))
}

# Pastas que ficam de fora: ler o OneDrive baixaria da nuvem; a base do ClamAV imita vírus
function Get-CheckupClamExcludedDirs {
    return @(@($env:OneDrive, $env:OneDriveConsumer, $env:OneDriveCommercial, $script:Clam.root) | Where-Object { $_ } | Select-Object -Unique)
}

function Get-CheckupClamRoots([string]$Acao) {
    if ($Acao -eq "completa") {
        # Só NTFS/ReFS: discos virtuais de nuvem (Google Drive) aparecem como FAT32 fixo
        return @([IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq "Fixed" -and $_.IsReady -and $_.DriveFormat -match '^(NTFS|ReFS)$' } | ForEach-Object { $_.RootDirectory.FullName })
    }
    $sf = [Environment+SpecialFolder]
    return @(
        (Join-Path ([Environment]::GetFolderPath($sf::UserProfile)) "Downloads"), [Environment]::GetFolderPath($sf::DesktopDirectory), [Environment]::GetFolderPath($sf::MyDocuments),
        [Environment]::GetFolderPath($sf::ApplicationData), [Environment]::GetFolderPath($sf::CommonStartup), $env:PUBLIC, $script:ClamUserTemp
    )
}

# Tira pastas vazias, inexistentes, excluídas e as que já estão dentro de outra
function Select-CheckupClamRoots([string[]]$Roots, [string[]]$Excluded) {
    $ok = @($Roots | Where-Object { $_ -and [IO.Directory]::Exists($_) } | Select-Object -Unique | Where-Object { $r = $_; @($Excluded | Where-Object { Test-CheckupClamUnder $r $_ }).Count -eq 0 })
    return @($ok | Where-Object { $r = $_; @($ok | Where-Object { $_ -ne $r -and (Test-CheckupClamUnder $r $_) }).Count -eq 0 })
}

# Lê a saída do clamscan. complete = $false: sem o resumo final não dá para afirmar nada.
function ConvertFrom-CheckupClamScan([string[]]$Lines) {
    $found = New-Object System.Collections.ArrayList
    $large = 0; $unreadLines = 0; $errors = 0; $files = 0; $signatures = 0; $complete = $false
    foreach ($l in $Lines) {
        if ($l -match '^(?<p>.+): (?<n>\S+) FOUND$') {
            if ($Matches.n -like "Heuristics.Limits.Exceeded*") { $large++ }
            else { [void]$found.Add([ordered]@{ name = ($Matches.n -replace '\.UNOFFICIAL$', ''); path = $Matches.p }) }
        } elseif ($l -match '^Known viruses: (\d+)') { $signatures = [long]$Matches[1] }
        elseif ($l -match '^Scanned files: (\d+)') { $files = [long]$Matches[1]; $complete = $true }
        elseif ($l -match '^Total errors: (\d+)') { $errors = [long]$Matches[1] }
        elseif ($l -match "(?i)(can't (access|open|read)|access (is )?denied|permission denied| ERROR$)") { $unreadLines++ }
    }
    return @{ found = $found; large = $large; unread = [math]::Max($unreadLines, $errors - $large); files = $files; signatures = $signatures; complete = $complete }
}

function Invoke-CheckupClamScan([string]$Acao) {
    $label = if ($Acao -eq "completa") { "Verificação completa do ClamAV" } else { "Verificação rápida do ClamAV" }
    $os = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue
    if ($os -and ($os.FreePhysicalMemory / 1024) -lt $script:ClamMinFreeMemoryMB) {
        Write-RoutineLog "error" "Pouca memória livre: o ClamAV precisa de cerca de 2 GB durante a verificação. Feche alguns programas e tente de novo." 100 -exitCode 1
        return 1
    }
    $note = ""
    if ((Get-CheckupClamDbAgeHours) -gt $script:ClamMaxDbAgeHours) {
        $up = Update-CheckupClamDb 10
        if ($up.cancelled) { Write-RoutineLog "cancelled" "$label interrompida antes de começar." 100 -exitCode 8; return 8 }
        if (-not $up.ok) {
            if (-not (Test-CheckupClamDb)) {
                Write-RoutineLog "error" "Não foi possível baixar a lista de vírus do ClamAV ($($up.detail)). Nada foi verificado." 100 -exitCode 1
                return 1
            }
            $note = " A lista de vírus não pôde ser atualizada; foi usada a anterior."
        }
    }
    $excluded = Get-CheckupClamExcludedDirs
    $roots = @(Select-CheckupClamRoots (Get-CheckupClamRoots $Acao) $excluded)
    if ($roots.Count -eq 0) { Write-RoutineLog "error" "Nenhuma pasta para verificar foi encontrada." 100 -exitCode 1; return 1 }

    $max = $script:ClamMaxFileMB
    $list = @("--database=$(Format-CheckupClamArg $script:Clam.db)", "--tempdir=$(Format-CheckupClamArg $script:Clam.tmp)", "--recursive", "--infected", "--stdout",
        "--follow-dir-symlinks=0", "--follow-file-symlinks=0", "--alert-exceeds-max=yes", "--max-filesize=${max}M", "--max-scansize=${max}M") + @(Get-CheckupClamCertArgs)
    foreach ($e in $excluded) { $list += "--exclude-dir=$(Format-CheckupClamArg (Get-CheckupClamDirRegex $e))" }
    foreach ($r in $roots) { $list += Format-CheckupClamArg $r }
    $scan = Invoke-CheckupClamTool -Exe $script:Clam.scanner -Arguments $list -Message "$label em andamento..." -Percent 30
    $r = ConvertFrom-CheckupClamScan $scan.lines
    $total = $r.found.Count
    $extra = @{ clamFindings = @($r.found | Select-Object -First 200); clamFindingsTotal = $total; clamFiles = $r.files; clamUnread = $r.unread; clamLarge = $r.large; clamRoots = $roots }
    $hit = "$total arquivo(s) com ameaça segundo o ClamAV. Nada foi apagado."

    if ($scan.cancelled) {
        $msg = "$label interrompida a seu pedido. O PC não foi verificado por inteiro."
        if ($total) { $msg += " Até ali: $hit" }
        Write-RoutineLog "cancelled" $msg 100 -exitCode 8 -extra $extra
        return 8
    }
    if (-not $r.complete -or $r.signatures -eq 0 -or @(0, 1, 2) -notcontains $scan.code) {
        $why = @(@($scan.errors) + @($scan.lines) | Where-Object { $_ -match 'Error|ERROR' } | Select-Object -Last 1)
        $msg = "O ClamAV não terminou a verificação (código $($scan.code))."
        if ($why.Count) { $msg += " $($why[0])" }
        if ($total) { $msg += " Até ali: $hit" }
        Write-RoutineLog "error" $msg 100 -exitCode 1 -extra $extra
        return 1
    }
    $msg = if ($total) { $hit } else { "Nenhuma ameaça conhecida em $($r.files) arquivo(s) lido(s)." }
    if ($r.unread) { $msg += " $($r.unread) não puderam ser lidos (em uso ou protegidos pelo Windows)." }
    if ($r.large) { $msg += " $($r.large) grande(s) demais não foram lidos por inteiro." }
    $status = if ($total) { "warning" } elseif ($r.files -eq 0 -or $r.unread -or $r.large -or $note) { "partial" } else { "done" }
    Write-RoutineLog $status "$msg$note" 100 -itemsAffected $total -extra $extra
    return 0
}

function Install-CheckupClam {
    if ((Get-CheckupClamProblem) -eq "") { return "" }
    $winget = Get-Command winget.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $winget) { return "O Winget (Instalador de Aplicativos) não está disponível neste Windows." }
    Write-RoutineLog "running" "Baixando e instalando o ClamAV pelo Winget. O Windows vai pedir permissão de Administrador..." 20 -processId $PID
    & $winget.Source install --id $script:ClamPackageId --exact --source winget --silent --accept-package-agreements --accept-source-agreements --disable-interactivity | Out-Null
    $code = $LASTEXITCODE
    # O que vale é o programa instalado e assinado, não o código do Winget
    $problem = Get-CheckupClamProblem
    if ($problem) { return "$problem O Winget terminou com o código $('0x{0:X8}' -f $code). Se você recusou a permissão, clique em Instalar de novo." }
    return ""
}

function Invoke-CheckupClam {
    param([string]$Acao)
    if (@("instalar", "atualizar", "rapida", "completa") -notcontains $Acao) {
        Write-RoutineLog "error" "Modo do ClamAV desconhecido. Nada foi executado." 100 -exitCode 2
        return 2
    }
    $script:Clam = Get-CheckupClamPaths
    $script:ClamUserTemp = [IO.Path]::GetTempPath().TrimEnd('\')
    $problem = if ($Acao -eq "instalar") { Install-CheckupClam } else { Get-CheckupClamProblem }
    if ($problem) { Write-RoutineLog "error" $problem 100 -exitCode 1; return 1 }
    Initialize-CheckupClamDirs
    try {
        if ($Acao -eq "rapida" -or $Acao -eq "completa") { return (Invoke-CheckupClamScan $Acao) }
        $up = Update-CheckupClamDb 60
        if ($up.cancelled) { Write-RoutineLog "cancelled" "Atualização da lista de vírus interrompida." 100 -exitCode 8; return 8 }
        $prefix = if ($Acao -eq "instalar") { "ClamAV instalado. " } else { "" }
        if (-not $up.ok) {
            Write-RoutineLog $(if ($prefix) { "partial" } else { "error" }) "${prefix}Não foi possível baixar a lista de vírus ($($up.detail)). Tente de novo em Atualizar lista de vírus." 100 -exitCode $(if ($prefix) { 0 } else { 1 })
            return $(if ($prefix) { 0 } else { 1 })
        }
        Write-RoutineLog "done" "${prefix}Lista de vírus do ClamAV atualizada." 100
        return 0
    } finally {
        Clear-CheckupDirectorySafe -LiteralPath $script:Clam.tmp | Out-Null
    }
}
