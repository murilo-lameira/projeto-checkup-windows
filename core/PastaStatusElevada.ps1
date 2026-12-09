# =====================================================================
# CheckUP Windows - Pasta de status protegida para processos elevados
# Regra: processo elevado não lê nem grava nada em pasta que o usuário controla.
# O renderer (não elevado) sorteia o nome "checkup-<32 hex>" e passa só o NOME;
# o próprio processo elevado cria %SystemRoot%\Temp\<nome> com DACL protegida:
#   SYSTEM + Administradores: controle total; SID do usuário: só leitura.
#   Dono: Administradores. Recusa se já existir, se for reparse point ou se o
#   dono/conteúdo não for o esperado. Apagada pelo próprio elevado no fim.
# Usado por: ExecutarRotina.ps1, checkup.ps1 e o script elevado da manutenção.
# =====================================================================

function Get-CheckupWindowsTempDir {
    # GetWindowsDirectory: não depende do %SystemRoot% herdado do ambiente
    $win = [Environment]::GetFolderPath([Environment+SpecialFolder]::Windows)
    if ([string]::IsNullOrWhiteSpace($win)) { $win = $env:SystemRoot }
    return (Join-Path $win 'Temp')
}

function Test-CheckupElevatedStatusDirName {
    param([string]$Name)
    return ($Name -cmatch '^checkup-[0-9a-f]{32}$')
}

# Só conta de usuário local/domínio (S-1-5-21-<3 subautoridades>-<RID>), na forma canônica,
# e com perfil nesta máquina (ProfileList). Recusa grupos (S-1-1-0, S-1-5-32-545...), contas
# de serviço (S-1-5-18/19/20, S-1-5-80-*) e SIDs inventados. Qualquer erro de leitura => $false.
function Test-CheckupReaderSid {
    param([string]$Sid)
    if ([string]::IsNullOrEmpty($Sid)) { return $false }
    if ($Sid -cnotmatch '^S-1-5-21-\d{1,10}-\d{1,10}-\d{1,10}-\d{1,10}$') { return $false }
    try {
        $canon = (New-Object Security.Principal.SecurityIdentifier($Sid)).Value
        if (-not [string]::Equals($canon, $Sid, [StringComparison]::Ordinal)) { return $false }
        return (Test-CheckupLocalProfileSid $Sid)
    } catch {
        return $false
    }
}

function Test-CheckupLocalProfileSid {
    # $true se HKLM\...\ProfileList\<SID> existe (visão 64 bits) e tem ProfileImagePath.
    param([string]$Sid)
    $view = if ([Environment]::Is64BitOperatingSystem) { [Microsoft.Win32.RegistryView]::Registry64 } else { [Microsoft.Win32.RegistryView]::Default }
    $base = $null
    $key = $null
    try {
        $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, $view)
        $key = $base.OpenSubKey("SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$Sid", $false)
        if ($null -eq $key) { return $false }
        return (-not [string]::IsNullOrWhiteSpace([string]$key.GetValue("ProfileImagePath", "")))
    } catch {
        return $false
    } finally {
        if ($null -ne $key) { $key.Dispose() }
        if ($null -ne $base) { $base.Dispose() }
    }
}

# Cria a pasta e devolve o caminho completo. Lança exceção com o motivo se recusar.
function New-CheckupElevatedStatusDir {
    param(
        [Parameter(Mandatory = $true)][string]$Name,
        [Parameter(Mandatory = $true)][string]$ReaderSid
    )
    if (-not (Test-CheckupElevatedStatusDirName $Name)) { throw "nome da pasta de status inválido" }
    if (-not (Test-CheckupReaderSid $ReaderSid)) { throw "SID do leitor inválido (só conta de usuário S-1-5-21-* com perfil local)" }
    $reader = New-Object Security.Principal.SecurityIdentifier($ReaderSid)
    $admins = New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544')
    $system = New-Object Security.Principal.SecurityIdentifier('S-1-5-18')

    $winTemp = Get-CheckupWindowsTempDir
    if (-not [IO.Directory]::Exists($winTemp)) { throw "pasta Temp do Windows não encontrada" }
    if (([IO.File]::GetAttributes($winTemp) -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw "a pasta Temp do Windows é um reparse point"
    }
    $statusDir = Join-Path $winTemp $Name
    # Já existir = alguém pré-criou o nome: recusa (nunca reaproveita pasta alheia)
    if ([IO.Directory]::Exists($statusDir) -or [IO.File]::Exists($statusDir)) { throw "a pasta de status já existe" }

    $inh = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    $none = [Security.AccessControl.PropagationFlags]::None
    $allow = [Security.AccessControl.AccessControlType]::Allow
    $ds = New-Object Security.AccessControl.DirectorySecurity
    $ds.SetAccessRuleProtection($true, $false)
    $ds.SetOwner($admins)
    $ds.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($system, 'FullControl', $inh, $none, $allow)))
    $ds.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($admins, 'FullControl', $inh, $none, $allow)))
    $ds.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($reader, 'ReadAndExecute', $inh, $none, $allow)))
    (New-Object IO.DirectoryInfo($statusDir)).Create($ds)

    # Confere o que existe agora (DirectoryInfo.Create não falha se alguém criou no meio):
    # sem reparse point, dono confiável, DACL protegida e pasta vazia.
    # Se a conferência falhar, apaga a pasta (só se vazia e sem seguir reparse point) para não
    # deixar lixo em %SystemRoot%\Temp e repassa o motivo (o chamador sai com exit 41).
    try {
        if (([IO.File]::GetAttributes($statusDir) -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "a pasta de status é um reparse point"
        }
        $acl = Get-Acl -LiteralPath $statusDir
        $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier])
        if (-not ($owner.Equals($admins) -or $owner.Equals($system))) { throw "dono inesperado na pasta de status" }
        if (-not $acl.AreAccessRulesProtected) { throw "DACL da pasta de status não está protegida" }
        if (@(Get-ChildItem -LiteralPath $statusDir -Force -ErrorAction Stop).Count -ne 0) { throw "a pasta de status não está vazia" }
    } catch {
        $reason = $_.Exception.Message
        Remove-CheckupRejectedStatusDir -Path $statusDir
        throw $reason
    }
    return $statusDir
}

