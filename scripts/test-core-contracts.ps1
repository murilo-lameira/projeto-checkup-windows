# =====================================================================
# CheckUP Windows - Testes isolados dos contratos do core (npm run test:core)
# - Nunca toca pastas reais do usuário: TEMP/TMP/LOCALAPPDATA/APPDATA/USERPROFILE dos
#   processos filhos apontam para uma pasta-sandbox (-SandboxRoot ou %TEMP%\checkup-core-tests-*).
# - Registro: só HKCU\Software\CheckUPTest (criada e apagada pelo próprio teste).
# - Rotinas reais só são chamadas em caminhos de RECUSA (saem antes de qualquer ação).
# - Testes que exigem Administrador viram SKIP quando o processo não está elevado (e vice-versa).
# Uso: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\test-core-contracts.ps1 [-SandboxRoot <pasta>]
# =====================================================================
param(
    [string]$SandboxRoot = "",
    [string]$Scenario = "",
    [string]$Arg = ""
)

$OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$CoreDir = Join-Path $ProjectRoot "core"
$TestRegSub = "Software\CheckUPTest"
$TestRegNative = "HKEY_CURRENT_USER\Software\CheckUPTest"

function Test-IsElevated {
    try {
        $p = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
        return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    } catch { return $false }
}

# =====================================================================
# Modo filho: carrega o core com stubs e roda um cenário (pode sair com exit do core)
# =====================================================================
if ($Scenario) {
    function Write-RoutineLog {
        param([string]$status, [string]$msg, [int]$percent = 100, [double]$metricDeltaMB = 0, [int]$itemsAffected = 0,
            [bool]$requiresAdmin = $false, [int]$exitCode = 0, [object[]]$items = $null, [int]$count = -1,
            [bool]$truncated = $false, [int]$processId = 0, [int]$itemsIgnored = -1, [bool]$requiresNoAdmin = $false,
            [int]$skippedProfile = -1, [string]$backupFile = "")
        $o = [ordered]@{ status = $status; msg = $msg; itemsAffected = $itemsAffected; exitCode = $exitCode; count = $count; itemsIgnored = $itemsIgnored; backupFile = $backupFile; requiresNoAdmin = $requiresNoAdmin }
        [Console]::Out.WriteLine(([PSCustomObject]$o | ConvertTo-Json -Compress))
    }
    function Test-CheckupAdminPrivilege { return (Test-IsElevated) }

    if ($Scenario -eq "sid") {
        . (Join-Path $CoreDir "PastaStatusElevada.ps1")
        $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        $r = [ordered]@{
            everyone   = (Test-CheckupReaderSid "S-1-1-0")
            users      = (Test-CheckupReaderSid "S-1-5-32-545")
            system     = (Test-CheckupReaderSid "S-1-5-18")
            fake       = (Test-CheckupReaderSid "S-1-5-21-1-2-3-4")
            leadingZero = (Test-CheckupReaderSid ($me -replace '-(\d+)$', '-0$1'))
            empty      = (Test-CheckupReaderSid "")
            me         = (Test-CheckupReaderSid $me)
        }
        [Console]::Out.WriteLine(([PSCustomObject]$r | ConvertTo-Json -Compress))
        exit 0
    }

    . (Join-Path $CoreDir "RotinasLimpeza.ps1")

    if ($Scenario -eq "fs") {
        $base = $Arg
        $out = [ordered]@{ native = (Initialize-CheckupSafeFsNative) }
        $s = New-CheckupCleanStats
        Remove-CheckupFsEntrySafe -Item (New-Object IO.FileInfo((Join-Path $base "clean\junc\sentinel.txt"))) -Stats $s
        $out.viaJunctionSkipped = $s.skippedReparse
        $short = $null
        try { $short = (New-Object -ComObject Scripting.FileSystemObject).GetFolder((Join-Path $base "short folder name")).ShortPath } catch { $short = $null }
        $out.shortPathAvailable = [bool]($short -and $short -ne (Join-Path $base "short folder name"))
        if ($out.shortPathAvailable) {
            $s = New-CheckupCleanStats
            Remove-CheckupFsEntrySafe -Item (New-Object IO.FileInfo((Join-Path $short "s.txt"))) -Stats $s
            $out.shortPathFiles = $s.Files
        }
        $s = New-CheckupCleanStats
        Remove-CheckupFsEntrySafe -Item (New-Object IO.DirectoryInfo((Join-Path $base "filesonly"))) -Stats $s -FilesOnly
        $out.filesOnly = $s.Files
        $s = New-CheckupCleanStats
        Remove-CheckupFsEntrySafe -Item (New-Object IO.DirectoryInfo((Join-Path $base "clean"))) -Stats $s
        $out.cleanFiles = $s.Files; $out.cleanLinks = $s.Links; $out.cleanLocked = $s.Locked
        [Console]::Out.WriteLine(([PSCustomObject]$out | ConvertTo-Json -Compress))
        exit 0
    }

    # Cenários do HKCU: a whitelist aponta só para a chave de teste
    $script:CheckupRegAuditMap = @(
        @{ Category = "AppPaths"; Scope = "SubKeys"; Key = "$TestRegNative\App Paths" },
        @{ Category = "MuiCache"; Scope = "Values"; Key = "$TestRegNative\MuiCache" }
    )
    if ($Scenario -eq "hkcu-apply") {
        $approved = Read-CheckupApprovedRegItems -LiteralPath $Arg
        Invoke-CheckupRegistryCleaner -DryRun:$false -ApprovedItems $approved -Hive User
        exit 0
    }
    if ($Scenario -eq "hkcu-restore") {
        Restore-CheckupUserRegistryBackup -BackupName $Arg
        exit 0
    }
    [Console]::Out.WriteLine("cenário desconhecido: $Scenario")
    exit 99
}

# =====================================================================
# Modo orquestrador
# =====================================================================
$script:Pass = 0; $script:Fail = 0; $script:Skip = 0
function Pass([string]$m) { $script:Pass++; Write-Host "  [PASS] $m" -ForegroundColor Green }
function Fail([string]$m) { $script:Fail++; Write-Host "  [FAIL] $m" -ForegroundColor Red }
function Skip([string]$m) { $script:Skip++; Write-Host "  [SKIP] $m" -ForegroundColor Yellow }
function Check([bool]$cond, [string]$m) { if ($cond) { Pass $m } else { Fail $m } }

$elevated = Test-IsElevated
$ownSandbox = [string]::IsNullOrWhiteSpace($SandboxRoot)
if ($ownSandbox) { $SandboxRoot = Join-Path ([IO.Path]::GetTempPath()) ("checkup-core-tests-" + [guid]::NewGuid().ToString("N")) }
$SandboxRoot = [IO.Path]::GetFullPath($SandboxRoot)
$run = Join-Path $SandboxRoot ("run-" + [DateTime]::Now.ToString("yyyyMMddHHmmss"))
foreach ($d in @("temp", "local", "roaming", "profile", "work")) { $null = New-Item -ItemType Directory -Path (Join-Path $run $d) -Force }

# Ambiente herdado pelos filhos: perfil inteiro dentro da sandbox
$env:TEMP = Join-Path $run "temp"
$env:TMP = $env:TEMP
$env:LOCALAPPDATA = Join-Path $run "local"
$env:APPDATA = Join-Path $run "roaming"
$env:USERPROFILE = Join-Path $run "profile"
$work = Join-Path $run "work"
$exec = Join-Path $CoreDir "ExecutarRotina.ps1"
$self = $MyInvocation.MyCommand.Path

function Invoke-Child {
    param([string]$File, [string[]]$ArgList)
    $lines = @(& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $File @ArgList 2>&1 | ForEach-Object { [string]$_ })
    $code = $LASTEXITCODE
    $json = $null
    for ($i = $lines.Count - 1; $i -ge 0; $i--) {
        if ($lines[$i].TrimStart().StartsWith("{")) { try { $json = $lines[$i] | ConvertFrom-Json; break } catch {} }
    }
    return [PSCustomObject]@{ Code = $code; Json = $json; Text = ($lines -join "`n") }
}
function New-StatusName { return "checkup-" + [guid]::NewGuid().ToString("N") }
function Get-Sha256Hex([byte[]]$b) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash($b)) -replace '-', '').ToLowerInvariant() } finally { $sha.Dispose() }
}

Write-Host "Testes de contrato do core (elevado: $elevated)"
Write-Host "Sandbox: $run"