# Limpeza da pasta recusada na conferência pós-criação. Nunca segue link: reparse point
# (junction/symlink plantado no lugar) fica como está; pasta comum só sai se estiver vazia
# (Directory.Delete não recursivo falha com conteúdo). Erros são ignorados.
function Remove-CheckupRejectedStatusDir {
    param([string]$Path)
    try {
        if (-not (Test-CheckupElevatedStatusDirName ([IO.Path]::GetFileName($Path)))) { return }
        $attrs = [IO.File]::GetAttributes($Path)
        if (($attrs -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return }
        if (($attrs -band [IO.FileAttributes]::Directory) -eq 0) { return }
        [IO.Directory]::Delete($Path, $false)
    } catch {}
}

# Grava um arquivo na pasta de status: .tmp + rename (o leitor nunca vê JSON pela metade).
function Write-CheckupElevatedStatusFile {
    param(
        [Parameter(Mandatory = $true)][string]$StatusDir,
        [Parameter(Mandatory = $true)][string]$FileName,
        [Parameter(Mandatory = $true)][AllowEmptyString()][string]$Content
    )
    if ($FileName -cnotmatch '^[A-Za-z0-9_.-]{1,64}\.json$') { throw "nome de arquivo de status inválido" }
    $target = Join-Path $StatusDir $FileName
    $tmp = Join-Path $StatusDir ($FileName + '.tmp')
    [IO.File]::WriteAllText($tmp, $Content, (New-Object Text.UTF8Encoding($false)))
    if ([IO.File]::Exists($target)) { [IO.File]::Delete($target) }
    [IO.File]::Move($tmp, $target)
}

# Apaga a pasta de status depois de dar tempo ao leitor (polling) de pegar o último estado.
# Só apaga caminho com o nome do contrato direto em %SystemRoot%\Temp.
function Remove-CheckupElevatedStatusDir {
    param([string]$Path, [int]$DelaySeconds = 2)
    if ([string]::IsNullOrWhiteSpace($Path)) { return }
    try {
        $full = [IO.Path]::GetFullPath($Path)
        $name = [IO.Path]::GetFileName($full)
        $parent = [IO.Path]::GetDirectoryName($full)
        $winTemp = [IO.Path]::GetFullPath((Get-CheckupWindowsTempDir))
        if (-not (Test-CheckupElevatedStatusDirName $name)) { return }
        if (-not [string]::Equals($parent.TrimEnd('\'), $winTemp.TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)) { return }
        if (-not [IO.Directory]::Exists($full)) { return }
        if ($DelaySeconds -gt 0) { Start-Sleep -Seconds $DelaySeconds }
        if (([IO.File]::GetAttributes($full) -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            [IO.Directory]::Delete($full, $false)
        } else {
            [IO.Directory]::Delete($full, $true)
        }
    } catch {}
}

# Subpasta "cancel" da pasta de status protegida: o único lugar onde o usuário (não elevado)
# pode CRIAR arquivo (cancel.flag) para pedir o cancelamento de um lote elevado.
# ACL: SYSTEM + Administradores total; SID do usuário: listar/ler + criar arquivo (sem criar
# subpasta, então não dá para plantar junction). O elevado só confere a EXISTÊNCIA de
# cancel.flag (nunca lê o conteúdo) e apaga tudo junto com a pasta de status no fim.
function New-CheckupElevatedCancelDir {
    param(
        [Parameter(Mandatory = $true)][string]$StatusDir,
        [Parameter(Mandatory = $true)][string]$ReaderSid
    )
    if (-not (Test-CheckupElevatedStatusDirName ([IO.Path]::GetFileName($StatusDir)))) { throw "pasta de status inválida" }
    if (-not (Test-CheckupReaderSid $ReaderSid)) { throw "SID do leitor inválido" }
    $reader = New-Object Security.Principal.SecurityIdentifier($ReaderSid)
    $admins = New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544')
    $system = New-Object Security.Principal.SecurityIdentifier('S-1-5-18')
    $cancelDir = Join-Path $StatusDir 'cancel'
    if ([IO.Directory]::Exists($cancelDir) -or [IO.File]::Exists($cancelDir)) { throw "a pasta de cancelamento já existe" }
    $inh = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    $none = [Security.AccessControl.PropagationFlags]::None
    $allow = [Security.AccessControl.AccessControlType]::Allow
    $ds = New-Object Security.AccessControl.DirectorySecurity
    $ds.SetAccessRuleProtection($true, $false)
    $ds.SetOwner($admins)
    $ds.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($system, 'FullControl', $inh, $none, $allow)))
    $ds.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($admins, 'FullControl', $inh, $none, $allow)))
    $userRights = [Security.AccessControl.FileSystemRights]'ReadAndExecute, CreateFiles'
    $ds.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($reader, $userRights, [Security.AccessControl.InheritanceFlags]::None, $none, $allow)))
    (New-Object IO.DirectoryInfo($cancelDir)).Create($ds)
    if (([IO.File]::GetAttributes($cancelDir) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "a pasta de cancelamento é um reparse point" }
    return $cancelDir
}