# ---------------------------------------------------------------- (j) exit 41
Write-Host "`n[1] Pasta de status protegida recusada (exit 41)"
if (-not $elevated) {
    $r = Invoke-Child $exec @("-Rotina", "driveraudit", "-StatusDirName", (New-StatusName), "-StatusReaderSid", "S-1-5-21-1-2-3-4")
    Check ($r.Code -eq 41 -and $r.Json.statusFileError -eq $true) "ExecutarRotina sem elevação + -StatusDirName -> exit 41 (obtido $($r.Code))"
    $r = Invoke-Child (Join-Path $CoreDir "checkup.ps1") @("-StatusDirName", (New-StatusName), "-StatusReaderSid", "S-1-5-21-1-2-3-4")
    Check ($r.Code -eq 41) "checkup.ps1 sem elevação + -StatusDirName -> exit 41 (obtido $($r.Code))"
    Skip "SID de grupo / SID sem perfil / pasta pré-existente com processo elevado: exigem Administrador (rode o teste num PowerShell elevado)"
} else {
    $winTemp = Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::Windows)) "Temp"
    foreach ($bad in @("S-1-1-0", "S-1-5-32-545", "S-1-5-21-1-2-3-4")) {
        $n = New-StatusName
        $r = Invoke-Child $exec @("-Rotina", "driveraudit", "-StatusDirName", $n, "-StatusReaderSid", $bad)
        Check ($r.Code -eq 41 -and -not [IO.Directory]::Exists((Join-Path $winTemp $n))) "elevado, -StatusReaderSid $bad -> exit 41 e nada criado (obtido $($r.Code))"
    }
    $n = New-StatusName
    $pre = Join-Path $winTemp $n
    $null = [IO.Directory]::CreateDirectory($pre)
    try {
        $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        $r = Invoke-Child $exec @("-Rotina", "driveraudit", "-StatusDirName", $n, "-StatusReaderSid", $me)
        Check ($r.Code -eq 41) "elevado, pasta de status pré-existente -> exit 41 (obtido $($r.Code))"
    } finally { try { [IO.Directory]::Delete($pre, $false) } catch {} }
}

Write-Host "`n[2] -StatusReaderSid restrito a S-1-5-21-* com perfil local"
$r = Invoke-Child $self @("-Scenario", "sid")
if ($null -eq $r.Json) { Fail "cenário sid sem saída JSON: $($r.Text)" } else {
    Check (-not $r.Json.everyone -and -not $r.Json.users -and -not $r.Json.system) "recusa grupos e SYSTEM (S-1-1-0, S-1-5-32-545, S-1-5-18)"
    Check (-not $r.Json.fake) "recusa S-1-5-21 sem perfil em ProfileList"
    Check (-not $r.Json.leadingZero -and -not $r.Json.empty) "recusa forma não canônica e vazio"
    Check ([bool]$r.Json.me) "aceita o SID do usuário atual"
}

# ---------------------------------------------------------------- (j) hash errado
Write-Host "`n[3] Itens aprovados com SHA-256 divergente (exit 2)"
$items = '{"format":"checkup-regclean-approved","version":1,"items":[{"category":"AppPaths","key":"HKEY_CURRENT_USER\\Software\\CheckUPTest\\App Paths\\x.exe","name":"(Key)"}]}'
$itemsBytes = (New-Object Text.UTF8Encoding($false)).GetBytes($items)
$itemsFile = Join-Path $work "approved_items.json"
[IO.File]::WriteAllBytes($itemsFile, $itemsBytes)
$wrong = "0" * 64
$r = Invoke-Child $exec @("-Rotina", "driveraudit", "-ItemsFile", $itemsFile, "-ItemsSha256", $wrong)
Check ($r.Code -eq 2 -and $r.Json.msg -match "SHA-256") "-ItemsFile + -ItemsSha256 errado -> exit 2 (obtido $($r.Code))"
$r = Invoke-Child $exec @("-Rotina", "driveraudit", "-ItemsB64", [Convert]::ToBase64String($itemsBytes), "-ItemsSha256", $wrong)
Check ($r.Code -eq 2 -and $r.Json.msg -match "SHA-256") "-ItemsB64 + -ItemsSha256 errado -> exit 2 (obtido $($r.Code))"
$r = Invoke-Child $exec @("-Rotina", "regclean", "-Modo", "applyuser", "-ItemsFile", $itemsFile)
Check ($r.Code -eq 2) "regclean applyuser com -ItemsFile sem -ItemsSha256 -> exit 2, nada lido do Registro (obtido $($r.Code))"

Write-Host "`n[4] Contrato de elevação do HKCU (applyuser / restorereg user)"
$expected = if ($elevated) { 6 } else { 2 }
$r = Invoke-Child $exec @("-Rotina", "regclean", "-Modo", "applyuser")
Check ($r.Code -eq $expected) "regclean applyuser sem itens -> exit $expected (obtido $($r.Code))"
$r = Invoke-Child $exec @("-Rotina", "restorereg", "-Modo", "user", "-BackupName", "..\x.json")
Check ($r.Code -eq $expected) "restorereg user com -BackupName inválido -> exit $expected (obtido $($r.Code))"
if (-not $elevated) { Skip "exit 6 (applyuser/restorereg user com app elevado): exige Administrador" }
$r = Invoke-Child $exec @("-Rotina", "restorereg", "-Modo", "user")
if ($elevated) { Check ($r.Code -eq 6) "restorereg user elevado -> exit 6 (obtido $($r.Code))" }
else { Check ($r.Code -eq 0 -and $r.Json.status -eq "done") "restorereg user sem backups (LOCALAPPDATA da sandbox) -> done, nada alterado (obtido $($r.Code))" }

# ---------------------------------------------------------------- (c) remoção por handle
Write-Host "`n[5] Remoção por handle (sandbox)"
$fsBase = Join-Path $work "fs"
foreach ($d in @("clean\sub", "target", "filesonly\inner", "short folder name")) { $null = New-Item -ItemType Directory -Path (Join-Path $fsBase $d) -Force }
Set-Content -LiteralPath (Join-Path $fsBase "target\sentinel.txt") -Value "manter"
Set-Content -LiteralPath (Join-Path $fsBase "clean\a.txt") -Value "a"
Set-Content -LiteralPath (Join-Path $fsBase "clean\sub\b.txt") -Value "b"
Set-Content -LiteralPath (Join-Path $fsBase "clean\ro.txt") -Value "ro"
(Get-Item -LiteralPath (Join-Path $fsBase "clean\ro.txt")).IsReadOnly = $true
Set-Content -LiteralPath (Join-Path $fsBase "filesonly\inner\f.txt") -Value "f"
Set-Content -LiteralPath (Join-Path $fsBase "short folder name\s.txt") -Value "s"
$null = cmd /c mklink /J "$(Join-Path $fsBase 'clean\junc')" "$(Join-Path $fsBase 'target')"
$r = Invoke-Child $self @("-Scenario", "fs", "-Arg", $fsBase)
if ($null -eq $r.Json) { Fail "cenário fs sem saída JSON: $($r.Text)" } else {
    Check ([bool]$r.Json.native) "helper nativo (Add-Type/P-Invoke) carregado"
    Check ($r.Json.viaJunctionSkipped -eq 1 -and [IO.File]::Exists((Join-Path $fsBase "target\sentinel.txt"))) "caminho que atravessa junction é recusado (caminho final diverge) e o destino fica intacto"
    if ($r.Json.shortPathAvailable) { Check ($r.Json.shortPathFiles -eq 1) "caminho 8.3 (nome curto) é aceito pela comparação em nome longo" }
    else { Skip "nomes 8.3 desativados neste volume: teste de caminho curto não se aplica" }
    Check ($r.Json.filesOnly -eq 1 -and [IO.Directory]::Exists((Join-Path $fsBase "filesonly\inner"))) "-FilesOnly apaga arquivos e mantém as pastas"
    Check ($r.Json.cleanFiles -eq 3 -and $r.Json.cleanLinks -eq 1 -and -not [IO.Directory]::Exists((Join-Path $fsBase "clean"))) "árvore apagada (inclusive arquivo somente leitura), junction removida só como link"
    Check ([IO.File]::Exists((Join-Path $fsBase "target\sentinel.txt"))) "destino da junction intacto depois da limpeza"
}

# ---------------------------------------------------------------- (d) HKCU apply/restore
Write-Host "`n[6] HKCU applyuser + restorereg user (HKCU\Software\CheckUPTest)"
if ($elevated) {
    Skip "applyuser/restorereg user recusam processo elevado: rode este bloco sem elevação"
} else {
    $miss = "C:\CheckUPTestMissing_" + [guid]::NewGuid().ToString("N")
    $cu = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, [Microsoft.Win32.RegistryView]::Registry64)
    function Test-RegKey([string]$sub) { $k = $cu.OpenSubKey("$TestRegSub\$sub"); if ($k) { $k.Dispose(); return $true }; return $false }
    function Get-RegVal([string]$sub, [string]$name) { $k = $cu.OpenSubKey("$TestRegSub\$sub"); if (-not $k) { return $null }; try { return $k.GetValue($name, $null) } finally { $k.Dispose() } }
    try {
        try { $cu.DeleteSubKeyTree($TestRegSub, $false) } catch {}
        foreach ($p in @(@("orphan_ok.exe", "$miss\orphan_ok.exe"), @("orphan_keep.exe", "$miss\orphan_keep.exe"), @("real.exe", (Join-Path $env:SystemRoot "System32\notepad.exe")))) {
            $k = $cu.CreateSubKey("$TestRegSub\App Paths\$($p[0])"); $k.SetValue("", $p[1]); $k.SetValue("Path", "$miss"); $k.Dispose()
        }
        $vOk = "$miss\tool.exe.FriendlyAppName"; $vKeep = "$miss\other.exe.FriendlyAppName"
        $k = $cu.CreateSubKey("$TestRegSub\MuiCache"); $k.SetValue($vOk, "Tool"); $k.SetValue($vKeep, "Other"); $k.Dispose()

        $approvedDoc = [ordered]@{ format = "checkup-regclean-approved"; version = 1; items = @(
            [ordered]@{ category = "AppPaths"; key = "$TestRegNative\App Paths\orphan_ok.exe"; name = "(Key)" },
            [ordered]@{ category = "MuiCache"; key = "$TestRegNative\MuiCache"; name = $vOk },
            [ordered]@{ category = "AppPaths"; key = "HKEY_LOCAL_MACHINE\SOFTWARE\CheckUPTestNaoExiste\x.exe"; name = "(Key)" }
        ) }
        $apFile = Join-Path $work "approved_hkcu.json"
        [IO.File]::WriteAllText($apFile, ([PSCustomObject]$approvedDoc | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding($false)))

        $r = Invoke-Child $self @("-Scenario", "hkcu-apply", "-Arg", $apFile)
        Check ($r.Code -eq 0 -and $r.Json.status -eq "done" -and $r.Json.itemsAffected -eq 2 -and $r.Json.backupFile) "applyuser remove só os 2 aprovados e informa backupFile (obtido $($r.Code), $($r.Json.status), $($r.Json.itemsAffected))"
        Check ((-not (Test-RegKey "App Paths\orphan_ok.exe")) -and ($null -eq (Get-RegVal "MuiCache" $vOk))) "itens aprovados removidos"
        Check ((Test-RegKey "App Paths\orphan_keep.exe") -and (Test-RegKey "App Paths\real.exe") -and ((Get-RegVal "MuiCache" $vKeep) -eq "Other")) "órfão não aprovado e chave válida preservados"
        $bdir = Join-Path $env:LOCALAPPDATA "CheckUP\Backups\RegistryUser"
        $manifestLeaf = [string]$r.Json.backupFile
        $man = $null
        try { $man = [IO.File]::ReadAllText((Join-Path $bdir $manifestLeaf)) | ConvertFrom-Json } catch {}
        $shaOk = $false
        if ($man) { $shaOk = @($man.regFiles | Where-Object { (Get-Sha256Hex ([IO.File]::ReadAllBytes((Join-Path $bdir $_.file)))) -eq $_.sha256 }).Count -eq @($man.regFiles).Count }
        Check ($man -and $man.hive -eq "HKCU" -and $man.version -eq 3 -and $man.userSid -eq [Security.Principal.WindowsIdentity]::GetCurrent().User.Value -and $shaOk) "manifesto v3 hive=HKCU com userSid e SHA-256 corretos em LOCALAPPDATA da sandbox"

        $r = Invoke-Child $self @("-Scenario", "hkcu-restore", "-Arg", $manifestLeaf)
        Check ($r.Code -eq 0 -and $r.Json.status -eq "done" -and $r.Json.itemsAffected -eq 2) "restorereg user restaura os 2 itens (obtido $($r.Code), $($r.Json.status))"
        Check ((Get-RegVal "App Paths\orphan_ok.exe" "") -eq "$miss\orphan_ok.exe" -and (Get-RegVal "App Paths\orphan_ok.exe" "Path") -eq "$miss" -and (Get-RegVal "MuiCache" $vOk) -eq "Tool") "chave inteira (com valores) e valor de volta"

        # .reg adulterado: o hash não confere e a chave não volta
        $r = Invoke-Child $self @("-Scenario", "hkcu-apply", "-Arg", $apFile)
        $leaf2 = [string]$r.Json.backupFile
        $man2 = [IO.File]::ReadAllText((Join-Path $bdir $leaf2)) | ConvertFrom-Json
        $regPath = Join-Path $bdir (@($man2.regFiles)[0].file)
        [IO.File]::AppendAllText($regPath, "`r`n", [Text.Encoding]::Unicode)
        $r = Invoke-Child $self @("-Scenario", "hkcu-restore", "-Arg", $leaf2)
        Check ($r.Json.status -eq "warning" -and -not (Test-RegKey "App Paths\orphan_ok.exe") -and (Get-RegVal "MuiCache" $vOk) -eq "Tool") ".reg adulterado é recusado (SHA-256), o resto do backup é restaurado (obtido $($r.Json.status))"

        # Manifesto forjado: chave HKLM no manifesto e .reg com cabeçalho HKLM com hash "correto"
        $fakeReg = "Windows Registry Editor Version 5.00`r`n`r`n[HKEY_LOCAL_MACHINE\SOFTWARE\CheckUPTestNaoExiste]`r`n`"x`"=`"y`"`r`n"
        $fakeBytes = [Text.Encoding]::Unicode.GetPreamble() + [Text.Encoding]::Unicode.GetBytes($fakeReg)
        [IO.File]::WriteAllBytes((Join-Path $bdir "reg_backup_forjado_k1.reg"), $fakeBytes)
        $forged = [ordered]@{ format = "checkup-regbackup"; version = 3; hive = "HKCU"; userSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
            records = @(
                [ordered]@{ Category = "AppPaths"; Key = "$TestRegNative\App Paths\forjado.exe"; Scope = "Key"; RegFile = "reg_backup_forjado_k1.reg" },
                [ordered]@{ Category = "AppPaths"; Key = "HKEY_LOCAL_MACHINE\SOFTWARE\CheckUPTestNaoExiste\App Paths\x.exe"; Scope = "Key"; RegFile = "reg_backup_forjado_k1.reg" })
            regFiles = @([ordered]@{ key = "$TestRegNative\App Paths\forjado.exe"; file = "reg_backup_forjado_k1.reg"; scope = "Key"; category = "AppPaths"; sha256 = (Get-Sha256Hex $fakeBytes) }) }
        [IO.File]::WriteAllText((Join-Path $bdir "reg_backup_forjado.json"), ([PSCustomObject]$forged | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding($false)))
        $r = Invoke-Child $self @("-Scenario", "hkcu-restore", "-Arg", "reg_backup_forjado.json")
        $hklmTouched = $false
        try { $lm = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey("SOFTWARE\CheckUPTestNaoExiste"); if ($lm) { $hklmTouched = $true; $lm.Dispose() } } catch {}
        Check ($r.Code -eq 1 -and -not $hklmTouched -and -not (Test-RegKey "App Paths\forjado.exe")) "manifesto forjado (chave HKLM / cabeçalho HKLM) recusado, nada importado (obtido $($r.Code))"
    } finally {
        try { $cu.DeleteSubKeyTree($TestRegSub, $false) } catch {}
        Check (-not (Test-Path -LiteralPath "HKCU:\$TestRegSub")) "chave de teste HKCU\$TestRegSub apagada"
        $cu.Dispose()
    }
}

# ---------------------------------------------------------------- Onda 2: lote, cancelamento, duplicados
Write-Host "`n[7] Lote (-Rotina lote), cancelamento por sentinela, status partial e duplicados (sandbox)"
function Read-StatusJson([string]$p) { try { return ([IO.File]::ReadAllText($p) | ConvertFrom-Json) } catch { return $null } }
function New-LoteDir([string]$name) { $d = Join-Path $work $name; $null = New-Item -ItemType Directory -Path $d -Force; return $d }

$r = Invoke-Child $exec @("-Rotina", "lote", "-Lote", "temp:x", "-StatusFile", (Join-Path (New-LoteDir "lote-bad") "s.json"))
Check ($r.Code -eq 2) "lote com modo fora da whitelist -> exit 2 (obtido $($r.Code))"
$r = Invoke-Child $exec @("-Rotina", "lote", "-Lote", "sfc;format", "-StatusFile", (Join-Path (New-LoteDir "lote-bad2") "s.json"))
Check ($r.Code -eq 2) "lote com separador/rotina inválidos -> exit 2 (obtido $($r.Code))"
$r = Invoke-Child $exec @("-Rotina", "lote", "-Lote", ((@("battery") * 25) -join ","), "-StatusFile", (Join-Path (New-LoteDir "lote-bad3") "s.json"))
Check ($r.Code -eq 2) "lote com mais de 24 rotinas -> exit 2 (obtido $($r.Code))"
$r = Invoke-Child $exec @("-Rotina", "driveraudit", "-Lote", "temp:user")
Check ($r.Code -eq 2) "-Lote sem -Rotina lote -> exit 2 (obtido $($r.Code))"

if ($elevated) {
    Skip "lote/duplicados de perfil recusam processo elevado: rode este bloco sem elevação"
} else {
    # Lote real: temp:user duas vezes no %TEMP% da sandbox
    $tmpFiles = @()
    for ($i = 0; $i -lt 4; $i++) { $f = Join-Path $env:TEMP "lixo$i.tmp"; [IO.File]::WriteAllBytes($f, (New-Object byte[] 65536)); $tmpFiles += $f }
    [IO.File]::WriteAllText((Join-Path $env:TEMP "checkup_manter.txt"), "x")
    $ld = New-LoteDir "lote-ok"
    $null = New-Item -ItemType Directory -Path (Join-Path $ld "cancel") -Force
    $r = Invoke-Child $exec @("-Rotina", "lote", "-Lote", "temp:user,temp:user", "-StatusFile", (Join-Path $ld "status_lote.json"))
    $st = Read-StatusJson (Join-Path $ld "status_lote.json")
    Check ($r.Code -eq 0 -and $st.status -eq "done" -and @($st.results).Count -eq 2) "lote temp:user,temp:user -> done com 2 resultados (obtido $($r.Code), $($st.status))"
    Check (-not [IO.File]::Exists($tmpFiles[0]) -and [IO.File]::Exists((Join-Path $env:TEMP "checkup_manter.txt"))) "lote limpou o %TEMP% da sandbox e preservou *checkup*"
    $c0 = Read-StatusJson (Join-Path $ld "item_0.json")
    Check ($c0 -and $c0.status -eq "done" -and ($c0.PSObject.Properties.Name -contains "measuredFreedMB") -and ($c0.PSObject.Properties.Name -contains "freeBeforeMB")) "status do filho traz MB medidos (espaço livre antes/depois)"
    Check ($st.percent -eq 100) "lote termina com percent 100 (obtido $($st.percent))"

    # Cancelamento: sentinela já presente -> nada roda, status cancelled, exit 8
    for ($i = 0; $i -lt 2; $i++) { [IO.File]::WriteAllBytes((Join-Path $env:TEMP "lixo$i.tmp"), (New-Object byte[] 1024)) }
    $lc = New-LoteDir "lote-cancel"
    $null = New-Item -ItemType Directory -Path (Join-Path $lc "cancel") -Force
    [IO.File]::WriteAllText((Join-Path $lc "cancel\cancel.flag"), "cancel")
    $r = Invoke-Child $exec @("-Rotina", "lote", "-Lote", "temp:user,temp:user", "-StatusFile", (Join-Path $lc "status_lote.json"))
    $st = Read-StatusJson (Join-Path $lc "status_lote.json")
    Check ($r.Code -eq 8 -and $st.status -eq "cancelled" -and @($st.results | Where-Object { $_.status -eq "cancelled" }).Count -eq 2) "sentinela de cancelamento -> cancelled, exit 8 (obtido $($r.Code), $($st.status))"
    Check ([IO.File]::Exists((Join-Path $env:TEMP "lixo0.tmp"))) "lote cancelado não apagou nada"

    # Status partial: temp:user ok + temp:system recusado sem admin (sai antes de qualquer ação)
    $lp = New-LoteDir "lote-partial"
    $r = Invoke-Child $exec @("-Rotina", "lote", "-Lote", "temp:user,temp:system", "-StatusFile", (Join-Path $lp "status_lote.json"))
    $st = Read-StatusJson (Join-Path $lp "status_lote.json")
    $res1 = @($st.results)[1]
    Check ($st.status -eq "partial" -and $r.Code -eq 0) "lote com uma rotina sem admin -> partial, exit 0 (obtido $($r.Code), $($st.status))"
    Check ($res1.requiresAdmin -eq $true -or $res1.exitCode -eq 5) "resultado da rotina recusada traz requiresAdmin/exit 5"

    # Duplicados: varredura na Downloads da sandbox
    $dl = Join-Path $env:USERPROFILE "Downloads"
    $null = New-Item -ItemType Directory -Path $dl -Force
    $same = (New-Object Text.UTF8Encoding($false)).GetBytes(("conteudo duplicado " * 700))
    [IO.File]::WriteAllBytes((Join-Path $dl "a.bin"), $same)
    [IO.File]::WriteAllBytes((Join-Path $dl "a (1).bin"), $same)
    [IO.File]::WriteAllBytes((Join-Path $dl "b.bin"), (New-Object Text.UTF8Encoding($false)).GetBytes(("unico " * 2500)))
    $dd = New-LoteDir "dup"
    $r = Invoke-Child $exec @("-Rotina", "duplicates", "-StatusFile", (Join-Path $dd "scan.json"))
    $st = Read-StatusJson (Join-Path $dd "scan.json")
    $dupItems = @($st.items)
    Check ($st.status -eq "done" -and $dupItems.Count -eq 2 -and $st.groups -eq 1) "varredura de duplicados: 1 grupo com 2 arquivos, b.bin fora (obtido $($st.status), $($dupItems.Count) itens)"
    Check ([IO.File]::Exists((Join-Path $dl "a (1).bin"))) "varredura não apaga nada"

    # Apply só em caminhos de RECUSA (o caminho feliz manda para a Lixeira real; não roda no teste)
    $copy = Join-Path $dl "a (1).bin"; $keep = Join-Path $dl "a.bin"
    $hash = Get-Sha256Hex $same
    $mk = { param($items, $root) $doc = [ordered]@{ format = "checkup-duplicates-approved"; version = 1; root = $root; items = @($items) }; (New-Object Text.UTF8Encoding($false)).GetBytes(([PSCustomObject]$doc | ConvertTo-Json -Depth 5 -Compress)) }
    $cases = @(
        @{ name = "hash divergente"; root = $dl; items = @([ordered]@{ path = $copy; sha256 = ("0" * 64); size = $same.Length; keepPath = $keep }) },
        @{ name = "tamanho divergente"; root = $dl; items = @([ordered]@{ path = $copy; sha256 = $hash; size = 1; keepPath = $keep }) },
        @{ name = "cópia mantida também aprovada"; root = $dl; items = @([ordered]@{ path = $copy; sha256 = $hash; size = $same.Length; keepPath = $copy }) },
        @{ name = "arquivo fora da pasta verificada"; root = $dl; items = @([ordered]@{ path = (Join-Path $env:TEMP "checkup_manter.txt"); sha256 = $hash; size = $same.Length; keepPath = $keep }) },
        @{ name = "lista de outra pasta"; root = $env:TEMP; items = @([ordered]@{ path = $copy; sha256 = $hash; size = $same.Length; keepPath = $keep }) }
    )
    foreach ($cs in $cases) {
        $bytes = & $mk $cs.items $cs.root
        $f = Join-Path $dd "approved.json"
        [IO.File]::WriteAllBytes($f, $bytes)
        $sf = Join-Path $dd ("apply_" + [guid]::NewGuid().ToString("N") + ".json")
        $r = Invoke-Child $exec @("-Rotina", "duplicates", "-Modo", "apply", "-ItemsFile", $f, "-ItemsSha256", (Get-Sha256Hex $bytes), "-StatusFile", $sf)
        $st = Read-StatusJson $sf
        Check ($st.status -ne "done" -and [IO.File]::Exists($copy) -and [IO.File]::Exists($keep) -and [IO.File]::Exists((Join-Path $env:TEMP "checkup_manter.txt"))) "duplicados apply recusa: $($cs.name) (status $($st.status), exit $($r.Code)), nada movido"
    }
    $r = Invoke-Child $exec @("-Rotina", "duplicates", "-Modo", "apply", "-StatusFile", (Join-Path $dd "noitems.json"))
    Check ($r.Code -eq 2 -and [IO.File]::Exists($copy)) "duplicados apply sem itens aprovados -> exit 2 (obtido $($r.Code))"
    Skip "duplicados apply no caminho feliz envia à Lixeira real do usuário: validado só pelos caminhos de recusa"
}

# ---------------------------------------------------------------- limpeza da sandbox
if ($ownSandbox) {
    # rmdir /s remove junctions sem entrar nelas
    $null = cmd /c rmdir /s /q "$SandboxRoot" 2>&1
}

Write-Host "`nResultado: $($script:Pass) PASS, $($script:Fail) FAIL, $($script:Skip) SKIP"
if ($script:Fail -gt 0) { exit 1 }
exit 0
