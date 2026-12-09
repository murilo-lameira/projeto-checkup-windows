# =====================================================================
# CheckUP Windows - Submódulo de Rotinas Avançadas de Limpeza Nativa
# Engenharia Reversa baseada no CCleaner / Winapp2.ini (100% Nativo)
# Regra Inviolável: Zero Executáveis de Terceiros (PowerShell / CIM / .NET)
# =====================================================================

# ---------------------------------------------------------------------
# 0. Helpers de remoção segura em disco
#    - Nunca recursa em reparse points (junctions/symlinks): remove só o link.
#    - Nunca usa Remove-Item -Recurse (no PS 5.1 ele segue junctions).
# ---------------------------------------------------------------------
function New-CheckupCleanStats {
    # skippedUntrusted: subpasta pulada (processo elevado e dono não privilegiado)
    # skippedProfile:   alvo pulado (processo elevado e caminho dentro de um perfil de usuário)
    # skippedReparse:   alvo pulado (ele ou algum ancestral é junction/symlink, ou ilegível)
    return @{ Files = 0; Bytes = [long]0; Locked = 0; Links = 0; skippedUntrusted = 0; skippedProfile = 0; skippedReparse = 0 }
}

function Initialize-CheckupCleanStats {
    param([hashtable]$Stats)
    if ($null -eq $Stats) { return }
    foreach ($k in @('Files', 'Locked', 'Links', 'skippedUntrusted', 'skippedProfile', 'skippedReparse')) {
        if (-not $Stats.ContainsKey($k)) { $Stats[$k] = 0 }
    }
    if (-not $Stats.ContainsKey('Bytes')) { $Stats.Bytes = [long]0 }
}

function Test-CheckupFsReparsePoint {
    # Falha fechado: qualquer erro ao ler atributos é tratado como reparse point.
    param([System.IO.FileSystemInfo]$Item)
    if ($null -eq $Item) { return $false }
    try {
        $Item.Refresh()
        return (($Item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
    } catch {
        return $true
    }
}

# SIDs considerados confiáveis como DONO de uma subpasta durante limpeza elevada.
$script:CheckupTrustedOwnerSids = @(
    "S-1-5-18",                                                      # SYSTEM
    "S-1-5-32-544",                                                  # Administrators
    "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464" # NT SERVICE\TrustedInstaller
)
$script:CheckupIsElevatedCache = $null

function Test-CheckupProcessElevated {
    if ($null -ne $script:CheckupIsElevatedCache) { return $script:CheckupIsElevatedCache }
    $elev = $false
    try {
        $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
        $principal = New-Object Security.Principal.WindowsPrincipal($identity)
        $elev = [bool]$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    } catch { $elev = $false }
    $script:CheckupIsElevatedCache = $elev
    return $elev
}

function Get-CheckupFsSecurity {
    # Lê o descritor de segurança de um arquivo/pasta (PS 5.1 e PS 7).
    param(
        [Parameter(Mandatory = $true)][string]$LiteralPath,
        [System.Security.AccessControl.AccessControlSections]$Sections = ([System.Security.AccessControl.AccessControlSections]::Owner -bor [System.Security.AccessControl.AccessControlSections]::Access)
    )
    $di = New-Object System.IO.DirectoryInfo($LiteralPath)
    if ($di.PSObject.Methods['GetAccessControl']) { return $di.GetAccessControl($Sections) }
    return [System.IO.FileSystemAclExtensions]::GetAccessControl($di, $Sections)
}

function Test-CheckupTrustedOwner {
    # $true só se o dono for SYSTEM, Administrators ou TrustedInstaller. Erro => $false.
    # (Processo elevado nunca limpa perfil de usuário, então não há exceção para o dono do perfil.)
    param([string]$LiteralPath)
    try {
        $sec = Get-CheckupFsSecurity -LiteralPath $LiteralPath -Sections ([System.Security.AccessControl.AccessControlSections]::Owner)
        $owner = $sec.GetOwner([System.Security.Principal.SecurityIdentifier])
        if ($null -eq $owner) { return $false }
        return ($script:CheckupTrustedOwnerSids -contains $owner.Value)
    } catch {
        return $false
    }
}

# ---------------------------------------------------------------------
# 0a. Fronteira elevado x perfil e cadeia de ancestrais sem reparse point
#     Regra: processo elevado NUNCA limpa dentro de um perfil de usuário
#     (%USERPROFILE%, %LOCALAPPDATA%, %APPDATA%, %TEMP%, C:\Users\...).
#     Limpeza de perfil roda sem elevação (mesmo privilégio do dono da pasta).
# ---------------------------------------------------------------------
$script:CheckupProfileRootsCache = $null

function Get-CheckupNormalizedPath {
    # Caminho completo, sem barra final (exceto raiz). $null se inválido. NÃO expande %VAR%:
    # o caminho normalizado precisa ser exatamente o que será apagado (ExpandEnvironmentVariables
    # também truncaria em NUL). Valores REG_EXPAND_SZ já chegam expandidos do GetValue.
    param([string]$Path)
    if ([string]::IsNullOrWhiteSpace($Path)) { return $null }
    if ($Path.IndexOfAny([System.IO.Path]::GetInvalidPathChars()) -ge 0) { return $null }
    try {
        $full = [System.IO.Path]::GetFullPath($Path)
        $root = [System.IO.Path]::GetPathRoot($full)
        if ($full.Length -gt $root.Length) { $full = $full.TrimEnd('\') }
        return $full
    } catch {
        return $null
    }
}

function Test-CheckupPathWithin {
    # $true se $Child é igual a $Parent ou está abaixo dele (ordinal, sem diferenciar maiúsculas).
    param([string]$Child, [string]$Parent)
    if ([string]::IsNullOrEmpty($Child) -or [string]::IsNullOrEmpty($Parent)) { return $false }
    $p = $Parent.TrimEnd('\')
    if ($Child.TrimEnd('\') -ieq $p) { return $true }
    return $Child.StartsWith($p + '\', [System.StringComparison]::OrdinalIgnoreCase)
}

function Get-CheckupUserProfileRoots {
    # Raízes graváveis por usuário comum: %USERPROFILE%, %LOCALAPPDATA%, %APPDATA%,
    # %TEMP%/%TMP%, a pasta de perfis (ProfileList\ProfilesDirectory, ex.: C:\Users) e o
    # ProfileImagePath de cada conta S-1-5-21-*. Caminhos dentro de %SystemRoot% (perfis de
    # SYSTEM/serviços, C:\Windows\Temp do SYSTEM) ficam de fora: só contas privilegiadas gravam lá.
    if ($null -ne $script:CheckupProfileRootsCache) { return $script:CheckupProfileRootsCache }
    $cands = [System.Collections.Generic.List[string]]::new()
    foreach ($v in @($env:USERPROFILE, $env:LOCALAPPDATA, $env:APPDATA, $env:TEMP, $env:TMP)) { $cands.Add([string]$v) }
    try {
        foreach ($sf in @([Environment+SpecialFolder]::UserProfile, [Environment+SpecialFolder]::LocalApplicationData, [Environment+SpecialFolder]::ApplicationData)) {
            $cands.Add([Environment]::GetFolderPath($sf))
        }
        $cands.Add([System.IO.Path]::GetTempPath())
    } catch {}
    $plKey = $null
    try { $plKey = Open-CheckupRegistryKey -NativePath "HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList" } catch { $plKey = $null }
    if ($null -ne $plKey) {
        try {
            $cands.Add([string]$plKey.GetValue("ProfilesDirectory", ""))
            foreach ($sub in $plKey.GetSubKeyNames()) {
                if ($sub -notmatch '^S-1-5-21-[0-9-]+$') { continue }
                $sk = $null
                try { $sk = $plKey.OpenSubKey($sub) } catch { $sk = $null }
                if ($null -eq $sk) { continue }
                try { $cands.Add([string]$sk.GetValue("ProfileImagePath", "")) } finally { $sk.Dispose() }
            }
        } catch {
        } finally {
            $plKey.Dispose()
        }
    }
    $sysRoot = Get-CheckupNormalizedPath $env:SystemRoot
    $roots = [System.Collections.Generic.List[string]]::new()
    foreach ($c in $cands) {
        $n = Get-CheckupNormalizedPath $c
        if ($null -eq $n) { continue }
        if ($sysRoot -and (Test-CheckupPathWithin -Child $n -Parent $sysRoot)) { continue }
        if ([System.IO.Path]::GetPathRoot($n) -ieq $n) { continue }   # nunca a raiz de um volume
        if (-not ($roots -icontains $n)) { $roots.Add($n) }
    }
    $script:CheckupProfileRootsCache = @($roots)
    return $script:CheckupProfileRootsCache
}

function Test-CheckupPathInUserProfile {
    # Falha fechado: caminho que não pode ser normalizado conta como "dentro do perfil".
    param([string]$LiteralPath)
    $n = Get-CheckupNormalizedPath $LiteralPath
    if ($null -eq $n) { return $true }
    foreach ($r in @(Get-CheckupUserProfileRoots)) {
        if (Test-CheckupPathWithin -Child $n -Parent $r) { return $true }
    }
    return $false
}

function Test-CheckupPathChainSafe {
    # $true só se o próprio caminho e TODOS os ancestrais até a raiz do volume (inclusive)
    # existem e não são reparse points (junction, symlink, ponto de montagem, nuvem).
    # Caminhos UNC/dispositivo e qualquer erro => $false (falha fechado).
    param([string]$LiteralPath)
    $cur = Get-CheckupNormalizedPath $LiteralPath
    if ($null -eq $cur) { return $false }
    try {
        $volRoot = [System.IO.Path]::GetPathRoot($cur)
        if ([string]::IsNullOrEmpty($volRoot) -or $volRoot.StartsWith('\\')) { return $false }
        while (-not [string]::IsNullOrEmpty($cur)) {
            $a = [System.IO.File]::GetAttributes($cur)
            if (($a -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { return $false }
            $cur = [System.IO.Path]::GetDirectoryName($cur)   # $null depois da raiz do volume
        }
        return $true
    } catch {
        return $false
    }
}

function Test-CheckupCleanRootAllowed {
    # Porta única antes de limpar/enumerar uma raiz (pasta ou arquivo). Atualiza $Stats:
    #   inexistente                           -> $false (sem contar)
    #   elevado e dentro de perfil de usuário -> $false, skippedProfile++
    #   ele ou algum ancestral é reparse      -> $false, skippedReparse++
    param([string]$LiteralPath, [hashtable]$Stats)
    if ($null -eq $Stats) { $Stats = New-CheckupCleanStats }
    Initialize-CheckupCleanStats $Stats
    $full = Get-CheckupNormalizedPath $LiteralPath
    if ($null -eq $full) { $Stats.skippedReparse++; return $false }
    $attrs = $null
    try { $attrs = Get-CheckupPathAttributes $full } catch { $Stats.skippedReparse++; return $false }
    if ($null -eq $attrs) { return $false }
    if ((Test-CheckupProcessElevated) -and (Test-CheckupPathInUserProfile -LiteralPath $full)) {
        $Stats.skippedProfile++
        return $false
    }
    if (-not (Test-CheckupPathChainSafe -LiteralPath $full)) {
        $Stats.skippedReparse++
        return $false
    }
    return $true
}

function Assert-CheckupProfileRoutineNotElevated {
    # Rotinas que mexem só no perfil do usuário recusam rodar elevadas.
    param([string]$RoutineLabel = "esta rotina")
    if (Test-CheckupProcessElevated) {
        throw "$RoutineLabel mexe só no perfil do usuário e precisa rodar SEM elevação (processo elevado nunca limpa o perfil). Nada foi alterado."
    }
}

function Resolve-CheckupCleanTargets {
    # Expande um padrão com curinga (*, ?) SEM seguir links (substitui Get-Item -Path <curinga>,
    # que atravessa junctions do diretório pai). A parte fixa inicial passa por
    # Test-CheckupCleanRootAllowed (ela e todos os ancestrais até a raiz do volume) e cada
    # nível é enumerado com DirectoryInfo.GetFileSystemInfos(), descartando reparse points.
    # Retorna FileSystemInfo[] (pastas ou arquivos que casam com o último segmento).
    param([string]$Pattern, [hashtable]$Stats)
    if ($null -eq $Stats) { $Stats = New-CheckupCleanStats }
    Initialize-CheckupCleanStats $Stats
    if ([string]::IsNullOrWhiteSpace($Pattern)) { return @() }
    $segments = @($Pattern.TrimEnd('\').Split('\'))
    $first = -1
    for ($i = 0; $i -lt $segments.Count; $i++) {
        if ($segments[$i].IndexOfAny([char[]]@('*', '?')) -ge 0) { $first = $i; break }
    }
    if ($first -eq 0) { return @() }   # sem base fixa: recusado

    $basePath = if ($first -lt 0) { $Pattern } else { ($segments[0..($first - 1)] -join '\') }
    if ($basePath -match '^[A-Za-z]:$') { $basePath += '\' }
    if (-not (Test-CheckupCleanRootAllowed -LiteralPath $basePath -Stats $Stats)) { return @() }
    $baseFull = Get-CheckupNormalizedPath $basePath

    if ($first -lt 0) {
        if ([System.IO.Directory]::Exists($baseFull)) { return @(New-Object System.IO.DirectoryInfo($baseFull)) }
        return @(New-Object System.IO.FileInfo($baseFull))
    }
    if (-not [System.IO.Directory]::Exists($baseFull)) { return @() }

    $rest = @($segments[$first..($segments.Count - 1)])
    $current = [System.Collections.Generic.List[System.IO.FileSystemInfo]]::new()
    $current.Add((New-Object System.IO.DirectoryInfo($baseFull)))
    for ($i = 0; $i -lt $rest.Count; $i++) {
        $seg = $rest[$i]
        $isLast = ($i -eq $rest.Count - 1)
        $next = [System.Collections.Generic.List[System.IO.FileSystemInfo]]::new()
        foreach ($dir in $current) {
            if (Test-CheckupFsReparsePoint $dir) { $Stats.skippedReparse++; continue }
            $kids = @()
            try { $kids = @(([System.IO.DirectoryInfo]$dir).GetFileSystemInfos()) } catch { $Stats.Locked++; continue }
            foreach ($k in $kids) {
                if (-not ($k.Name -like $seg)) { continue }
                if (Test-CheckupFsReparsePoint $k) { $Stats.skippedReparse++; continue }
                if (-not $isLast -and -not ($k -is [System.IO.DirectoryInfo])) { continue }
                $next.Add($k)
            }
        }
        $current = $next
    }
    return @($current)
}

# ---------------------------------------------------------------------
# 0-bis. Remoção por HANDLE (fecha a corrida TOCTOU em C:\Windows\Temp)
#   Antes: checava o atributo pelo caminho e depois apagava pelo caminho; entre as duas
#   chamadas um usuário comum podia trocar o item por um link. Agora, para cada item:
#    1. CreateFileW com FILE_FLAG_OPEN_REPARSE_POINT (abre o PRÓPRIO link, nunca o destino)
#       e sem FILE_SHARE_DELETE (ninguém renomeia/apaga o item enquanto o handle existe;
#       uma pasta aberta também impede renomear qualquer ancestral dela);
#    2. GetFinalPathNameByHandle tem que bater com o caminho esperado (nome longo): se algum
#       ancestral virou junction antes da abertura, o handle aponta para outro lugar e o item
#       é recusado (skippedReparse);
#    3. atributos (reparse/pasta) e dono (GetSecurityInfo) lidos do MESMO handle;
#    4. exclusão marcada no mesmo handle (FileDispositionInfoEx, com fallback para
#       FileDispositionInfo); a pasta só sai se estiver vazia. Apagar um link remove só o link.
#   O que sobra (documentado):
#    - a enumeração dos filhos é por caminho (DirectoryInfo.GetFileSystemInfos); um filho
#      trocado no meio só causa recusa no passo 2, nunca exclusão fora do lugar;
#    - hard link plantado: apagar remove só aquele nome, o arquivo original continua;
#    - volume sem letra/UNC/subst: o caminho final não bate e o item é recusado (falha fechado);
#    - se Add-Type não estiver disponível (ex.: Constrained Language Mode), cai no caminho
#      antigo com nova checagem de atributo imediatamente antes de cada exclusão: a janela
#      fica de microssegundos, mas não é zero.
# ---------------------------------------------------------------------
$script:CheckupSafeFsReady = $null

function Initialize-CheckupSafeFsNative {
    if ($null -ne $script:CheckupSafeFsReady) { return $script:CheckupSafeFsReady }
    $ok = $false
    try {
        if (-not ('CheckupSafeFs' -as [type])) {
            Add-Type -ErrorAction Stop -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class CheckupSafeFs {
    const uint DELETE = 0x00010000, READ_CONTROL = 0x00020000, FILE_READ_ATTRIBUTES = 0x80;
    const uint SHARE_READ_WRITE = 0x3, OPEN_EXISTING = 3;
    const uint FLAG_BACKUP_SEMANTICS = 0x02000000, FLAG_OPEN_REPARSE_POINT = 0x00200000;

    [StructLayout(LayoutKind.Sequential)]
    struct BY_HANDLE_FILE_INFORMATION {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr sa, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle h, out BY_HANDLE_FILE_INFORMATION info);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern uint GetFinalPathNameByHandleW(SafeFileHandle h, StringBuilder buf, uint size, uint flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern uint GetLongPathNameW(string shortPath, StringBuilder buf, uint size);
    [DllImport("kernel32.dll", SetLastError = true, EntryPoint = "SetFileInformationByHandle")]
    static extern bool SetInfoDword(SafeFileHandle h, int infoClass, ref uint info, uint size);
    [DllImport("kernel32.dll", SetLastError = true, EntryPoint = "SetFileInformationByHandle")]
    static extern bool SetInfoByte(SafeFileHandle h, int infoClass, ref byte info, uint size);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern uint GetSecurityInfo(SafeFileHandle h, int objectType, uint info, out IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl, out IntPtr sd);
    [DllImport("kernel32.dll")]
    static extern IntPtr LocalFree(IntPtr mem);

    static string Win32Path(string path) {
        if (path.Length >= 240 && !path.StartsWith(@"\\")) return @"\\?\" + path;
        return path;
    }

    public static SafeFileHandle Open(string path) {
        SafeFileHandle h = CreateFileW(Win32Path(path), DELETE | READ_CONTROL | FILE_READ_ATTRIBUTES, SHARE_READ_WRITE,
            IntPtr.Zero, OPEN_EXISTING, FLAG_BACKUP_SEMANTICS | FLAG_OPEN_REPARSE_POINT, IntPtr.Zero);
        if (h.IsInvalid) { int e = Marshal.GetLastWin32Error(); h.Dispose(); throw new Win32Exception(e); }
        return h;
    }

    public static uint GetAttributes(SafeFileHandle h) {
        BY_HANDLE_FILE_INFORMATION i;
        if (!GetFileInformationByHandle(h, out i)) throw new Win32Exception(Marshal.GetLastWin32Error());
        return i.Attributes;
    }

    public static long GetSize(SafeFileHandle h) {
        BY_HANDLE_FILE_INFORMATION i;
        if (!GetFileInformationByHandle(h, out i)) return 0;
        return ((long)i.SizeHigh << 32) | i.SizeLow;
    }

    public static string GetFinalPath(SafeFileHandle h) {
        StringBuilder sb = new StringBuilder(1024);
        uint n = GetFinalPathNameByHandleW(h, sb, (uint)sb.Capacity, 0);
        if (n >= sb.Capacity) { sb = new StringBuilder((int)n + 1); n = GetFinalPathNameByHandleW(h, sb, (uint)sb.Capacity, 0); }
        if (n == 0 || n >= sb.Capacity) throw new Win32Exception(Marshal.GetLastWin32Error());
        return sb.ToString();
    }

    public static string GetLongPath(string path) {
        StringBuilder sb = new StringBuilder(1024);
        uint n = GetLongPathNameW(Win32Path(path), sb, (uint)sb.Capacity);
        if (n >= sb.Capacity) { sb = new StringBuilder((int)n + 1); n = GetLongPathNameW(Win32Path(path), sb, (uint)sb.Capacity); }
        if (n == 0 || n >= sb.Capacity) return null;
        string s = sb.ToString();
        if (s.StartsWith(@"\\?\")) s = s.Substring(4);
        return s;
    }

    public static string GetOwnerSid(SafeFileHandle h) {
        IntPtr owner, sd;
        uint rc = GetSecurityInfo(h, 1, 1, out owner, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, out sd);
        if (rc != 0) return null;
        try { return new System.Security.Principal.SecurityIdentifier(owner).Value; }
        finally { LocalFree(sd); }
    }

    // Marca exclusão no handle; o item some quando o último handle fechar.
    public static bool MarkDelete(SafeFileHandle h) {
        uint flags = 0x1 | 0x10;  // FILE_DISPOSITION_FLAG_DELETE | IGNORE_READONLY_ATTRIBUTE (Win10 1809+)
        if (SetInfoDword(h, 21, ref flags, 4)) return true;
        byte del = 1;               // FileDispositionInfo (Windows antigos)
        return SetInfoByte(h, 4, ref del, 1);
    }
}
'@
        }
        $ok = $true
    } catch {
        $ok = $false
    }
    $script:CheckupSafeFsReady = $ok
    return $ok
}

function Test-CheckupFinalPathMatches {
    # Compara o caminho final do handle (\\?\C:\...) com o caminho esperado, em nome longo.
    # UNC, volume sem letra ou qualquer divergência => $false (falha fechado).
    param([string]$FinalPath, [string]$ExpectedPath)
    if ([string]::IsNullOrEmpty($FinalPath) -or [string]::IsNullOrEmpty($ExpectedPath)) { return $false }
    $f = $FinalPath
    if ($f.StartsWith('\\?\')) { $f = $f.Substring(4) }
    if ($f -notmatch '^[A-Za-z]:\\') { return $false }
    $exp = Get-CheckupNormalizedPath $ExpectedPath
    if ($null -eq $exp) { return $false }
    $long = [CheckupSafeFs]::GetLongPath($exp)
    if ($long) { $exp = $long }
    return [string]::Equals($f.TrimEnd('\'), $exp.TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)
}

function Remove-CheckupFsEntryByHandle {
    # Caminho principal de Remove-CheckupFsEntrySafe (ver bloco 0-bis acima).
    param([System.IO.FileSystemInfo]$Item, [hashtable]$Stats, [switch]$FilesOnly)
    $path = $Item.FullName
    $h = $null
    try { $h = [CheckupSafeFs]::Open($path) } catch { $Stats.Locked++; return }
    try {
        $final = $null
        try { $final = [CheckupSafeFs]::GetFinalPath($h) } catch { $final = $null }
        if (-not (Test-CheckupFinalPathMatches -FinalPath $final -ExpectedPath $path)) { $Stats.skippedReparse++; return }
        $attrs = [CheckupSafeFs]::GetAttributes($h)
        $isReparse = (($attrs -band 0x400) -ne 0)
        $isDir = (($attrs -band 0x10) -ne 0)

        if ($isReparse) {
            # O handle é do próprio link: marcar exclusão remove só o link
            if ([CheckupSafeFs]::MarkDelete($h)) { $Stats.Links++ } else { $Stats.Locked++ }
            return
        }
        if ($isDir) {
            if (Test-CheckupProcessElevated) {
                $ownerSid = [CheckupSafeFs]::GetOwnerSid($h)
                if (-not ($ownerSid -and ($script:CheckupTrustedOwnerSids -contains $ownerSid))) {
                    $Stats.skippedUntrusted++
                    return
                }
            }
            # Enquanto $h estiver aberto (sem FILE_SHARE_DELETE) a pasta não pode ser trocada
            $children = @()
            try { $children = @((New-Object System.IO.DirectoryInfo($path)).GetFileSystemInfos()) } catch { $Stats.Locked++; return }
            foreach ($child in $children) {
                Remove-CheckupFsEntrySafe -Item $child -Stats $Stats -FilesOnly:$FilesOnly
            }
            # Só remove se ficou vazia (o sistema recusa marcar pasta com conteúdo)
            if (-not $FilesOnly) { $null = [CheckupSafeFs]::MarkDelete($h) }
            return
        }
        $len = [CheckupSafeFs]::GetSize($h)
        if ([CheckupSafeFs]::MarkDelete($h)) {
            $Stats.Files++
            $Stats.Bytes += $len
        } else {
            $Stats.Locked++
        }
    } catch {
        $Stats.Locked++
    } finally {
        $h.Dispose()
    }
}

function Remove-CheckupFsEntrySafe {
    # Quando o processo está elevado:
    #  - recusa qualquer item dentro de um perfil de usuário ($Stats.skippedProfile);
    #  - NÃO desce em subpastas cujo dono não seja SYSTEM/Administrators/TrustedInstaller
    #    (evita corrida de junction plantada por usuário comum, ex.: C:\Windows\Temp).
    #    Essas pastas são puladas inteiras e contadas em $Stats.skippedUntrusted.
    # Remoção por handle (bloco 0-bis); o caminho antigo abaixo é só fallback sem Add-Type.
    param(
        [System.IO.FileSystemInfo]$Item,
        [hashtable]$Stats,
        [switch]$FilesOnly
    )
    if ($null -eq $Item) { return }
    if ($null -eq $Stats) { $Stats = New-CheckupCleanStats }
    Initialize-CheckupCleanStats $Stats
    if ((Test-CheckupProcessElevated) -and (Test-CheckupPathInUserProfile -LiteralPath $Item.FullName)) {
        $Stats.skippedProfile++
        return
    }
    if (Initialize-CheckupSafeFsNative) {
        Remove-CheckupFsEntryByHandle -Item $Item -Stats $Stats -FilesOnly:$FilesOnly
        return
    }
    $isDir = ($Item -is [System.IO.DirectoryInfo])

    if (Test-CheckupFsReparsePoint $Item) {
        # Remove apenas o link; o destino nunca é tocado
        try {
            if ($isDir) {
                [System.IO.Directory]::Delete($Item.FullName, $false)
            } else {
                [System.IO.File]::Delete($Item.FullName)
            }
            $Stats.Links++
        } catch {
            $Stats.Locked++
        }
        return
    }

    if ($isDir) {
        if ((Test-CheckupProcessElevated) -and -not (Test-CheckupTrustedOwner -LiteralPath $Item.FullName)) {
            $Stats.skippedUntrusted++
            return
        }
        $children = @()
        try { $children = @($Item.GetFileSystemInfos()) } catch { $Stats.Locked++; return }
        foreach ($child in $children) {
            Remove-CheckupFsEntrySafe -Item $child -Stats $Stats -FilesOnly:$FilesOnly
        }
        if (-not $FilesOnly) {
            # Só remove se ficou vazio (arquivos em uso permanecem)
            try { [System.IO.Directory]::Delete($Item.FullName, $false) } catch {}
        }
        return
    }

    try {
        $len = $Item.Length
        # Fallback sem handle: rechecagem do atributo imediatamente antes da exclusão
        if (Test-CheckupFsReparsePoint $Item) {
            [System.IO.File]::Delete($Item.FullName)
            $Stats.Links++
            return
        }
        Remove-Item -LiteralPath $Item.FullName -Force -ErrorAction Stop
        $Stats.Files++
        $Stats.Bytes += $len
    } catch {
        $Stats.Locked++
    }
}

function Clear-CheckupDirectorySafe {
    # Esvazia o conteúdo de um diretório (mantém a raiz). Recusa a raiz se ela ou QUALQUER
    # ancestral até a raiz do volume for reparse point, e (elevado) se estiver num perfil.
    param(
        [string]$LiteralPath,
        [hashtable]$Stats,
        [string[]]$ExcludeNameLike = @(),
        [switch]$FilesOnly
    )
    if ([string]::IsNullOrWhiteSpace($LiteralPath)) { return }
    if ($null -eq $Stats) { $Stats = New-CheckupCleanStats }
    Initialize-CheckupCleanStats $Stats
    if (-not (Test-CheckupCleanRootAllowed -LiteralPath $LiteralPath -Stats $Stats)) { return }
    $root = New-Object System.IO.DirectoryInfo((Get-CheckupNormalizedPath $LiteralPath))
    if (-not $root.Exists) { return }   # é arquivo, não pasta
    if (Test-CheckupFsReparsePoint $root) { $Stats.skippedReparse++; return }

    $children = @()
    try { $children = @($root.GetFileSystemInfos()) } catch { $Stats.Locked++; return }
    foreach ($child in $children) {
        $skip = $false
        foreach ($pat in $ExcludeNameLike) {
            if ($child.Name -like $pat) { $skip = $true; break }
        }
        if ($skip) { continue }
        Remove-CheckupFsEntrySafe -Item $child -Stats $Stats -FilesOnly:$FilesOnly
    }
}

# ---------------------------------------------------------------------
# 0b. Pastas protegidas (somente SYSTEM + Administrators, sem herança)
#     Contrato público: New-CheckupSecureDirectory / Test-CheckupSecureDirectory
# ---------------------------------------------------------------------
$script:CheckupSidSystem = "S-1-5-18"
$script:CheckupSidAdmins = "S-1-5-32-544"

function Get-CheckupProgramDataRoot {
    $pd = [Environment]::GetFolderPath([Environment+SpecialFolder]::CommonApplicationData)
    if ([string]::IsNullOrWhiteSpace($pd)) { $pd = $env:ProgramData }
    if ([string]::IsNullOrWhiteSpace($pd)) { throw "não foi possível resolver %ProgramData%" }
    return [System.IO.Path]::GetFullPath($pd).TrimEnd('\')
}

function Get-CheckupPathAttributes {
    # Atributos do próprio item (não segue links). $null se nada existe no caminho;
    # qualquer outro erro é propagado (quem chama decide falhar fechado).
    param([string]$LiteralPath)
    try {
        return [System.IO.File]::GetAttributes($LiteralPath)
    } catch [System.IO.FileNotFoundException] {
        return $null
    } catch [System.IO.DirectoryNotFoundException] {
        return $null
    }
}

function Test-CheckupPathIsReparse {
    # Falha fechado: caminho inexistente ou ilegível => $true.
    param([string]$LiteralPath)
    try {
        $a = [System.IO.File]::GetAttributes($LiteralPath)
        return (($a -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
    } catch {
        return $true
    }
}

function Test-CheckupPathUnder {
    param([string]$Child, [string]$Parent)
    $p = $Parent.TrimEnd('\') + '\'
    return $Child.StartsWith($p, [System.StringComparison]::OrdinalIgnoreCase)
}

function Assert-CheckupAncestorsNotReparse {
    # Verifica cada ancestral do caminho até %ProgramData% (inclusive); fora do
    # ProgramData, até a raiz do volume. Lança erro se algum for reparse point.
    param([string]$FullPath)
    $pd = Get-CheckupProgramDataRoot
    $cur = [System.IO.Path]::GetDirectoryName($FullPath)
    while (-not [string]::IsNullOrEmpty($cur)) {
        if (Test-CheckupPathIsReparse $cur) {
            throw "o ancestral '$cur' é um reparse point (junction/symlink) ou não pôde ser verificado"
        }
        if ($cur.TrimEnd('\') -ieq $pd) { break }
        $parent = [System.IO.Path]::GetDirectoryName($cur)
        if ($parent -eq $cur) { break }
        $cur = $parent
    }
}

function New-CheckupSecureDirectorySecurity {
    $sec = New-Object System.Security.AccessControl.DirectorySecurity
    $sec.SetAccessRuleProtection($true, $false)
    $inh = [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit
    foreach ($sidText in @($script:CheckupSidSystem, $script:CheckupSidAdmins)) {
        $sid = New-Object System.Security.Principal.SecurityIdentifier($sidText)
        $rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
            $sid,
            [System.Security.AccessControl.FileSystemRights]::FullControl,
            $inh,
            [System.Security.AccessControl.PropagationFlags]::None,
            [System.Security.AccessControl.AccessControlType]::Allow)
        $sec.AddAccessRule($rule)
    }
    $sec.SetOwner((New-Object System.Security.Principal.SecurityIdentifier($script:CheckupSidAdmins)))
    return $sec
}

function Test-CheckupSecureAcl {
    # Função pura sobre um DirectorySecurity: dono SYSTEM/Administrators e ACL contendo
    # SOMENTE SYSTEM + Administrators com FullControl (ContainerInherit,ObjectInherit),
    # explícitas ou herdadas idênticas. Ambos os SIDs precisam estar presentes.
    param([System.Security.AccessControl.FileSystemSecurity]$Security)
    if ($null -eq $Security) { return $false }
    $owner = $Security.GetOwner([System.Security.Principal.SecurityIdentifier])
    if ($null -eq $owner -or @($script:CheckupSidSystem, $script:CheckupSidAdmins) -notcontains $owner.Value) { return $false }
    $expectedInh = [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit
    $full = [System.Security.AccessControl.FileSystemRights]::FullControl
    $seen = @{}
    $rules = @($Security.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))
    foreach ($r in $rules) {
        $sid = $r.IdentityReference.Value
        if (@($script:CheckupSidSystem, $script:CheckupSidAdmins) -notcontains $sid) { return $false }
        if ($r.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { return $false }
        if ($r.FileSystemRights -ne $full) { return $false }
        if ($r.InheritanceFlags -ne $expectedInh) { return $false }
        if ($r.PropagationFlags -ne [System.Security.AccessControl.PropagationFlags]::None) { return $false }
        $seen[$sid] = $true
    }
    return ($seen.ContainsKey($script:CheckupSidSystem) -and $seen.ContainsKey($script:CheckupSidAdmins))
}

function Test-CheckupSecureDirectory {
    # $true só se a pasta existe, não é reparse point (nem seus ancestrais até
    # %ProgramData%), o dono é Administrators/SYSTEM e a ACL tem só SYSTEM +
    # Administrators FullControl. Nunca lança: qualquer erro => $false.
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory = $true)][string]$Path)
    try {
        $full = [System.IO.Path]::GetFullPath($Path).TrimEnd('\')
        $attrs = Get-CheckupPathAttributes $full
        if ($null -eq $attrs) { return $false }
        if (($attrs -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { return $false }
        if (($attrs -band [System.IO.FileAttributes]::Directory) -eq 0) { return $false }
        Assert-CheckupAncestorsNotReparse -FullPath $full
        $sec = Get-CheckupFsSecurity -LiteralPath $full
        if (-not (Test-CheckupSecureAcl -Security $sec)) { return $false }
        # Revalida depois da leitura da ACL (troca por link entre as duas leituras)
        if (Test-CheckupPathIsReparse $full) { return $false }
        return $true
    } catch {
        return $false
    }
}

function New-CheckupSecureDirectory {
    # Cria (ou saneia) uma pasta acessível só por SYSTEM + Administrators, sem herança,
    # dono Administrators. Exige processo elevado. Retorna o caminho completo.
    #  - Já existe e é reparse point  -> remove só o link e recria.
    #  - Já existe com ACL/dono fora do padrão (ou é arquivo) -> renomeia para
    #    '<nome>.untrusted-<timestamp>' (rename não segue links) e recria.
    #  - Pai inexistente sob %ProgramData% -> cria o pai com esta mesma função.
    # No fim relê a ACL e lança erro se divergir.
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory = $true)][string]$Path)

    if (-not (Test-CheckupProcessElevated)) {
        throw "New-CheckupSecureDirectory exige PowerShell elevado (Administrador) para criar '$Path' com ACL restrita."
    }
    if ([string]::IsNullOrWhiteSpace($Path)) { throw "caminho vazio" }
    $full = [System.IO.Path]::GetFullPath($Path).TrimEnd('\')
    $parentPath = [System.IO.Path]::GetDirectoryName($full)
    if ([string]::IsNullOrEmpty($parentPath)) { throw "não é permitido proteger a raiz de um volume ('$full')" }

    $pd = Get-CheckupProgramDataRoot
    if ($null -eq (Get-CheckupPathAttributes $parentPath)) {
        if (Test-CheckupPathUnder -Child $parentPath -Parent $pd) {
            $null = New-CheckupSecureDirectory -Path $parentPath
        } else {
            throw "o diretório pai '$parentPath' não existe"
        }
    }

    for ($attempt = 1; $attempt -le 3; $attempt++) {
        Assert-CheckupAncestorsNotReparse -FullPath $full

        $attrs = Get-CheckupPathAttributes $full
        if ($null -ne $attrs) {
            $isReparse = (($attrs -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
            $isDir = (($attrs -band [System.IO.FileAttributes]::Directory) -ne 0)
            if ($isReparse) {
                # Remove apenas o link (Delete não recursivo não toca o destino)
                if ($isDir) { [System.IO.Directory]::Delete($full, $false) } else { [System.IO.File]::Delete($full) }
            } elseif (-not $isDir) {
                $q = "$full.untrusted-" + (Get-Date -Format "yyyyMMddHHmmssfff")
                [System.IO.File]::Move($full, $q)
            } elseif (Test-CheckupSecureDirectory -Path $full) {
                return $full
            } else {
                $q = "$full.untrusted-" + (Get-Date -Format "yyyyMMddHHmmssfff")
                [System.IO.Directory]::Move($full, $q)
            }
        }

        $sec = New-CheckupSecureDirectorySecurity
        $createWithSec = [System.IO.Directory].GetMethod('CreateDirectory', [type[]]@([string], [System.Security.AccessControl.DirectorySecurity]))
        if ($null -ne $createWithSec) {
            $null = [System.IO.Directory]::CreateDirectory($full, $sec)
        } else {
            [System.IO.FileSystemAclExtensions]::CreateDirectory($sec, $full)
        }

        # Releitura obrigatória: se alguém recriou a pasta no meio, a ACL não será a nossa.
        if (Test-CheckupSecureDirectory -Path $full) { return $full }
    }
    throw "a ACL de '$full' diverge do padrão protegido (SYSTEM + Administrators) após a criação"
}

# ---------------------------------------------------------------------
# 1. Limpeza de Caches de Navegadores Web, GPU Shaders e Delivery Optimization
# ---------------------------------------------------------------------
function Invoke-CheckupBrowserCleanup {
    [CmdletBinding()]
    param(
        [switch]$IncludeHistory = $false,
        [switch]$IncludeShaderAndDOCache = $true
    )

    Assert-CheckupProfileRoutineNotElevated "A limpeza de navegadores"
    Write-RoutineLog "running" "Verificando se há navegadores em execução..." 10
    $browserProcesses = @("chrome", "msedge", "brave", "opera", "vivaldi", "firefox")
    $running = Get-Process -Name $browserProcesses -ErrorAction SilentlyContinue
    if ($running) {
        $pNames = ($running | Select-Object -ExpandProperty ProcessName -Unique) -join ", "
        Write-RoutineLog "running" "Navegadores em execução detectados ($pNames). Limpando arquivos desbloqueados..." 20
    }

    $browserTargets = [System.Collections.Generic.List[string]]@(
        # Microsoft Edge
        "$env:LOCALAPPDATA\Microsoft\Edge\User Data\*\Cache\Cache_Data",
        "$env:LOCALAPPDATA\Microsoft\Edge\User Data\*\Code Cache",
        "$env:LOCALAPPDATA\Microsoft\Edge\User Data\*\GPUCache",
        "$env:LOCALAPPDATA\Microsoft\Edge\User Data\*\DawnCache",
        "$env:LOCALAPPDATA\Microsoft\Edge\User Data\Crashpad\reports",
        # Google Chrome
        "$env:LOCALAPPDATA\Google\Chrome\User Data\*\Cache\Cache_Data",
        "$env:LOCALAPPDATA\Google\Chrome\User Data\*\Code Cache",
        "$env:LOCALAPPDATA\Google\Chrome\User Data\*\GPUCache",
        "$env:LOCALAPPDATA\Google\Chrome\User Data\*\DawnCache",
        "$env:LOCALAPPDATA\Google\Chrome\User Data\Crashpad\reports",
        # Brave Browser
        "$env:LOCALAPPDATA\BraveSoftware\Brave-Browser\User Data\*\Cache\Cache_Data",
        "$env:LOCALAPPDATA\BraveSoftware\Brave-Browser\User Data\*\Code Cache",
        "$env:LOCALAPPDATA\BraveSoftware\Brave-Browser\User Data\*\GPUCache",
        # Opera / Opera GX
        "$env:APPDATA\Opera Software\Opera Stable\Cache",
        "$env:APPDATA\Opera Software\Opera GX Stable\Cache",
        # Mozilla Firefox
        "$env:LOCALAPPDATA\Mozilla\Firefox\Profiles\*\cache2\entries",
        "$env:LOCALAPPDATA\Mozilla\Firefox\Profiles\*\startupCache"
    )

    # Caches de GPU (perfil). O cache do Delivery Optimization (%WINDIR%) saiu daqui: é pasta do
    # sistema e exige admin; agora roda em 'temp -Modo system' (Invoke-CheckupDeliveryOptimizationCleanup).
    if ($IncludeShaderAndDOCache) {
        $shaderTargets = @(
            "$env:LOCALAPPDATA\D3DSCache\*",
            "$env:LOCALAPPDATA\NVIDIA\DXCache\*",
            "$env:LOCALAPPDATA\NVIDIA\GLCache\*",
            "$env:LOCALAPPDATA\AMD\DxCache\*",
            "$env:LOCALAPPDATA\AMD\GLCache\*"
        )
        foreach ($st in $shaderTargets) {
            $browserTargets.Add($st)
        }
    }

    $stats = New-CheckupCleanStats

    foreach ($pattern in $browserTargets) {
        # Curingas resolvidos sem seguir links: a base fixa e todos os ancestrais são verificados
        # (falha fechado) e cada nível é enumerado com GetFileSystemInfos(), sem reparse points.
        foreach ($item in @(Resolve-CheckupCleanTargets -Pattern $pattern -Stats $stats)) {
            if ($item -is [System.IO.DirectoryInfo]) {
                Clear-CheckupDirectorySafe -LiteralPath $item.FullName -Stats $stats -FilesOnly
            } else {
                Remove-CheckupFsEntrySafe -Item $item -Stats $stats -FilesOnly
            }
        }
    }

    $mbReclaimed = [math]::Round($stats.Bytes / 1MB, 2)
    $doneMsg = "Caches de navegadores e GPU Shaders limpos! Liberados aprox. $mbReclaimed MB em $($stats.Files) arquivos residuais ($($stats.Locked) em uso ignorados com segurança)."
    if ($stats.skippedReparse -gt 0) { $doneMsg += " $($stats.skippedReparse) alvo(s) pulado(s) por ter junction/symlink no caminho." }
    Write-RoutineLog "done" $doneMsg 100 -metricDeltaMB $mbReclaimed -itemsAffected $stats.Files
}
Set-Alias -Name Invoke-CheckupAppCacheClean -Value Invoke-CheckupBrowserCleanup -ErrorAction SilentlyContinue

function Invoke-CheckupDeliveryOptimizationCleanup {
    # Cache do Delivery Optimization (%WINDIR%\SoftwareDistribution\DeliveryOptimization).
    # Pasta do sistema: só roda elevado. Não loga; acumula em $Stats (usado por 'temp -Modo system').
    param([hashtable]$Stats)
    if ($null -eq $Stats) { $Stats = New-CheckupCleanStats }
    Initialize-CheckupCleanStats $Stats
    if (-not (Test-CheckupProcessElevated)) { return }
    Clear-CheckupDirectorySafe -LiteralPath (Join-Path $env:SystemRoot "SoftwareDistribution\DeliveryOptimization") -Stats $Stats -FilesOnly
    if (Get-Command Delete-DeliveryOptimizationCache -ErrorAction SilentlyContinue) {
        try { Delete-DeliveryOptimizationCache -Force -ErrorAction SilentlyContinue | Out-Null } catch {}
    }
}


# ---------------------------------------------------------------------
# 2. Limpeza do Histórico do Explorer, MRU e Documentos Recentes
# ---------------------------------------------------------------------
function Invoke-CheckupExplorerMRUCleanup {
    Assert-CheckupProfileRoutineNotElevated "A limpeza do histórico do Explorer"
    Write-RoutineLog "running" "Limpando atalhos recentes e Jump Lists do Windows Explorer (preservando Acesso Rápido)..." 20

    $recentPaths = @(
        "$env:APPDATA\Microsoft\Windows\Recent",
        "$env:APPDATA\Microsoft\Windows\Recent\AutomaticDestinations",
        "$env:APPDATA\Microsoft\Windows\Recent\CustomDestinations"
    )

    $stats = New-CheckupCleanStats
    # GUID das pastas fixadas no Acesso Rápido (Quick Access Pinned Folders) do Windows 10/11
    $pinnedQuickAccessFile = "f01b4d95cf55d32a.automaticDestinations-ms"

    foreach ($rp in $recentPaths) {
        if (-not (Test-CheckupCleanRootAllowed -LiteralPath $rp -Stats $stats)) { continue }
        $di = New-Object System.IO.DirectoryInfo((Get-CheckupNormalizedPath $rp))
        if (-not $di.Exists) { continue }
        $files = @()
        try { $files = @($di.GetFiles()) } catch { $stats.Locked++; continue }
        foreach ($item in $files) {
            if ($item.Name -ieq $pinnedQuickAccessFile) { continue }
            Remove-CheckupFsEntrySafe -Item $item -Stats $stats -FilesOnly
        }
    }
    $reclaimedBytes = $stats.Bytes
    $deletedFiles = $stats.Files

    Write-RoutineLog "running" "Removendo históricos de comandos e caixas de diálogo do Registro..." 60

    $mruKeys = @(
        "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\RunMRU",
        "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\TypedPaths",
        "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\WordWheelQuery",
        "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\ComDlg32\LastVisitedPidlMRU",
        "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\ComDlg32\OpenSavePidlMRU",
        "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\ComDlg32\CIDSizeMRU"
    )

    foreach ($k in $mruKeys) {
        if (Test-Path -LiteralPath $k) {
            try {
                $rk = Get-Item -LiteralPath $k -ErrorAction Stop
                foreach ($vn in $rk.GetValueNames()) {
                    if ([string]::IsNullOrEmpty($vn)) { continue }
                    Remove-ItemProperty -LiteralPath $k -Name $vn -Force -ErrorAction SilentlyContinue
                }
            } catch {}
        }
    }

    # RecentDocs (remove e recria vazio)
    $recentDocsKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\RecentDocs"
    if (Test-Path -LiteralPath $recentDocsKey) {
        try {
            Remove-Item -LiteralPath $recentDocsKey -Recurse -Force -ErrorAction SilentlyContinue
            New-Item -Path $recentDocsKey -Force -ErrorAction SilentlyContinue | Out-Null
        } catch {}
    }

    $mbReclaimed = [math]::Round($reclaimedBytes / 1MB, 2)
    Write-RoutineLog "done" "Histórico do Explorer, Jump Lists e MRU limpos ($deletedFiles arquivos, $mbReclaimed MB liberados; itens fixados preservados)!" 100 -metricDeltaMB $mbReclaimed -itemsAffected $deletedFiles
}
Set-Alias -Name Invoke-CheckupPrivacySweep -Value Invoke-CheckupExplorerMRUCleanup -ErrorAction SilentlyContinue


# ---------------------------------------------------------------------
# 3. Limpeza de Miniaturas e Ícones (Thumbcache / IconCache)
# ---------------------------------------------------------------------
function Invoke-CheckupThumbcacheCleanup {
    # Sem elevação: os caches ficam no perfil, e um explorer.exe relançado por processo
    # elevado herdaria o token de Administrador.
    Assert-CheckupProfileRoutineNotElevated "A limpeza de miniaturas"
    Write-RoutineLog "running" "Parando o Explorador de Arquivos para liberar travas de miniaturas..." 30
    Stop-Process -Name explorer -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 800

    Write-RoutineLog "running" "Excluindo bancos de dados thumbcache_*.db e iconcache_*.db..." 60
    $stats = New-CheckupCleanStats
    $explorerCacheDir = "$env:LOCALAPPDATA\Microsoft\Windows\Explorer"
    if (Test-CheckupCleanRootAllowed -LiteralPath $explorerCacheDir -Stats $stats) {
        $di = New-Object System.IO.DirectoryInfo((Get-CheckupNormalizedPath $explorerCacheDir))
        $files = @()
        if ($di.Exists) { try { $files = @($di.GetFiles()) } catch { $stats.Locked++ } }
        foreach ($f in $files) {
            if (($f.Name -like "thumbcache_*.db") -or ($f.Name -like "iconcache_*.db")) {
                Remove-CheckupFsEntrySafe -Item $f -Stats $stats -FilesOnly
            }
        }
    }

    $legacyIconCache = "$env:LOCALAPPDATA\IconCache.db"
    if ((Test-CheckupCleanRootAllowed -LiteralPath $legacyIconCache -Stats $stats) -and [System.IO.File]::Exists($legacyIconCache)) {
        Remove-CheckupFsEntrySafe -Item (New-Object System.IO.FileInfo($legacyIconCache)) -Stats $stats -FilesOnly
    }

    Write-RoutineLog "running" "Reiniciando o Explorador de Arquivos..." 85
    Start-Process explorer.exe
    Start-Sleep -Milliseconds 1000

    $mb = [math]::Round($stats.Bytes / 1MB, 2)
    Write-RoutineLog "done" "Cache de miniaturas e ícones esvaziado e regenerado com sucesso ($($stats.Files) arquivo(s), $mb MB; $($stats.Locked) em uso ignorado(s))!" 100 -metricDeltaMB $mb -itemsAffected $stats.Files
}


# ---------------------------------------------------------------------
# 4. Scanner e Limpador de Registro Órfão (Registry Cleaner)
#    Padrão: SCAN (somente leitura). Remoção só com -DryRun:$false
#    (ExecutarRotina.ps1 -Rotina regclean -Modo apply -ItemsFile <json>), e só
#    da interseção entre o scan atual e os itens aprovados na prévia, sempre
#    depois de exportar cada chave inteira com reg.exe export.
# ---------------------------------------------------------------------

# Categorias auditadas. É também a whitelist do restore: nada fora daqui é restaurado.
#   Scope 'Values'  -> registros são valores dentro da própria chave
#   Scope 'SubKeys' -> registros são subchaves diretas da chave (removidas inteiras)
$script:CheckupRegAuditMap = @(
    @{ Category = "SharedDLLs";      Scope = "Values";  Key = "HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\SharedDLLs" },
    @{ Category = "SharedDLLs";      Scope = "Values";  Key = "HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\SharedDLLs" },
    @{ Category = "AppPaths";        Scope = "SubKeys"; Key = "HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths" },
    @{ Category = "AppPaths";        Scope = "SubKeys"; Key = "HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths" },
    @{ Category = "AppPaths";        Scope = "SubKeys"; Key = "HKEY_CURRENT_USER\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths" },
    @{ Category = "MuiCache";        Scope = "Values";  Key = "HKEY_CURRENT_USER\Software\Classes\Local Settings\Software\Microsoft\Windows\Shell\MuiCache" },
    @{ Category = "AppCompatLayers"; Scope = "Values";  Key = "HKEY_CURRENT_USER\Software\Microsoft\Windows NT\CurrentVersion\AppCompatFlags\Layers" },
    @{ Category = "AppCompatLayers"; Scope = "Values";  Key = "HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion\AppCompatFlags\Layers" },
    @{ Category = "FirewallRules";   Scope = "Values";  Key = "HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\FirewallRules" },
    @{ Category = "Uninstall";       Scope = "SubKeys"; Key = "HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall" },
    @{ Category = "Uninstall";       Scope = "SubKeys"; Key = "HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall" },
    @{ Category = "Uninstall";       Scope = "SubKeys"; Key = "HKEY_CURRENT_USER\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall" }
)
$script:CheckupRegPreviewLimit = 500
# Backups do Registro ficam numa pasta protegida (só SYSTEM + Administrators).
# A pasta antiga em %LOCALAPPDATA% é gravável pelo usuário comum e NÃO é mais restaurada.
$script:CheckupRegBackupDir = $null
try { $script:CheckupRegBackupDir = Join-Path (Get-CheckupProgramDataRoot) "CheckUP\Backups\Registry" } catch {}
$script:CheckupLegacyRegBackupDir = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA "CheckUP\Backups\Registry" } else { $null }
$script:CheckupDriveCache = @{}

function Initialize-CheckupRegBackupDir {
    # Cria/saneia %ProgramData%\CheckUP\Backups\Registry nível a nível com ACL protegida.
    if ([string]::IsNullOrWhiteSpace($script:CheckupRegBackupDir)) { throw "pasta de backups do Registro indefinida (%ProgramData% ausente)" }
    $pd = Get-CheckupProgramDataRoot
    $null = New-CheckupSecureDirectory -Path (Join-Path $pd "CheckUP")
    $null = New-CheckupSecureDirectory -Path (Join-Path $pd "CheckUP\Backups")
    return (New-CheckupSecureDirectory -Path $script:CheckupRegBackupDir)
}

# Backups do HKCU (regclean -Modo applyuser): pasta do PRÓPRIO usuário, usada só sem elevação.
# Pasta separada da antiga %LOCALAPPDATA%\CheckUP\Backups\Registry (legado, nunca restaurado).
# Não há fronteira de privilégio aqui (quem grava na pasta já pode alterar o próprio HKCU);
# as checagens (cadeia sem reparse point, SHA-256, whitelist, cabeçalhos) protegem contra
# arquivo corrompido, trocado ou fora do escopo, e nunca deixam restaurar HKLM.
function Get-CheckupUserRegBackupDir {
    $la = $env:LOCALAPPDATA
    if ([string]::IsNullOrWhiteSpace($la)) { $la = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData) }
    if ([string]::IsNullOrWhiteSpace($la)) { throw "não foi possível resolver %LOCALAPPDATA%" }
    return (Join-Path ([System.IO.Path]::GetFullPath($la).TrimEnd('\')) "CheckUP\Backups\RegistryUser")
}

function Assert-CheckupUserRegBackupDirSafe {
    # A pasta e todos os ancestrais até a raiz do volume existem e não são reparse points.
    param([string]$Dir)
    if (-not (Test-CheckupPathChainSafe -LiteralPath $Dir)) {
        throw "a pasta de backups do HKCU ('$Dir') ou um ancestral é junction/symlink ou ilegível"
    }
    if (-not [System.IO.Directory]::Exists($Dir)) { throw "a pasta de backups do HKCU não é uma pasta" }
}

function Initialize-CheckupUserRegBackupDir {
    if (Test-CheckupProcessElevated) { throw "processo elevado não grava backups no perfil do usuário" }
    $dir = Get-CheckupUserRegBackupDir
    $la = [System.IO.Path]::GetDirectoryName([System.IO.Path]::GetDirectoryName([System.IO.Path]::GetDirectoryName($dir)))
    if (-not (Test-CheckupPathChainSafe -LiteralPath $la)) { throw "%LOCALAPPDATA% ('$la') ou um ancestral é junction/symlink ou não existe" }
    # Cria nível a nível conferindo cada um (nunca atravessa link criado no meio)
    $cur = $la
    foreach ($part in @("CheckUP", "Backups", "RegistryUser")) {
        $cur = Join-Path $cur $part
        if (-not [System.IO.Directory]::Exists($cur)) { $null = [System.IO.Directory]::CreateDirectory($cur) }
        if (Test-CheckupPathIsReparse $cur) { throw "'$cur' é junction/symlink" }
    }
    Assert-CheckupUserRegBackupDirSafe -Dir $dir
    return $dir
}

function Get-CheckupFileSha256 {
    param([string]$LiteralPath)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $fs = New-Object System.IO.FileStream($LiteralPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)
        try {
            return ([System.BitConverter]::ToString($sha.ComputeHash($fs)) -replace '-', '').ToLowerInvariant()
        } finally { $fs.Dispose() }
    } finally { $sha.Dispose() }
}

function Test-CheckupLegacyRegBackupsPresent {
    if ([string]::IsNullOrWhiteSpace($script:CheckupLegacyRegBackupDir)) { return $false }
    try {
        if (-not [System.IO.Directory]::Exists($script:CheckupLegacyRegBackupDir)) { return $false }
        return (@([System.IO.Directory]::GetFiles($script:CheckupLegacyRegBackupDir, "reg_backup_*")).Count -gt 0)
    } catch { return $false }
}

function Get-CheckupRegistryView {
    if ([Environment]::Is64BitOperatingSystem) { return [Microsoft.Win32.RegistryView]::Registry64 }
    return [Microsoft.Win32.RegistryView]::Default
}

function Open-CheckupRegistryKey {
    # Abre uma chave pelo caminho nativo (HKEY_LOCAL_MACHINE\...), sempre na visão 64 bits em SO 64 bits.
    param(
        [string]$NativePath,
        [switch]$Writable,
        [switch]$Create
    )
    if ([string]::IsNullOrWhiteSpace($NativePath)) { return $null }
    $sep = $NativePath.IndexOf('\')
    $hiveName = if ($sep -lt 0) { $NativePath } else { $NativePath.Substring(0, $sep) }
    $subPath = if ($sep -lt 0) { "" } else { $NativePath.Substring($sep + 1) }

    $hive = $null
    switch ($hiveName.ToUpperInvariant()) {
        "HKEY_LOCAL_MACHINE" { $hive = [Microsoft.Win32.RegistryHive]::LocalMachine }
        "HKEY_CURRENT_USER"  { $hive = [Microsoft.Win32.RegistryHive]::CurrentUser }
    }
    if ($null -eq $hive) { return $null }

    $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, (Get-CheckupRegistryView))
    if ([string]::IsNullOrEmpty($subPath)) { return $base }
    try {
        if ($Create) { return $base.CreateSubKey($subPath) }
        return $base.OpenSubKey($subPath, [bool]$Writable)
    } finally {
        $base.Dispose()
    }
}

function Resolve-CheckupExecutablePath {
    param([string]$RawPath)
    if ([string]::IsNullOrWhiteSpace($RawPath)) { return $null }

    $expanded = [Environment]::ExpandEnvironmentVariables($RawPath.Trim())
    if ($expanded -match '^"([^"]+)"') {
        return $Matches[1].Trim()
    }
    if ($expanded -match '^([a-zA-Z]:\\.+?\.(?:exe|dll|msc|bat|cmd|scr|cpl))(?:\s|$|\.)') {
        return $Matches[1].Trim()
    }
    return $expanded.Trim('"')
}

function Test-CheckupPathMissingOnFixedVolume {
    # $true SOMENTE quando o caminho é de unidade local fixa, presente e pronta, e o arquivo não existe.
    # Volumes ausentes, removíveis, de rede, caminhos inválidos ou erros => $false (não é órfão).
    param([string]$Path)
    if ([string]::IsNullOrWhiteSpace($Path)) { return $false }
    if ($Path -notmatch '^[a-zA-Z]:\\') { return $false }
    if ($Path.IndexOfAny([System.IO.Path]::GetInvalidPathChars()) -ge 0) { return $false }

    $root = $null
    try { $root = [System.IO.Path]::GetPathRoot($Path) } catch { return $false }
    if ([string]::IsNullOrWhiteSpace($root)) { return $false }
    $rootKey = $root.ToUpperInvariant()

    if (-not $script:CheckupDriveCache.ContainsKey($rootKey)) {
        $usable = $false
        try {
            $di = New-Object System.IO.DriveInfo($rootKey)
            $usable = ($di.IsReady -and $di.DriveType -eq [System.IO.DriveType]::Fixed -and [System.IO.Directory]::Exists($rootKey))
        } catch {
            $usable = $false
        }
        $script:CheckupDriveCache[$rootKey] = $usable
    }
    if (-not $script:CheckupDriveCache[$rootKey]) { return $false }

    try {
        return (-not (Test-Path -LiteralPath $Path -ErrorAction Stop))
    } catch {
        return $false
    }
}

function ConvertTo-CheckupRegSerializable {
    # Converte o valor lido do registro para algo que o JSON preserva sem perda.
    param($Value, [string]$Kind)
    if ($null -eq $Value) { return $null }
    switch ($Kind) {
        "Binary"      { return [Convert]::ToBase64String([byte[]]$Value) }
        "MultiString" { return @([string[]]$Value) }
        "DWord"       { return [int]$Value }
        "QWord"       { return [long]$Value }
        default       { return [string]$Value }
    }
}

function Format-CheckupRegDisplayValue {
    param($Value, [string]$Kind)
    if ($null -eq $Value) { return "" }
    $text = switch ($Kind) {
        "Binary"      { "(binário, $(([byte[]]$Value).Length) bytes)" }
        "MultiString" { (@([string[]]$Value) -join "; ") }
        default       { [string]$Value }
    }
    if ($text.Length -gt 260) { $text = $text.Substring(0, 257) + "..." }
    return $text
}

function New-CheckupRegRecord {
    param(
        [string]$Category,
        [string]$Key,
        [string]$Scope,
        [string]$ValueName = "",
        $Value = $null,
        [string]$Kind = ""
    )
    $display = if ($Scope -eq "Key") { "(Key)" } elseif ([string]::IsNullOrEmpty($ValueName)) { "(default)" } else { $ValueName }
    return [PSCustomObject]@{
        Category     = $Category
        Key          = $Key
        Scope        = $Scope
        Name         = $display
        ValueName    = $ValueName
        Kind         = $Kind
        Value        = (ConvertTo-CheckupRegSerializable $Value $Kind)
        DisplayValue = (Format-CheckupRegDisplayValue $Value $Kind)
        RegFile      = $null
    }
}

function Get-CheckupRegValueSafe {
    param([Microsoft.Win32.RegistryKey]$RegKey, [string]$ValueName)
    try {
        $v = $RegKey.GetValue($ValueName, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        $k = [string]$RegKey.GetValueKind($ValueName)
        return @{ Value = $v; Kind = $k }
    } catch {
        return $null
    }
}

# Limite de itens aprovados aceitos num -ItemsFile (a prévia envia no máximo CheckupRegPreviewLimit)
$script:CheckupRegApprovedMax = 5000

function Get-CheckupRegMatchKey {
    # Identidade de um item para a interseção prévia x scan: category + key + name (comparação ordinal)
    param([string]$Category, [string]$Key, [string]$Name)
    return "$Category`n$Key`n$Name"
}

function Read-CheckupApprovedRegItems {
    # Lê o JSON de itens aprovados na prévia. Contrato:
    #   { "format": "checkup-regclean-approved", "version": 1,
    #     "items": [ { "category": "...", "key": "HKEY_...\\...", "name": "..." }, ... ] }
    # Retorna @{ Items = [PSCustomObject[]] (category/key/name válidos e únicos); Invalid = int }.
    # Lança exceção se o arquivo for ilegível, fora do contrato, vazio ou grande demais.
    param([string]$LiteralPath)
    $info = New-Object System.IO.FileInfo($LiteralPath)
    if (-not $info.Exists) { throw "arquivo não encontrado" }
    if ($info.Length -gt 8MB) { throw "arquivo grande demais" }
    $raw = [System.IO.File]::ReadAllText($LiteralPath, [System.Text.Encoding]::UTF8)
    return (ConvertFrom-CheckupApprovedRegJson -Json $raw)
}

function ConvertFrom-CheckupApprovedRegJson {
    # Mesmo contrato de Read-CheckupApprovedRegItems, a partir do texto JSON já em memória
    # (ExecutarRotina.ps1 lê -ItemsB64 / -ItemsFile uma única vez e confere o SHA-256 antes).
    param([AllowEmptyString()][AllowNull()][string]$Json)
    if ($null -ne $Json -and $Json.Length -gt 8MB) { throw "JSON grande demais" }
    $raw = if ($null -ne $Json) { $Json.TrimStart([char]0xFEFF) } else { "" }
    if ([string]::IsNullOrWhiteSpace($raw)) { throw "arquivo vazio" }
    $doc = $raw | ConvertFrom-Json -ErrorAction Stop
    if ($null -eq $doc -or $doc -is [array]) { throw "o JSON precisa ser um objeto" }
    if ([string]$doc.format -ne "checkup-regclean-approved") { throw "campo 'format' inválido" }
    if ([int]$doc.version -ne 1) { throw "versão não suportada" }
    if ($null -eq $doc.PSObject.Properties['items']) { throw "campo 'items' ausente" }
    $list = @($doc.items)
    if ($list.Count -eq 0) { throw "nenhum item aprovado" }
    if ($list.Count -gt $script:CheckupRegApprovedMax) { throw "mais de $($script:CheckupRegApprovedMax) itens" }

    $validCategories = @($script:CheckupRegAuditMap | ForEach-Object { $_.Category } | Select-Object -Unique)
    $seen = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::Ordinal)
    $items = [System.Collections.Generic.List[PSCustomObject]]::new()
    $invalid = 0
    foreach ($it in $list) {
        $cat = $null; $key = $null; $name = $null
        if ($null -ne $it -and $it -isnot [string] -and $it -isnot [array]) {
            $cat = $it.category; $key = $it.key; $name = $it.name
        }
        if ($cat -isnot [string] -or $key -isnot [string] -or $name -isnot [string] -or
            ($validCategories -cnotcontains $cat) -or
            ($key -notmatch '^(HKEY_LOCAL_MACHINE|HKEY_CURRENT_USER)\\.+') -or
            [string]::IsNullOrEmpty($name)) {
            $invalid++
            continue
        }
        if ($seen.Add((Get-CheckupRegMatchKey $cat $key $name))) {
            $items.Add([PSCustomObject]@{ category = $cat; key = $key; name = $name })
        }
    }
    return @{ Items = @($items); Invalid = $invalid }
}

function Select-CheckupApprovedRegRecords {
    # Função pura: interseção (category+key+name) entre os registros do scan atual e os aprovados.
    # Aprovados que não existem mais e registros novos não aprovados ficam de fora.
    # Retorna @{ Selected = [object[]]; IgnoredApproved = int; NotApproved = int }.
    param(
        [object[]]$Records = @(),
        [object[]]$Approved = @()
    )
    $approvedSet = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::Ordinal)
    foreach ($a in @($Approved)) {
        if ($null -eq $a) { continue }
        [void]$approvedSet.Add((Get-CheckupRegMatchKey ([string]$a.category) ([string]$a.key) ([string]$a.name)))
    }
    $matchedSet = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::Ordinal)
    $selected = [System.Collections.Generic.List[object]]::new()
    $notApproved = 0
    foreach ($r in @($Records)) {
        if ($null -eq $r) { continue }
        $mk = Get-CheckupRegMatchKey ([string]$r.Category) ([string]$r.Key) ([string]$r.Name)
        if ($approvedSet.Contains($mk)) {
            $selected.Add($r)
            [void]$matchedSet.Add($mk)
        } else {
            $notApproved++
        }
    }
    return @{
        Selected        = @($selected)
        IgnoredApproved = ($approvedSet.Count - $matchedSet.Count)
        NotApproved     = $notApproved
    }
}

function Invoke-CheckupRegistryCleaner {
    [CmdletBinding()]
    param(
        [Alias("ScanOnly")]
        [switch]$DryRun = $true,

        # Obrigatório quando -DryRun:$false: resultado de Read-CheckupApprovedRegItems
        [hashtable]$ApprovedItems = $null,

        # Só vale para o apply. Machine = HKLM (elevado, -Modo apply);
        # User = HKCU (SEM elevação, -Modo applyuser; backup em %LOCALAPPDATA%).
        [ValidateSet("Machine", "User")]
        [string]$Hive = "Machine"
    )

    $isUserHive = ($Hive -eq "User")
    if (-not $DryRun) {
        if ($null -eq $ApprovedItems -or $null -eq $ApprovedItems.Items) {
            Write-RoutineLog "error" "Limpeza de Registro recusada: nenhuma lista de itens aprovados foi informada. Nada foi removido." 100 -exitCode 2
            exit 2
        }
        if ($isUserHive) {
            if (Test-CheckupAdminPrivilege) {
                Write-RoutineLog "error" "A limpeza do Registro do usuário (HKCU) precisa rodar SEM elevação (não use 'Executar como Administrador'). Nada foi alterado." 100 -requiresNoAdmin $true -exitCode 6
                exit 6
            }
        } elseif (-not (Test-CheckupAdminPrivilege)) {
            Write-RoutineLog "error" "Elevação UAC necessária: a remoção de entradas do Registro (-Modo apply) exige Administrador." 100 -requiresAdmin $true -exitCode 5
            exit 5
        }
    }

    $records = [System.Collections.Generic.List[PSCustomObject]]::new()
    $modeLabel = if ($DryRun) { "Prévia (somente leitura)" } elseif ($isUserHive) { "Limpeza do HKCU" } else { "Limpeza" }

    foreach ($entry in $script:CheckupRegAuditMap) {
        # Apply do usuário: só audita as chaves do HKCU (as do HKLM nem são abertas)
        if ($isUserHive -and -not $DryRun -and $entry.Key -notmatch '^HKEY_CURRENT_USER\\') { continue }
        $rk = $null
        try { $rk = Open-CheckupRegistryKey -NativePath $entry.Key } catch { $rk = $null }
        if ($null -eq $rk) { continue }

        try {
            switch ($entry.Category) {
                "SharedDLLs" {
                    Write-RoutineLog "running" "$($modeLabel): auditando SharedDLLs ausentes no disco..." 15
                    foreach ($vn in $rk.GetValueNames()) {
                        if ([string]::IsNullOrEmpty($vn)) { continue }
                        $dllPath = Resolve-CheckupExecutablePath $vn
                        if (Test-CheckupPathMissingOnFixedVolume $dllPath) {
                            $rv = Get-CheckupRegValueSafe $rk $vn
                            if ($rv) { $records.Add((New-CheckupRegRecord -Category $entry.Category -Key $entry.Key -Scope "Value" -ValueName $vn -Value $rv.Value -Kind $rv.Kind)) }
                        }
                    }
                }

                "AppPaths" {
                    Write-RoutineLog "running" "$($modeLabel): auditando caminhos de aplicações (App Paths) órfãos..." 35
                    foreach ($skName in $rk.GetSubKeyNames()) {
                        $sk = $null
                        try { $sk = $rk.OpenSubKey($skName, $false) } catch { $sk = $null }
                        if ($null -eq $sk) { continue }
                        try {
                            $defVal = $sk.GetValue("", $null)
                            if ($defVal) {
                                $cleanTarget = Resolve-CheckupExecutablePath ([string]$defVal)
                                if (Test-CheckupPathMissingOnFixedVolume $cleanTarget) {
                                    $records.Add((New-CheckupRegRecord -Category $entry.Category -Key "$($entry.Key)\$skName" -Scope "Key" -Value ([string]$defVal) -Kind "String"))
                                }
                            }
                        } finally { $sk.Dispose() }
                    }
                }

                "MuiCache" {
                    Write-RoutineLog "running" "$($modeLabel): auditando trilhas do MuiCache..." 50
                    foreach ($vn in $rk.GetValueNames()) {
                        if ($vn -match '^([a-zA-Z]:\\.+?\.(?:exe|msc|bat|cmd|dll))(\.|$)') {
                            $filePath = Resolve-CheckupExecutablePath $Matches[1]
                            if (Test-CheckupPathMissingOnFixedVolume $filePath) {
                                $rv = Get-CheckupRegValueSafe $rk $vn
                                if ($rv) { $records.Add((New-CheckupRegRecord -Category $entry.Category -Key $entry.Key -Scope "Value" -ValueName $vn -Value $rv.Value -Kind $rv.Kind)) }
                            }
                        }
                    }
                }

                "AppCompatLayers" {
                    Write-RoutineLog "running" "$($modeLabel): auditando AppCompatFlags\Layers..." 60
                    foreach ($vn in $rk.GetValueNames()) {
                        if ([string]::IsNullOrEmpty($vn)) { continue }
                        $exePath = Resolve-CheckupExecutablePath $vn
                        if (Test-CheckupPathMissingOnFixedVolume $exePath) {
                            $rv = Get-CheckupRegValueSafe $rk $vn
                            if ($rv) { $records.Add((New-CheckupRegRecord -Category $entry.Category -Key $entry.Key -Scope "Value" -ValueName $vn -Value $rv.Value -Kind $rv.Kind)) }
                        }
                    }
                }

                "FirewallRules" {
                    Write-RoutineLog "running" "$($modeLabel): auditando regras de firewall de programas inexistentes..." 70
                    foreach ($vn in $rk.GetValueNames()) {
                        if ([string]::IsNullOrEmpty($vn)) { continue }
                        $rv = Get-CheckupRegValueSafe $rk $vn
                        if (-not $rv) { continue }
                        $ruleVal = [string]$rv.Value
                        if ($ruleVal -match '\|App=([^|]+)\|') {
                            $rawApp = $Matches[1]
                            if ($rawApp -ne "System") {
                                $appPath = Resolve-CheckupExecutablePath $rawApp
                                if (Test-CheckupPathMissingOnFixedVolume $appPath) {
                                    $records.Add((New-CheckupRegRecord -Category $entry.Category -Key $entry.Key -Scope "Value" -ValueName $vn -Value $rv.Value -Kind $rv.Kind))
                                }
                            }
                        }
                    }
                }

                "Uninstall" {
                    Write-RoutineLog "running" "$($modeLabel): auditando resíduos de desinstaladores inexistentes..." 80
                    foreach ($skName in $rk.GetSubKeyNames()) {
                        $sk = $null
                        try { $sk = $rk.OpenSubKey($skName, $false) } catch { $sk = $null }
                        if ($null -eq $sk) { continue }
                        try {
                            $isMsi = ($sk.GetValue("WindowsInstaller", 0) -eq 1)
                            $unString = [string]$sk.GetValue("UninstallString", "")
                            $instLoc = [string]$sk.GetValue("InstallLocation", "")
                            if ($isMsi -or [string]::IsNullOrWhiteSpace($unString)) { continue }
                            if ([string]::IsNullOrWhiteSpace($instLoc)) { continue }   # sem InstallLocation: não há prova de órfão

                            $cleanExe = Resolve-CheckupExecutablePath $unString
                            $cleanLoc = [Environment]::ExpandEnvironmentVariables($instLoc.Trim().Trim('"'))
                            if ((Test-CheckupPathMissingOnFixedVolume $cleanExe) -and (Test-CheckupPathMissingOnFixedVolume $cleanLoc)) {
                                $records.Add((New-CheckupRegRecord -Category $entry.Category -Key "$($entry.Key)\$skName" -Scope "Key" -Value $unString -Kind "String"))
                            }
                        } finally { $sk.Dispose() }
                    }
                }
            }
        } finally {
            $rk.Dispose()
        }
    }

    $total = $records.Count
    $truncated = ($total -gt $script:CheckupRegPreviewLimit)
    $preview = @($records | Select-Object -First $script:CheckupRegPreviewLimit | ForEach-Object {
        [PSCustomObject]@{ category = $_.Category; key = $_.Key; name = $_.Name; value = $_.DisplayValue }
    })

    if ($DryRun) {
        $scanMsg = "Prévia do Registro concluída (nada foi removido): $total referência(s) órfã(s) encontrada(s)."
        if ($truncated) { $scanMsg += " Exibindo as primeiras $($script:CheckupRegPreviewLimit)." }
        Write-RoutineLog "done" $scanMsg 100 -items $preview -count $total -truncated $truncated
        return
    }

    # ---------- Apply: só a interseção entre o scan atual e os itens aprovados na prévia ----------
    $scanTotal = $total
    $sel = Select-CheckupApprovedRegRecords -Records @($records) -Approved @($ApprovedItems.Items)
    $ignoredApproved = [int]$sel.IgnoredApproved + [int]$ApprovedItems.Invalid
    $notApproved = [int]$sel.NotApproved
    $records = [System.Collections.Generic.List[PSCustomObject]]::new()
    foreach ($r in @($sel.Selected)) { $records.Add($r) }
    $total = $records.Count
    $truncated = ($total -gt $script:CheckupRegPreviewLimit)
    $preview = @($records | Select-Object -First $script:CheckupRegPreviewLimit | ForEach-Object {
        [PSCustomObject]@{ category = $_.Category; key = $_.Key; name = $_.Name; value = $_.DisplayValue }
    })
    $selNote = "Scan atual: $scanTotal órfã(s); $total aprovada(s) ainda presente(s); $ignoredApproved aprovada(s) ignorada(s) por não existirem mais (ou inválidas); $notApproved nova(s) não aprovada(s) preservada(s)."

    if ($total -eq 0) {
        Write-RoutineLog "done" "Nenhum item aprovado na prévia ainda existe no Registro. Nada foi alterado. $selNote" 100 -items @() -count 0 -truncated $false -itemsAffected 0 -itemsIgnored $ignoredApproved
        return
    }

    # Chaves com aspas ou quebras de linha não podem ser passadas com segurança ao reg.exe: ficam de fora.
    $skipped = @($records | Where-Object { $_.Key -match '["\r\n]' })
    if ($isUserHive) {
        # Apply do usuário (sem elevação): só HKCU. HKLM nunca é tocado por este modo.
        $profileSkipped = @($records | Where-Object { $_.Key -notmatch '["\r\n]' -and $_.Key -notmatch '^HKEY_CURRENT_USER\\' })
        $toRemove = @($records | Where-Object { $_.Key -notmatch '["\r\n]' -and $_.Key -match '^HKEY_CURRENT_USER\\' })
        if ($profileSkipped.Count -gt 0) {
            $selNote += " $($profileSkipped.Count) entrada(s) do HKLM preservada(s): este modo só altera o HKCU."
        }
    } else {
        # Processo elevado nunca altera o perfil do usuário: o hive HKCU é gravável pelo próprio
        # usuário sem elevação (inclusive links simbólicos de Registro), então fica de fora do apply.
        $profileSkipped = @($records | Where-Object { $_.Key -notmatch '["\r\n]' -and $_.Key -match '^HKEY_CURRENT_USER\\' })
        $toRemove = @($records | Where-Object { $_.Key -notmatch '["\r\n]' -and $_.Key -notmatch '^HKEY_CURRENT_USER\\' })
        if ($profileSkipped.Count -gt 0) {
            $selNote += " $($profileSkipped.Count) entrada(s) do HKCU (perfil do usuário) preservada(s): processo elevado não altera o perfil."
        }
    }
    if ($toRemove.Count -eq 0) {
        $ign0 = $ignoredApproved + $skipped.Count + $profileSkipped.Count
        Write-RoutineLog "warning" "Nenhuma entrada aprovada pode ser removida por este processo. Nada foi alterado. $selNote" 100 -items $preview -count $total -truncated $truncated -itemsAffected 0 -itemsIgnored $ign0
        return
    }

    # ---------- Backup obrigatório (aborta tudo se falhar) ----------
    Write-RoutineLog "running" "Exportando backup completo das chaves afetadas com reg.exe..." 85
    $backupDir = $null
    try {
        $backupDir = if ($isUserHive) { Initialize-CheckupUserRegBackupDir } else { Initialize-CheckupRegBackupDir }
    } catch {
        Write-RoutineLog "error" "Backup do Registro impossível ($($_.Exception.Message)). Nenhuma entrada foi removida." 100 -exitCode 1
        exit 1
    }

    $stamp = Get-Date -Format "yyyyMMdd_HHmmss_fff"
    $regExe = Join-Path $env:SystemRoot "System32\reg.exe"
    $viewArg = if ([Environment]::Is64BitOperatingSystem) { "/reg:64" } else { "/reg:32" }
    $keyToFile = @{}
    $regFiles = [System.Collections.Generic.List[PSCustomObject]]::new()
    $uniqueKeys = @($toRemove | ForEach-Object { $_.Key } | Select-Object -Unique)
    $idx = 0
    foreach ($key in $uniqueKeys) {
        $idx++
        $leaf = "reg_backup_${stamp}_k$idx.reg"
        $outFile = Join-Path $backupDir $leaf
        $null = & $regExe export $key $outFile /y $viewArg 2>&1
        $regCode = $LASTEXITCODE
        $fileOk = $false
        try { $fileOk = ([System.IO.File]::Exists($outFile) -and (New-Object System.IO.FileInfo($outFile)).Length -gt 0) } catch { $fileOk = $false }
        if ($regCode -ne 0 -or -not $fileOk) {
            Write-RoutineLog "error" "Falha ao exportar backup da chave '$key' (reg.exe código $regCode). Limpeza abortada: nenhuma entrada foi removida." 100 -exitCode 1
            exit 1
        }
        $regHash = $null
        try { $regHash = Get-CheckupFileSha256 -LiteralPath $outFile } catch { $regHash = $null }
        if ([string]::IsNullOrWhiteSpace($regHash)) {
            Write-RoutineLog "error" "Falha ao calcular o SHA256 do backup '$leaf'. Limpeza abortada: nenhuma entrada foi removida." 100 -exitCode 1
            exit 1
        }
        $keyRec = @($toRemove | Where-Object { $_.Key -eq $key } | Select-Object -First 1)[0]
        $keyToFile[$key] = $leaf
        $regFiles.Add([PSCustomObject]@{ key = $key; file = $leaf; scope = [string]$keyRec.Scope; category = [string]$keyRec.Category; sha256 = $regHash })
    }
    foreach ($rec in $toRemove) { $rec.RegFile = $keyToFile[$rec.Key] }

    $manifestLeaf = "reg_backup_$stamp.json"
    $manifestPath = Join-Path $backupDir $manifestLeaf
    try {
        $manifest = [ordered]@{
            format   = "checkup-regbackup"
            version  = 3
            created  = (Get-Date).ToString("o")
            records  = @($toRemove | Select-Object Category, Key, Scope, Name, ValueName, Kind, Value, RegFile)
            regFiles = @($regFiles)
        }
        if ($isUserHive) {
            # Backup do HKCU: só restaurável sem elevação e pelo mesmo usuário (SID conferido)
            $manifest.hive = "HKCU"
            $manifest.userSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        }
        $manifest = [PSCustomObject]$manifest
        $manifestJson = $manifest | ConvertTo-Json -Depth 6
        [System.IO.File]::WriteAllText($manifestPath, $manifestJson, (New-Object System.Text.UTF8Encoding($false)))
        if (-not ([System.IO.File]::Exists($manifestPath) -and (New-Object System.IO.FileInfo($manifestPath)).Length -gt 0)) {
            throw "manifesto vazio após a gravação"
        }
    } catch {
        Write-RoutineLog "error" "Falha ao gravar o manifesto de backup '$manifestLeaf' ($($_.Exception.Message)). Limpeza abortada: nenhuma entrada foi removida." 100 -exitCode 1
        exit 1
    }

    # ---------- Remoção ----------
    Write-RoutineLog "running" "Backup verificado ($($regFiles.Count) arquivo(s) .reg). Removendo $($toRemove.Count) entrada(s) órfã(s)..." 92
    $removed = 0
    $failed = 0
    foreach ($rec in $toRemove) {
        try {
            if ($rec.Scope -eq "Key") {
                $cut = $rec.Key.LastIndexOf('\')
                $parentPath = $rec.Key.Substring(0, $cut)
                $leafName = $rec.Key.Substring($cut + 1)
                $parent = Open-CheckupRegistryKey -NativePath $parentPath -Writable
                if ($null -eq $parent) { throw "chave-pai inacessível" }
                try { $parent.DeleteSubKeyTree($leafName, $false) } finally { $parent.Dispose() }
            } else {
                $rk = Open-CheckupRegistryKey -NativePath $rec.Key -Writable
                if ($null -eq $rk) { throw "chave inacessível" }
                try { $rk.DeleteValue($rec.ValueName, $false) } finally { $rk.Dispose() }
            }
            $removed++
        } catch {
            $failed++
        }
    }

    $ignoredTotal = $ignoredApproved + $skipped.Count + $profileSkipped.Count
    $where = if ($isUserHive) { "em AppData\Local\CheckUP\Backups\RegistryUser, restaurável sem elevação" } else { "em ProgramData\CheckUP\Backups\Registry, acesso só de Administradores" }
    $resMsg = "Limpeza de Registro concluída: $removed de $total entrada(s) aprovada(s) removida(s); $ignoredTotal ignorada(s). Backup: $manifestLeaf ($where). $selNote"
    if ($failed -gt 0) { $resMsg += " $failed falharam ao remover." }
    if ($skipped.Count -gt 0) { $resMsg += " $($skipped.Count) ignorada(s) por nome de chave não exportável." }
    $finalStatus = if ($failed -gt 0 -or $skipped.Count -gt 0 -or $profileSkipped.Count -gt 0) { "warning" } else { "done" }
    Write-RoutineLog $finalStatus $resMsg 100 -itemsAffected $removed -items $preview -count $total -truncated $truncated -itemsIgnored $ignoredTotal -backupFile $manifestLeaf
}
Set-Alias -Name Repair-CheckupRegistryIssues -Value Invoke-CheckupRegistryCleaner -ErrorAction SilentlyContinue

# ---------------------------------------------------------------------
# 4b. Restauração de Backup do Registro (somente arquivos da pasta canônica)
# ---------------------------------------------------------------------
function Resolve-CheckupBackupFile {
    # Retorna o caminho completo validado ou lança exceção.
    param([string]$Candidate)
    if ([string]::IsNullOrWhiteSpace($script:CheckupRegBackupDir)) { throw "pasta de backups indefinida" }
    $dirFull = [System.IO.Path]::GetFullPath($script:CheckupRegBackupDir).TrimEnd('\') + '\'
    $full = [System.IO.Path]::GetFullPath($Candidate)
    if ($script:CheckupLegacyRegBackupDir -and (Test-CheckupPathUnder -Child $full -Parent ([System.IO.Path]::GetFullPath($script:CheckupLegacyRegBackupDir)))) {
        throw "backups antigos em AppData\Local não são mais restaurados por segurança (a pasta é gravável sem Administrador); use um backup de '$dirFull'"
    }
    if (-not $full.StartsWith($dirFull, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "o arquivo precisa estar em '$dirFull'"
    }
    if (-not (Test-CheckupSecureDirectory -Path $dirFull)) { throw "a pasta de backups não está protegida (ACL/dono/reparse point fora do padrão)" }
    $rest = $full.Substring($dirFull.Length)
    if ($rest.Contains('\') -or $rest.Contains('/')) { throw "subpastas não são aceitas" }
    if ($rest -notmatch '^reg_backup_[A-Za-z0-9_]+\.(json|reg)$') { throw "nome de arquivo não reconhecido como backup do CheckUP" }
    if (-not [System.IO.File]::Exists($full)) { throw "arquivo não encontrado" }
    if (Test-CheckupFsReparsePoint (New-Object System.IO.FileInfo($full))) { throw "o arquivo é um reparse point" }
    if (Test-CheckupFsReparsePoint (New-Object System.IO.DirectoryInfo($dirFull.TrimEnd('\')))) { throw "a pasta de backups é um reparse point" }
    return $full
}

function ConvertFrom-CheckupLegacyRegKey {
    param([string]$Key)
    if ([string]::IsNullOrWhiteSpace($Key)) { return $null }
    $k = $Key -replace '^Microsoft\.PowerShell\.Core\\Registry::', '' -replace '^Registry::', ''
    $k = $k -replace '^HKLM:\\?', 'HKEY_LOCAL_MACHINE\' -replace '^HKCU:\\?', 'HKEY_CURRENT_USER\'
    return $k.TrimEnd('\')
}

function Test-CheckupRegKeyAllowed {
    # Whitelist: chave exata (Scope Value) ou subchave direta (Scope Key) das categorias auditadas.
    param([string]$Category, [string]$Key, [string]$Scope)
    if ([string]::IsNullOrWhiteSpace($Key)) { return $false }
    foreach ($e in $script:CheckupRegAuditMap) {
        if ($Category -and $e.Category -ne $Category) { continue }
        if ($e.Scope -eq "Values" -and $Scope -eq "Value" -and $Key -ieq $e.Key) { return $true }
        if ($e.Scope -eq "SubKeys" -and $Scope -eq "Key") {
            $prefix = $e.Key + '\'
            if ($Key.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
                $rest = $Key.Substring($prefix.Length)
                if ($rest -and -not $rest.Contains('\')) { return $true }
            }
        }
    }
    return $false
}

function Test-CheckupRegHeaderAllowed {
    # Função pura. Escopo "Key": a própria chave ou subchave DIRETA dela.
    # Escopo "Value": somente a própria chave (nenhuma subchave).
    param([string]$Header, [string]$ExpectedKey, [string]$Scope)
    if ([string]::IsNullOrWhiteSpace($Header) -or [string]::IsNullOrWhiteSpace($ExpectedKey)) { return $false }
    if ($Header -ieq $ExpectedKey) { return $true }
    if ($Scope -ne "Key") { return $false }
    $prefix = $ExpectedKey + '\'
    if (-not $Header.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) { return $false }
    $rest = $Header.Substring($prefix.Length)
    return ($rest.Length -gt 0 -and -not $rest.Contains('\'))
}

function Test-CheckupRegFileAllowed {
    # Um .reg só é importado se for um export do reg.exe da chave EXATA registrada no manifesto
    # (primeiro cabeçalho = $ExpectedKey; demais = a mesma chave ou subchave direta no escopo Key)
    # e sem linhas de exclusão ([-Chave] ou "valor"=-).
    param(
        [Parameter(Mandatory = $true)][string]$FullPath,
        [Parameter(Mandatory = $true)][string]$ExpectedKey,
        [Parameter(Mandatory = $true)][ValidateSet("Key", "Value")][string]$Scope
    )
    $text = [System.IO.File]::ReadAllText($FullPath)
    return (Test-CheckupRegTextAllowed -Text $text -ExpectedKey $ExpectedKey -Scope $Scope)
}

function Test-CheckupRegTextAllowed {
    # Mesmas regras de Test-CheckupRegFileAllowed, sobre o texto já em memória.
    param(
        [Parameter(Mandatory = $true)][AllowEmptyString()][string]$Text,
        [Parameter(Mandatory = $true)][string]$ExpectedKey,
        [Parameter(Mandatory = $true)][ValidateSet("Key", "Value")][string]$Scope
    )
    $lines = $Text -split "`r?`n"
    if ($lines.Count -lt 1 -or $lines[0].Trim([char]0xFEFF).Trim() -ne "Windows Registry Editor Version 5.00") {
        throw "cabeçalho de arquivo .reg inválido"
    }
    $headers = 0
    foreach ($line in $lines) {
        $t = $line.Trim()
        if ($t.StartsWith("[")) {
            if ($t.StartsWith("[-")) { throw "o arquivo contém exclusão de chave ($t)" }
            if ($t -notmatch '^\[(.+)\]$') { throw "linha de chave malformada ($t)" }
            $hdr = $Matches[1]
            if ($headers -eq 0 -and -not ($hdr -ieq $ExpectedKey)) { throw "a primeira chave do arquivo ($hdr) difere da chave do manifesto" }
            if (-not (Test-CheckupRegHeaderAllowed -Header $hdr -ExpectedKey $ExpectedKey -Scope $Scope)) {
                throw "chave fora do escopo do backup ($hdr)"
            }
            $headers++
        } elseif ($t -match '^(".*"|@)\s*=\s*-\s*$') {
            throw "o arquivo contém exclusão de valor"
        }
    }
    if ($headers -eq 0) { throw "nenhuma chave encontrada no arquivo" }
    return $true
}

function Import-CheckupRegFile {
    # Copia o .reg para uma subpasta temporária protegida, confere o SHA256 gravado no
    # manifesto, valida a CÓPIA e importa a CÓPIA (fecha a corrida validação/reimport).
    param(
        [Parameter(Mandatory = $true)][string]$FullPath,
        [Parameter(Mandatory = $true)][string]$ExpectedKey,
        [Parameter(Mandatory = $true)][ValidateSet("Key", "Value")][string]$Scope,
        [Parameter(Mandatory = $true)][string]$ExpectedSha256
    )
    if ($ExpectedSha256 -notmatch '^[0-9a-fA-F]{64}$') { throw "manifesto sem SHA256 válido para o arquivo .reg" }
    $stageDir = New-CheckupSecureDirectory -Path (Join-Path $script:CheckupRegBackupDir ("restore_tmp_" + [guid]::NewGuid().ToString("N")))
    $copy = Join-Path $stageDir ([System.IO.Path]::GetFileName($FullPath))
    try {
        [System.IO.File]::Copy($FullPath, $copy, $false)
        if (Test-CheckupPathIsReparse $copy) { throw "a cópia temporária virou um reparse point" }
        $actual = Get-CheckupFileSha256 -LiteralPath $copy
        if ($actual -ne $ExpectedSha256.ToLowerInvariant()) { throw "SHA256 do arquivo .reg não confere com o manifesto (arquivo alterado após o backup)" }
        $null = Test-CheckupRegFileAllowed -FullPath $copy -ExpectedKey $ExpectedKey -Scope $Scope
        if (-not (Test-CheckupSecureDirectory -Path $stageDir)) { throw "a pasta temporária perdeu a proteção antes da importação" }
        $regExe = Join-Path $env:SystemRoot "System32\reg.exe"
        $viewArg = if ([Environment]::Is64BitOperatingSystem) { "/reg:64" } else { "/reg:32" }
        $null = & $regExe import $copy $viewArg 2>&1
        if ($LASTEXITCODE -ne 0) { throw "reg.exe import retornou código $LASTEXITCODE" }
    } finally {
        try { if ([System.IO.File]::Exists($copy)) { [System.IO.File]::Delete($copy) } } catch {}
        try { [System.IO.Directory]::Delete($stageDir, $false) } catch {}
    }
}

function Find-CheckupRegFileManifestEntry {
    # Procura, nos manifestos da pasta protegida, a entrada regFiles que referencia $Leaf.
    param([string]$Leaf)
    $manifests = @(Get-ChildItem -LiteralPath $script:CheckupRegBackupDir -Filter "reg_backup_*.json" -File -ErrorAction SilentlyContinue)
    foreach ($m in $manifests) {
        try {
            if (Test-CheckupFsReparsePoint $m) { continue }
            $p = [System.IO.File]::ReadAllText($m.FullName) | ConvertFrom-Json -ErrorAction Stop
            if (-not ($p.PSObject.Properties.Name -contains "format") -or $p.format -ne "checkup-regbackup") { continue }
            foreach ($rf in @($p.regFiles)) {
                if ($rf -and [string]$rf.file -ieq $Leaf) { return $rf }
            }
        } catch {}
    }
    return $null
}

function ConvertTo-CheckupRegRuntimeValue {
    param($Value, [string]$Kind)
    switch ($Kind) {
        "String"       { return [string]$Value }
        "ExpandString" { return [string]$Value }
        "DWord"        { return [int]$Value }
        "QWord"        { return [long]$Value }
        "MultiString"  { return [string[]]@($Value) }
        "Binary"       { return [Convert]::FromBase64String([string]$Value) }
        default        { throw "tipo de valor não suportado ($Kind)" }
    }
}

function Restore-CheckupRegistryBackup {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $false)]
        [Alias("BackupPath")]
        [string]$BackupFile = ""
    )

    if (-not (Test-CheckupAdminPrivilege)) {
        Write-RoutineLog "error" "Elevação UAC necessária: a restauração do Registro exige Administrador." 100 -requiresAdmin $true -exitCode 5
        exit 5
    }

    $backupDir = $script:CheckupRegBackupDir
    $targetFile = $null
    $legacyNote = ""
    if (Test-CheckupLegacyRegBackupsPresent) {
        $legacyNote = " Backups antigos em AppData\Local\CheckUP\Backups\Registry não são mais restaurados por segurança (a pasta é gravável sem Administrador)."
    }

    if ([string]::IsNullOrWhiteSpace($backupDir) -or $null -eq (Get-CheckupPathAttributes $backupDir)) {
        Write-RoutineLog "done" "Nenhum backup de registro encontrado em ProgramData\CheckUP\Backups\Registry.$legacyNote" 100
        return
    }
    if (-not (Test-CheckupSecureDirectory -Path $backupDir)) {
        Write-RoutineLog "error" "Restauração recusada: a pasta '$backupDir' não está protegida (ACL, dono ou reparse point fora do padrão). Nenhuma chave foi alterada." 100 -exitCode 1
        exit 1
    }

    if ([string]::IsNullOrWhiteSpace($BackupFile) -or $BackupFile -eq "Equilibrado") {
        $latest = Get-ChildItem -LiteralPath $backupDir -Filter "reg_backup_*.json" -File -ErrorAction SilentlyContinue |
            Sort-Object -Property LastWriteTime -Descending |
            Select-Object -First 1
        if (-not $latest) {
            Write-RoutineLog "done" "Nenhum arquivo de backup reg_backup_*.json encontrado em '$backupDir'.$legacyNote" 100
            return
        }
        $BackupFile = $latest.FullName
    }

    try {
        $targetFile = Resolve-CheckupBackupFile -Candidate $BackupFile
    } catch {
        Write-RoutineLog "error" "Arquivo de backup recusado: $($_.Exception.Message)." 100 -exitCode 1
        exit 1
    }

    $leafName = [System.IO.Path]::GetFileName($targetFile)
    Write-RoutineLog "running" "Lendo backup de registro: $leafName..." 20

    # Restauração direta de um .reg exportado pelo próprio cleaner
    if ($targetFile.EndsWith(".reg", [System.StringComparison]::OrdinalIgnoreCase)) {
        try {
            # Só importa se algum manifesto v3 da pasta protegida referenciar este .reg com SHA256.
            $entry = Find-CheckupRegFileManifestEntry -Leaf $leafName
            if ($null -eq $entry) { throw "nenhum manifesto da pasta protegida referencia este arquivo" }
            $eKey = [string]$entry.key
            $eScope = [string]$entry.scope
            if ($eScope -notin @("Key", "Value")) { throw "manifesto sem escopo para o arquivo (backup anterior à versão 3)" }
            if ($eKey -match '^HKEY_CURRENT_USER\\') { throw "chaves do HKCU (perfil do usuário) não são restauradas por processo elevado" }
            if (-not (Test-CheckupRegKeyAllowed -Category ([string]$entry.category) -Key $eKey -Scope $eScope)) {
                throw "chave do manifesto fora das categorias auditadas"
            }
            Import-CheckupRegFile -FullPath $targetFile -ExpectedKey $eKey -Scope $eScope -ExpectedSha256 ([string]$entry.sha256)
            Write-RoutineLog "done" "Restauração de Registro concluída a partir de $leafName." 100 -itemsAffected 1
        } catch {
            Write-RoutineLog "error" "Restauração recusada/falhou para $($leafName): $($_.Exception.Message)" 100 -exitCode 1
            exit 1
        }
        return
    }

    $parsed = $null
    try {
        $content = [System.IO.File]::ReadAllText($targetFile)
        $parsed = $content | ConvertFrom-Json -ErrorAction Stop
    } catch {
        Write-RoutineLog "error" "Falha ao ler backup JSON: $($_.Exception.Message)" 100 -exitCode 1
        exit 1
    }

    $isV2 = ($parsed -and ($parsed.PSObject.Properties.Name -contains "format") -and $parsed.format -eq "checkup-regbackup")
    $records = if ($isV2) { @($parsed.records) } else { @($parsed) }
    if ($records.Count -eq 0 -or $null -eq $records[0]) {
        Write-RoutineLog "done" "Arquivo de backup está vazio. Nenhuma chave restaurada." 100
        return
    }

    Write-RoutineLog "running" "Restaurando chaves e valores de registro (whitelist das categorias auditadas)..." 50

    $restored = 0
    $failed = 0
    $rejected = 0
    $profileRejected = 0
    $importedFiles = @{}
    $regFileIndex = @{}
    if ($isV2) {
        foreach ($rf in @($parsed.regFiles)) {
            if ($rf -and $rf.file) { $regFileIndex[([string]$rf.file).ToLowerInvariant()] = $rf }
        }
    }

    foreach ($rec in $records) {
        try {
            if ($isV2) {
                $key = [string]$rec.Key
                $scope = [string]$rec.Scope
                $category = [string]$rec.Category
            } else {
                # Formato legado (v1): sem Scope/Kind
                $key = ConvertFrom-CheckupLegacyRegKey ([string]$rec.Key)
                $category = [string]$rec.Category
                $scope = if ($category -in @("AppPaths", "Uninstall")) { "Key" } else { "Value" }
            }

            if (-not (Test-CheckupRegKeyAllowed -Category $category -Key $key -Scope $scope)) {
                $rejected++
                continue
            }
            if ($key -match '^HKEY_CURRENT_USER\\') {
                # Processo elevado não grava no hive do perfil do usuário (links de Registro do HKCU).
                $profileRejected++
                continue
            }

            if ($isV2 -and $scope -eq "Key") {
                # Chave inteira: reimporta o export completo feito pelo reg.exe
                $leaf = [string]$rec.RegFile
                if ([string]::IsNullOrWhiteSpace($leaf)) { throw "registro sem arquivo .reg associado" }
                if (-not $importedFiles.ContainsKey($leaf)) {
                    $rf = $regFileIndex[$leaf.ToLowerInvariant()]
                    if ($null -eq $rf -or [string]::IsNullOrWhiteSpace([string]$rf.sha256)) { throw "manifesto sem SHA256 para '$leaf' (backup anterior à versão 3)" }
                    if (-not ([string]$rf.key -ieq $key)) { throw "o arquivo '$leaf' pertence a outra chave no manifesto" }
                    $regPath = Resolve-CheckupBackupFile -Candidate (Join-Path $backupDir $leaf)
                    Import-CheckupRegFile -FullPath $regPath -ExpectedKey $key -Scope "Key" -ExpectedSha256 ([string]$rf.sha256)
                    $importedFiles[$leaf] = $true
                }
                $restored++
                continue
            }

            if ($isV2) {
                $valueName = [string]$rec.ValueName
                $kind = [string]$rec.Kind
                $runtimeValue = ConvertTo-CheckupRegRuntimeValue $rec.Value $kind
            } else {
                $valueName = [string]$rec.Name
                if ($category -eq "Uninstall" -and $valueName -eq "(Key)") { $valueName = "UninstallString" }
                if ($valueName -eq "(default)") { $valueName = "" }
                $v = $rec.Value
                if ($v -is [int] -or $v -is [long]) {
                    if ($v -ge [int]::MinValue -and $v -le [int]::MaxValue) { $kind = "DWord"; $runtimeValue = [int]$v } else { $kind = "QWord"; $runtimeValue = [long]$v }
                } elseif ($v -is [array]) {
                    $kind = "MultiString"; $runtimeValue = [string[]]@($v)
                } else {
                    $kind = "String"; $runtimeValue = [string]$v
                }
            }

            $rk = Open-CheckupRegistryKey -NativePath $key -Create
            if ($null -eq $rk) { throw "não foi possível abrir/criar a chave" }
            try {
                $rk.SetValue($valueName, $runtimeValue, [Microsoft.Win32.RegistryValueKind]$kind)
            } finally {
                $rk.Dispose()
            }
            $restored++
        } catch {
            $failed++
        }
    }

    $logMsg = "Restauração de Registro a partir de $($leafName): $restored item(ns) restaurado(s)"
    if ($failed -gt 0) { $logMsg += ", $failed falha(s)" }
    if ($rejected -gt 0) { $logMsg += ", $rejected recusado(s) por estarem fora das categorias auditadas" }
    if ($profileRejected -gt 0) { $logMsg += ", $profileRejected do HKCU (perfil do usuário) não restaurado(s) por processo elevado" }
    $logMsg += "."

    if ($restored -eq 0 -and ($failed -gt 0 -or $rejected -gt 0 -or $profileRejected -gt 0)) {
        Write-RoutineLog "error" $logMsg 100 -itemsAffected 0 -exitCode 1
        exit 1
    }
    $st = if ($failed -gt 0 -or $rejected -gt 0 -or $profileRejected -gt 0) { "warning" } else { "done" }
    Write-RoutineLog $st $logMsg 100 -itemsAffected $restored
}
Set-Alias -Name Undo-CheckupRegistryCleanup -Value Restore-CheckupRegistryBackup -ErrorAction SilentlyContinue

# ---------------------------------------------------------------------
# 4c. Restauração do backup do HKCU (restorereg -Modo user), SEM elevação
#     Só lê %LOCALAPPDATA%\CheckUP\Backups\RegistryUser, só manifesto v3 com hive=HKCU e
#     userSid = usuário atual, só chaves HKCU das categorias auditadas, .reg com SHA-256 do
#     manifesto e cabeçalhos conferidos. Nunca restaura HKLM.
# ---------------------------------------------------------------------
function Read-CheckupBoundedFileBytes {
    # Lê o arquivo inteiro (até $MaxBytes) por um único handle; recusa reparse point.
    param([string]$LiteralPath, [long]$MaxBytes = 8MB)
    if (Test-CheckupPathIsReparse $LiteralPath) { throw "'$([System.IO.Path]::GetFileName($LiteralPath))' é reparse point ou não existe" }
    $fs = New-Object System.IO.FileStream($LiteralPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)
    try {
        return (Read-CheckupStreamBytes -Stream $fs -MaxBytes $MaxBytes)
    } finally { $fs.Dispose() }
}

function Read-CheckupStreamBytes {
    param([System.IO.Stream]$Stream, [long]$MaxBytes = 8MB)
    if ($Stream.Length -gt $MaxBytes) { throw "arquivo grande demais" }
    $null = $Stream.Seek(0, [System.IO.SeekOrigin]::Begin)
    $buf = New-Object byte[] ([int]$Stream.Length)
    $read = 0
    while ($read -lt $buf.Length) {
        $n = $Stream.Read($buf, $read, $buf.Length - $read)
        if ($n -le 0) { throw "leitura incompleta" }
        $read += $n
    }
    return , $buf
}

function Get-CheckupBytesSha256 {
    param([byte[]]$Bytes)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { return ([System.BitConverter]::ToString($sha.ComputeHash($Bytes)) -replace '-', '').ToLowerInvariant() } finally { $sha.Dispose() }
}

function ConvertFrom-CheckupRegFileBytes {
    # Decodifica um .reg (reg.exe exporta UTF-16 LE com BOM; aceita também UTF-8).
    param([byte[]]$Bytes)
    $ms = New-Object System.IO.MemoryStream(, $Bytes)
    $sr = New-Object System.IO.StreamReader($ms, (New-Object System.Text.UTF8Encoding($false)), $true)
    try { return $sr.ReadToEnd() } finally { $sr.Dispose() }
}

function Import-CheckupUserRegFile {
    # Lê o .reg uma vez para a memória, confere SHA-256 e cabeçalhos, grava uma cópia de
    # trabalho e a mantém aberta (só leitura, sem compartilhar escrita/exclusão) durante o
    # reg.exe import, conferindo o hash de novo pelo próprio handle: o que o reg.exe lê é
    # exatamente o que foi validado.
    param(
        [Parameter(Mandatory = $true)][string]$Dir,
        [Parameter(Mandatory = $true)][string]$Leaf,
        [Parameter(Mandatory = $true)][string]$ExpectedKey,
        [Parameter(Mandatory = $true)][ValidateSet("Key", "Value")][string]$Scope,
        [Parameter(Mandatory = $true)][string]$ExpectedSha256
    )
    if ($Leaf -cnotmatch '^reg_backup_[A-Za-z0-9_]+\.reg$') { throw "nome de arquivo .reg não reconhecido ($Leaf)" }
    if ($ExpectedSha256 -notmatch '^[0-9a-fA-F]{64}$') { throw "manifesto sem SHA256 válido para '$Leaf'" }
    if ($ExpectedKey -notmatch '^HKEY_CURRENT_USER\\') { throw "restauração sem elevação só aceita chaves do HKCU" }
    $bytes = Read-CheckupBoundedFileBytes -LiteralPath (Join-Path $Dir $Leaf)
    if ((Get-CheckupBytesSha256 $bytes) -ne $ExpectedSha256.ToLowerInvariant()) { throw "SHA256 de '$Leaf' não confere com o manifesto (arquivo alterado após o backup)" }
    $null = Test-CheckupRegTextAllowed -Text (ConvertFrom-CheckupRegFileBytes $bytes) -ExpectedKey $ExpectedKey -Scope $Scope

    $stage = Join-Path $Dir ("restore_tmp_" + [guid]::NewGuid().ToString("N") + ".reg")
    $pin = $null
    try {
        $w = New-Object System.IO.FileStream($stage, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
        try { $w.Write($bytes, 0, $bytes.Length) } finally { $w.Dispose() }
        $pin = New-Object System.IO.FileStream($stage, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)
        if (Test-CheckupPathIsReparse $stage) { throw "a cópia de trabalho virou um reparse point" }
        $again = Read-CheckupStreamBytes -Stream $pin
        if ((Get-CheckupBytesSha256 $again) -ne $ExpectedSha256.ToLowerInvariant()) { throw "a cópia de trabalho foi alterada antes da importação" }
        $regExe = Join-Path $env:SystemRoot "System32\reg.exe"
        $viewArg = if ([Environment]::Is64BitOperatingSystem) { "/reg:64" } else { "/reg:32" }
        $null = & $regExe import $stage $viewArg 2>&1
        if ($LASTEXITCODE -ne 0) { throw "reg.exe import retornou código $LASTEXITCODE" }
    } finally {
        if ($null -ne $pin) { $pin.Dispose() }
        try { if ([System.IO.File]::Exists($stage) -and -not (Test-CheckupPathIsReparse $stage)) { [System.IO.File]::Delete($stage) } } catch {}
    }
}

function Restore-CheckupUserRegistryBackup {
    [CmdletBinding()]
    param([string]$BackupName = "")

    if (Test-CheckupProcessElevated) {
        Write-RoutineLog "error" "A restauração do backup do HKCU precisa rodar SEM elevação (processo elevado não lê nem grava no perfil do usuário). Nenhuma chave foi alterada." 100 -requiresNoAdmin $true -exitCode 6
        exit 6
    }
    if (-not [string]::IsNullOrWhiteSpace($BackupName) -and $BackupName -cnotmatch '^reg_backup_[A-Za-z0-9_]+\.json$') {
        Write-RoutineLog "error" "Nome de backup recusado: use só o nome do manifesto (reg_backup_<data>.json). Nenhuma chave foi alterada." 100 -exitCode 2
        exit 2
    }
    $dir = $null
    try { $dir = Get-CheckupUserRegBackupDir } catch {
        Write-RoutineLog "error" "Restauração recusada: $($_.Exception.Message)." 100 -exitCode 1
        exit 1
    }
    if ($null -eq (Get-CheckupPathAttributes $dir)) {
        Write-RoutineLog "done" "Nenhum backup do Registro do usuário (HKCU) encontrado em AppData\Local\CheckUP\Backups\RegistryUser." 100
        return
    }
    try { Assert-CheckupUserRegBackupDirSafe -Dir $dir } catch {
        Write-RoutineLog "error" "Restauração recusada: $($_.Exception.Message). Nenhuma chave foi alterada." 100 -exitCode 1
        exit 1
    }

    if ([string]::IsNullOrWhiteSpace($BackupName)) {
        $latest = @([System.IO.DirectoryInfo]::new($dir).GetFiles("reg_backup_*.json") |
            Where-Object { $_.Name -cmatch '^reg_backup_[A-Za-z0-9_]+\.json$' -and -not (Test-CheckupFsReparsePoint $_) } |
            Sort-Object -Property LastWriteTimeUtc -Descending | Select-Object -First 1)
        if ($latest.Count -eq 0) {
            Write-RoutineLog "done" "Nenhum manifesto reg_backup_*.json do HKCU encontrado. Nenhuma chave foi alterada." 100
            return
        }
        $BackupName = $latest[0].Name
    }

    Write-RoutineLog "running" "Lendo backup do HKCU: $BackupName..." 20
    $parsed = $null
    try {
        $bytes = Read-CheckupBoundedFileBytes -LiteralPath (Join-Path $dir $BackupName)
        $parsed = (New-Object System.Text.UTF8Encoding($false, $true)).GetString($bytes).TrimStart([char]0xFEFF) | ConvertFrom-Json -ErrorAction Stop
        if ($null -eq $parsed -or $parsed -is [array]) { throw "o manifesto precisa ser um objeto" }
        if ([string]$parsed.format -ne "checkup-regbackup" -or [int]$parsed.version -ne 3) { throw "manifesto fora do formato checkup-regbackup v3" }
        if ([string]$parsed.hive -ne "HKCU") { throw "o manifesto não é de um backup do HKCU" }
        $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        if (-not [string]::Equals([string]$parsed.userSid, $me, [StringComparison]::OrdinalIgnoreCase)) { throw "o backup pertence a outro usuário" }
    } catch {
        Write-RoutineLog "error" "Backup do HKCU recusado ($BackupName): $($_.Exception.Message). Nenhuma chave foi alterada." 100 -exitCode 1
        exit 1
    }

    $records = @($parsed.records | Where-Object { $null -ne $_ })
    if ($records.Count -eq 0) {
        Write-RoutineLog "done" "O backup $BackupName está vazio. Nenhuma chave restaurada." 100
        return
    }
    $regFileIndex = @{}
    foreach ($rf in @($parsed.regFiles)) {
        if ($rf -and $rf.file) { $regFileIndex[([string]$rf.file).ToLowerInvariant()] = $rf }
    }

    Write-RoutineLog "running" "Restaurando chaves e valores do HKCU (whitelist das categorias auditadas)..." 50
    $restored = 0; $failed = 0; $rejected = 0
    $importedFiles = @{}
    foreach ($rec in $records) {
        try {
            $key = [string]$rec.Key
            $scope = [string]$rec.Scope
            $category = [string]$rec.Category
            if ($key -notmatch '^HKEY_CURRENT_USER\\' -or $scope -notin @("Key", "Value") -or
                -not (Test-CheckupRegKeyAllowed -Category $category -Key $key -Scope $scope)) {
                $rejected++
                continue
            }
            if ($scope -eq "Key") {
                $leaf = [string]$rec.RegFile
                if ([string]::IsNullOrWhiteSpace($leaf)) { throw "registro sem arquivo .reg associado" }
                if (-not $importedFiles.ContainsKey($leaf)) {
                    $rf = $regFileIndex[$leaf.ToLowerInvariant()]
                    if ($null -eq $rf) { throw "manifesto sem entrada para '$leaf'" }
                    if (-not ([string]$rf.key -ieq $key)) { throw "o arquivo '$leaf' pertence a outra chave no manifesto" }
                    Import-CheckupUserRegFile -Dir $dir -Leaf $leaf -ExpectedKey $key -Scope "Key" -ExpectedSha256 ([string]$rf.sha256)
                    $importedFiles[$leaf] = $true
                }
                $restored++
                continue
            }
            $runtimeValue = ConvertTo-CheckupRegRuntimeValue $rec.Value ([string]$rec.Kind)
            $rk = Open-CheckupRegistryKey -NativePath $key -Create
            if ($null -eq $rk) { throw "não foi possível abrir/criar a chave" }
            try { $rk.SetValue([string]$rec.ValueName, $runtimeValue, [Microsoft.Win32.RegistryValueKind]([string]$rec.Kind)) } finally { $rk.Dispose() }
            $restored++
        } catch {
            $failed++
        }
    }

    $logMsg = "Restauração do HKCU a partir de $($BackupName): $restored item(ns) restaurado(s)"
    if ($failed -gt 0) { $logMsg += ", $failed falha(s)" }
    if ($rejected -gt 0) { $logMsg += ", $rejected recusado(s) (fora do HKCU ou das categorias auditadas)" }
    $logMsg += "."
    if ($restored -eq 0 -and ($failed -gt 0 -or $rejected -gt 0)) {
        Write-RoutineLog "error" $logMsg 100 -itemsAffected 0 -exitCode 1 -backupFile $BackupName
        exit 1
    }
    $st = if ($failed -gt 0 -or $rejected -gt 0) { "warning" } else { "done" }
    Write-RoutineLog $st $logMsg 100 -itemsAffected $restored -backupFile $BackupName
}



# ---------------------------------------------------------------------
# 5. Telemetria e Esvaziamento da Lixeira
# ---------------------------------------------------------------------
function Get-CheckupRecycleBinTelemetry {
    try {
        $shell = New-Object -ComObject Shell.Application
        $recycleBin = $shell.Namespace(0x000a) # ssfBITBUCKET
        $items = $recycleBin.Items()
        $count = $items.Count
        
        $totalBytes = 0
        $drives = Get-PSDrive -PSProvider FileSystem
        foreach ($d in $drives) {
            $binPath = "$($d.Root)`$Recycle.Bin"
            if (Test-Path -LiteralPath $binPath) {
                $size = (Get-ChildItem -LiteralPath $binPath -Recurse -Force -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
                if ($size) { $totalBytes += $size }
            }
        }

        return [PSCustomObject]@{
            ItemCount = $count
            SizeBytes = $totalBytes
            SizeMB    = [math]::Round($totalBytes / 1MB, 2)
        }
    } catch {
        return [PSCustomObject]@{ ItemCount = 0; SizeBytes = 0; SizeMB = 0 }
    }
}


function Get-CheckupRecycleBinItemCount {
    # Itens na Lixeira do usuário (Shell.Application, pasta 10). -1 se não der para ler.
    try {
        $shell = New-Object -ComObject Shell.Application
        return [int]$shell.Namespace(10).Items().Count
    } catch {
        return -1
    }
}


# ---------------------------------------------------------------------
# 6. Localizador de Arquivos Duplicados (escanear -> listar -> confirmar)
#    Estágios: tamanho igual -> cabeçalho (8 KB) igual -> SHA-256 completo igual.
#    A varredura só lê e devolve a prévia (items, agrupados por SHA-256). A remoção
#    (Remove-CheckupApprovedDuplicates) só age sobre os itens aprovados na prévia.
# ---------------------------------------------------------------------
$script:CheckupDupMaxPreview = 2000

function Get-CheckupFileSha256Hex {
    param([string]$LiteralPath)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $fs = $null
    try {
        $fs = New-Object IO.FileStream($LiteralPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
        return (-join ($sha.ComputeHash($fs) | ForEach-Object { $_.ToString('x2') }))
    } finally {
        if ($fs) { $fs.Dispose() }
        $sha.Dispose()
    }
}

function Find-CheckupDuplicateFiles {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $false)]
        [string]$SearchPath = "",

        [Parameter(Mandatory = $false)]
        [long]$MinSizeBytes = 10240, # Ignora arquivos menores que 10KB

        [Parameter(Mandatory = $false)]
        [string[]]$ExcludeExtensions = @(".sys", ".dll", ".exe", ".ini", ".dat"),

        # Mantido por compatibilidade: a varredura sempre devolve a prévia
        [switch]$Preview
    )

    Assert-CheckupProfileRoutineNotElevated "A busca de duplicados"
    if (-not $SearchPath -or (-not (Test-Path -LiteralPath $SearchPath -PathType Container))) {
        $SearchPath = Join-Path $env:USERPROFILE "Downloads"
    }
    if (-not (Test-CheckupPathChainSafe $SearchPath)) {
        Write-RoutineLog "error" "A pasta '$SearchPath' não existe ou tem junction/symlink no caminho; nada foi verificado." 100 -items @() -count 0 -exitCode 1
        exit 1
    }

    Write-RoutineLog "running" "Estágio 1: Mapeando tamanhos de arquivos em '$SearchPath'..." 20

    $files = Get-ChildItem -LiteralPath $SearchPath -Recurse -File -Force -ErrorAction SilentlyContinue |
        Where-Object { ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0 }
    $sizeGroups = @{}

    foreach ($fi in $files) {
        try {
            $ext = $fi.Extension.ToLower()
            if ($ExcludeExtensions -contains $ext) { continue }
            $len = $fi.Length
            if ($len -lt $MinSizeBytes) { continue }
            if (-not $sizeGroups.ContainsKey($len)) {
                $sizeGroups[$len] = [System.Collections.Generic.List[string]]::new()
            }
            $sizeGroups[$len].Add($fi.FullName)
        } catch {}
    }

    $candidateGroups = @($sizeGroups.Values | Where-Object { $_.Count -gt 1 })
    $totalCandidates = 0
    foreach ($cg in $candidateGroups) { $totalCandidates += $cg.Count }

    Write-RoutineLog "running" "Estágio 2: Auditando cabeçalhos de $totalCandidates arquivos suspeitos..." 55

    $sha256 = [System.Security.Cryptography.SHA256]::Create()
    $groups = [System.Collections.Generic.List[object]]::new()
    $wastedBytes = 0
    $dupCount = 0

    foreach ($group in $candidateGroups) {
        $headerGroups = @{}
        foreach ($filePath in $group) {
            try {
                $fs = [System.IO.File]::OpenRead($filePath)
                try {
                    $buffer = New-Object byte[] 8192
                    $bytesRead = $fs.Read($buffer, 0, 8192)
                } finally { $fs.Dispose() }
                $headerHash = [System.BitConverter]::ToString($sha256.ComputeHash($buffer, 0, $bytesRead))
                if (-not $headerGroups.ContainsKey($headerHash)) {
                    $headerGroups[$headerHash] = [System.Collections.Generic.List[string]]::new()
                }
                $headerGroups[$headerHash].Add($filePath)
            } catch {}
        }

        # Estágio 3: SHA-256 completo para arquivos com mesmo cabeçalho
        foreach ($hGroup in $headerGroups.Values) {
            if ($hGroup.Count -lt 2) { continue }
            $byHash = @{}
            foreach ($finalFile in $hGroup) {
                try {
                    $h = Get-CheckupFileSha256Hex $finalFile
                    if (-not $byHash.ContainsKey($h)) { $byHash[$h] = [System.Collections.Generic.List[object]]::new() }
                    $fi = New-Object System.IO.FileInfo($finalFile)
                    $byHash[$h].Add([ordered]@{ path = $fi.FullName; size = [long]$fi.Length; sha256 = $h; mtime = $fi.LastWriteTimeUtc.ToString('o') })
                } catch {}
            }
            foreach ($h in $byHash.Keys) {
                $members = @($byHash[$h] | Sort-Object { $_.mtime })
                if ($members.Count -lt 2) { continue }
                $groups.Add($members)
                $dupCount += ($members.Count - 1)
                $wastedBytes += [long]$members[0].size * ($members.Count - 1)
            }
        }
    }
    $sha256.Dispose()

    # Prévia: grupos inteiros até o limite (o mais antigo de cada grupo vem primeiro).
    # Nome $previewList: $preview colidiria com o parâmetro [switch]$Preview (variáveis não diferenciam maiúsculas).
    $previewList = [System.Collections.Generic.List[object]]::new()
    $truncated = $false
    $gi = 0
    # Sort direto na lista (pipeline desmontaria um grupo único em itens soltos)
    $groups.Sort([System.Comparison[object]]{ param($x, $y) ([long]$y[0].size * ($y.Count - 1)).CompareTo([long]$x[0].size * ($x.Count - 1)) })
    foreach ($g in $groups) {
        if (($previewList.Count + $g.Count) -gt $script:CheckupDupMaxPreview) { $truncated = $true; break }
        foreach ($m in $g) { $m.group = $gi; $previewList.Add([PSCustomObject]$m) }
        $gi++
    }

    $dupMb = [math]::Round($wastedBytes / 1MB, 2)
    $msg = if ($groups.Count -eq 0) { "Nenhum arquivo duplicado encontrado em '$SearchPath'." } else { "Prévia: $dupCount cópia(s) redundante(s) em $($groups.Count) grupo(s) (~$dupMb MB) em '$SearchPath'. Nada foi apagado: escolha o que remover." }
    Write-RoutineLog "done" $msg 100 -items @($previewList) -count $previewList.Count -truncated $truncated -extra @{ root = $SearchPath; groups = $groups.Count; redundantMB = $dupMb }
    return $groups
}

# Lixeira do Windows (SHFileOperation com FOF_ALLOWUNDO, sem diálogos). Tipo compilado só aqui,
# na remoção aprovada, e só se ainda não existir na sessão.
function Initialize-CheckupRecycleNative {
    if ('CheckupRecycle' -as [type]) { return $true }
    try {
        Add-Type -ErrorAction Stop -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CheckupRecycle {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct SHFILEOPSTRUCT {
        public IntPtr hwnd; public uint wFunc; public string pFrom; public string pTo;
        public ushort fFlags; public bool fAnyOperationsAborted; public IntPtr hNameMappings; public string lpszProgressTitle;
    }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    static extern int SHFileOperationW(ref SHFILEOPSTRUCT op);
    // FO_DELETE = 3; FOF_SILENT|FOF_NOCONFIRMATION|FOF_ALLOWUNDO|FOF_NOERRORUI|FOF_NOCONFIRMMKDIR
    public static int ToRecycleBin(string path) {
        SHFILEOPSTRUCT op = new SHFILEOPSTRUCT();
        op.wFunc = 3;
        op.pFrom = path + "\0\0";
        op.fFlags = 0x0004 | 0x0010 | 0x0040 | 0x0400 | 0x0200;
        int rc = SHFileOperationW(ref op);
        if (rc == 0 && op.fAnyOperationsAborted) return 1223;
        return rc;
    }
}
'@
        return $true
    } catch {
        return $false
    }
}

function Remove-CheckupApprovedDuplicates {
    # JSON: { format:'checkup-duplicates-approved', version:1, root, items:[{path, sha256, size, keepPath}] }
    param([Parameter(Mandatory = $true)][string]$Json, [Parameter(Mandatory = $true)][string]$Root)
    Assert-CheckupProfileRoutineNotElevated "A remoção de duplicados"
    $doc = $Json | ConvertFrom-Json
    if ($null -eq $doc -or $doc.format -ne 'checkup-duplicates-approved' -or [int]$doc.version -ne 1) { throw "formato da lista aprovada inválido" }
    $rootN = Get-CheckupNormalizedPath $Root
    if ($null -eq $rootN -or -not ([string]$doc.root -ieq $rootN -or (Get-CheckupNormalizedPath ([string]$doc.root)) -ieq $rootN)) {
        Write-RoutineLog "error" "A lista aprovada é de outra pasta ('$($doc.root)'); nada foi removido." 100 -exitCode 2
        exit 2
    }
    if (-not (Test-CheckupPathChainSafe $rootN)) {
        Write-RoutineLog "error" "A pasta '$rootN' tem junction/symlink no caminho; nada foi removido." 100 -exitCode 2
        exit 2
    }
    $items = @($doc.items)
    if ($items.Count -eq 0 -or $items.Count -gt 5000) { throw "lista aprovada vazia ou grande demais" }
    if (-not (Initialize-CheckupRecycleNative)) {
        Write-RoutineLog "error" "Não foi possível acessar a Lixeira do Windows; nada foi removido." 100 -exitCode 1
        exit 1
    }
    $approvedSet = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    foreach ($it in $items) { $n = Get-CheckupNormalizedPath ([string]$it.path); if ($n) { [void]$approvedSet.Add($n) } }

    $removed = 0; $bytes = [long]0; $skipped = @()
    $i = 0
    foreach ($it in $items) {
        $i++
        if (($i % 10) -eq 0) { Write-RoutineLog "running" "Conferindo e movendo para a Lixeira: $i de $($items.Count)..." ([int](10 + 85 * $i / $items.Count)) }
        $p = Get-CheckupNormalizedPath ([string]$it.path)
        $keep = Get-CheckupNormalizedPath ([string]$it.keepPath)
        $hash = [string]$it.sha256
        $size = [long]$it.size
        $why = $null
        if ($null -eq $p -or $null -eq $keep -or $hash -notmatch '^[0-9a-f]{64}$') { $why = "item inválido" }
        elseif (-not (Test-CheckupPathWithin -Child $p -Parent $rootN) -or $p -ieq $rootN) { $why = "fora da pasta verificada" }
        elseif (-not (Test-CheckupPathWithin -Child $keep -Parent $rootN)) { $why = "cópia mantida fora da pasta verificada" }
        elseif ($approvedSet.Contains($keep)) { $why = "a cópia mantida também foi marcada para remoção" }
        elseif (-not (Test-CheckupPathChainSafe $p) -or -not (Test-CheckupPathChainSafe $keep)) { $why = "junction/symlink no caminho ou arquivo ausente" }
        else {
            try {
                $fi = New-Object IO.FileInfo($p)
                if ($fi.Length -ne $size) { $why = "tamanho mudou desde a prévia" }
                elseif ((Get-CheckupFileSha256Hex $p) -ne $hash) { $why = "conteúdo mudou desde a prévia" }
                elseif ((Get-CheckupFileSha256Hex $keep) -ne $hash) { $why = "a cópia mantida mudou ou sumiu" }
            } catch { $why = "não foi possível ler ($($_.Exception.Message))" }
        }
        if ($why) { $skipped += "$([IO.Path]::GetFileName([string]$it.path)): $why"; continue }
        $rc = [CheckupRecycle]::ToRecycleBin($p)
        if ($rc -eq 0 -and -not [IO.File]::Exists($p)) { $removed++; $bytes += $size }
        else { $skipped += "$([IO.Path]::GetFileName($p)): a Lixeira recusou (código $rc)" }
    }
    $mb = [math]::Round($bytes / 1MB, 2)
    $outcome = if ($skipped.Count -eq 0) { "done" } elseif ($removed -gt 0) { "partial" } else { "error" }
    $note = if ($skipped.Count -gt 0) { " Mantidos: $($skipped.Count) ($((@($skipped) | Select-Object -First 5) -join '; '))." } else { "" }
    Write-RoutineLog $outcome "$removed duplicado(s) movido(s) para a Lixeira (~$mb MB); a cópia escolhida de cada grupo foi mantida.$note" 100 -metricDeltaMB $mb -itemsAffected $removed -itemsIgnored $skipped.Count -exitCode $(if ($outcome -eq "error") { 1 } else { 0 })
    if ($outcome -eq "error") { exit 1 }
}

# ---------------------------------------------------------------------
# 7. Limpador de Caches de Nuvem (Cloud Drive Cleaner)
#    NUNCA toca em DriveFS\*\content_cache nem em OfficeFileCache: ambos podem
#    conter alterações ainda não sincronizadas (perda de dados).
#    Só limpa logs/caches comprovadamente descartáveis, e só com os clientes fechados.
# ---------------------------------------------------------------------
function Invoke-CheckupCloudDriveCleaner {
    [CmdletBinding()]
    param(
        [switch]$CleanDriveFSCache = $true,
        [switch]$CleanOneDriveLogs = $true,
        [switch]$CleanDropboxCache = $true
    )

    Assert-CheckupProfileRoutineNotElevated "A limpeza de caches de nuvem"
    Write-RoutineLog "running" "Verificando se clientes de nuvem e do Office estão em execução..." 15
    $blockingNames = @("OneDrive", "GoogleDriveFS", "Dropbox", "WINWORD", "EXCEL", "POWERPNT")
    $runningProcs = @(Get-Process -Name $blockingNames -ErrorAction SilentlyContinue)
    if ($runningProcs.Count -gt 0) {
        $names = ($runningProcs | Select-Object -ExpandProperty ProcessName -Unique) -join ", "
        Write-RoutineLog "warning" "Limpeza de nuvem não executada: $names em execução. Feche esses programas e tente de novo. (Caches de conteúdo do Google Drive e o OfficeFileCache nunca são apagados, pois podem ter alterações não sincronizadas.)" 100
        return
    }

    $stats = New-CheckupCleanStats

    # 1. Microsoft OneDrive (somente logs)
    if ($CleanOneDriveLogs) {
        Write-RoutineLog "running" "Limpando logs do OneDrive..." 35
        $oneDriveTargets = @(
            "$env:LOCALAPPDATA\Microsoft\OneDrive\logs",
            "$env:LOCALAPPDATA\Microsoft\OneDrive\setup\logs"
        )
        foreach ($target in $oneDriveTargets) {
            Clear-CheckupDirectorySafe -LiteralPath $target -Stats $stats -FilesOnly
        }
    }

    # 2. Google Drive for Desktop (somente a pasta de logs; content_cache é preservado)
    if ($CleanDriveFSCache) {
        Write-RoutineLog "running" "Limpando logs do Google Drive (content_cache preservado)..." 65
        Clear-CheckupDirectorySafe -LiteralPath "$env:LOCALAPPDATA\Google\DriveFS\Logs" -Stats $stats -FilesOnly
    }

    # 3. Dropbox (.dropbox.cache guarda apenas cópias temporárias de transferência)
    if ($CleanDropboxCache) {
        Write-RoutineLog "running" "Limpando cache de transferência do Dropbox..." 85
        Clear-CheckupDirectorySafe -LiteralPath "$env:USERPROFILE\Dropbox\.dropbox.cache" -Stats $stats -FilesOnly
    }

    $mbReclaimed = [math]::Round($stats.Bytes / 1MB, 2)
    Write-RoutineLog "done" "Logs e caches descartáveis de nuvem limpos: $mbReclaimed MB recuperados em $($stats.Files) arquivos. Caches de conteúdo (Google Drive) e OfficeFileCache foram preservados." 100 -metricDeltaMB $mbReclaimed -itemsAffected $stats.Files
}
Set-Alias -Name Clear-CheckupCloudCache -Value Invoke-CheckupCloudDriveCleaner -ErrorAction SilentlyContinue



# ---------------------------------------------------------------------
# 8. Auditoria & Verificação de Drivers do Windows (Driver Health)
# ---------------------------------------------------------------------
function Invoke-CheckupDriverAudit {
    Write-RoutineLog "running" "Auditando dispositivos de hardware e falhas no Gerenciador de Dispositivos..." 20

    # Só dispositivos presentes: fantasmas (desconectados, CM_PROB_PHANTOM = 45) não são problema real.
    $problemDevices = @(Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object {
        $code = [int]$_.ConfigManagerErrorCode
        $_.Status -ne "OK" -and $code -ne 0 -and $code -ne 45
    })

    $problemCount = if ($problemDevices) { @($problemDevices).Count } else { 0 }

    Write-RoutineLog "running" "Auditando drivers assinados (WHQL) no sistema..." 55
    $drivers = Get-CimInstance Win32_PnPSignedDriver -ErrorAction SilentlyContinue
    $totalDrivers = if ($drivers) { @($drivers).Count } else { 0 }
    $unsignedCount = if ($drivers) { (@($drivers | Where-Object { $_.IsSigned -eq $false })).Count } else { 0 }

    Write-RoutineLog "running" "Consultando catálogo oficial do Windows Update para drivers pendentes..." 80
    $pendingDriversCount = 0
    try {
        $updateSession = New-Object -ComObject Microsoft.Update.Session
        $searcher = $updateSession.CreateUpdateSearcher()
        $searcher.ServerSelection = 2
        $searchResult = $searcher.Search("IsInstalled=0 and Type='Driver'")
        if ($searchResult -and $searchResult.Updates) {
            $pendingDriversCount = $searchResult.Updates.Count
        }
    } catch {}

    $summaryMsg = "Auditoria de Drivers: $totalDrivers drivers avaliados. $problemCount dispositivo(s) com alerta. $pendingDriversCount atualização(ões) oficial(is) no Windows Update."
    Write-RoutineLog "done" $summaryMsg 100
}


# ---------------------------------------------------------------------
# 9. Otimizador de Desempenho / Congelador de Processos (EcoQoS / Sleep)
# ---------------------------------------------------------------------
# Compilado só quando o Otimizador de Processos roda, e só se o tipo ainda não existir na sessão
function Initialize-CheckupProcessController {
    if (([System.Management.Automation.PSTypeName]'CheckUP.ProcessController').Type) { return }
    try {
        Add-Type -MemberDefinition @'
        [StructLayout(LayoutKind.Sequential)]
        public struct PROCESS_POWER_THROTTLING_STATE
        {
            public uint Version;
            public uint ControlMask;
            public uint StateMask;
        }

        public const uint PROCESS_POWER_THROTTLING_CURRENT_VERSION = 1;
        public const uint PROCESS_POWER_THROTTLING_EXECUTION_SPEED = 0x1;
        public const int ProcessPowerThrottling = 4;

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool SetProcessInformation(
            IntPtr hProcess,
            int processInformationClass,
            ref PROCESS_POWER_THROTTLING_STATE processInformation,
            uint processInformationSize
        );

        [DllImport("ntdll.dll", SetLastError = true)]
        public static extern int NtSuspendProcess(IntPtr processHandle);

        [DllImport("ntdll.dll", SetLastError = true)]
        public static extern int NtResumeProcess(IntPtr processHandle);

        [DllImport("psapi.dll", SetLastError = true)]
        public static extern bool EmptyWorkingSet(IntPtr hProcess);

        public static bool EnableEcoQoS(IntPtr hProcess)
        {
            try
            {
                PROCESS_POWER_THROTTLING_STATE powerThrottling = new PROCESS_POWER_THROTTLING_STATE
                {
                    Version = PROCESS_POWER_THROTTLING_CURRENT_VERSION,
                    ControlMask = PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
                    StateMask = PROCESS_POWER_THROTTLING_EXECUTION_SPEED
                };
                uint size = (uint)Marshal.SizeOf(typeof(PROCESS_POWER_THROTTLING_STATE));
                return SetProcessInformation(hProcess, ProcessPowerThrottling, ref powerThrottling, size);
            }
            catch
            {
                return false;
            }
        }
'@ -Name "ProcessController" -Namespace "CheckUP" -ErrorAction SilentlyContinue
    } catch {}
}

function Set-CheckupProcessSleepState {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $false)]
        [Alias("TargetProcessNames")]
        [string[]]$ProcessName = @(),

        [Parameter(Mandatory = $false)]
        [ValidateSet("Sleep", "Wake", "EcoMode")]
        [string]$Action = "EcoMode",

        [switch]$Suspend = $false
    )

    if ($Suspend) {
        $Action = "Sleep"
    }

    Initialize-CheckupProcessController

    # Se nenhum processo foi especificado, aplica EcoMode nos processos pesados de segundo plano seguros
    # (OneDrive e Dropbox foram removidos da lista padrão para evitar travamento do Explorer caso Sleep seja usado)
    $targetProcs = if ($ProcessName -and $ProcessName.Count -gt 0 -and (-not [string]::IsNullOrWhiteSpace($ProcessName[0]))) {
        $ProcessName
    } else {
        @("Spotify", "Discord", "EpicGamesLauncher", "Steam")
    }

    $affectedCount = 0
    $reclaimedRamBytes = 0

    foreach ($pName in $targetProcs) {
        $procs = Get-Process -Name $pName -ErrorAction SilentlyContinue
        if ($procs) {
            foreach ($p in $procs) {
                try {
                    switch ($Action) {
                        "Sleep" {
                            if ([System.Management.Automation.PSTypeName]'CheckUP.ProcessController'.Type) {
                                [CheckUP.ProcessController]::NtSuspendProcess($p.Handle) | Out-Null
                                $affectedCount++
                            }
                        }
                        "Wake" {
                            if ([System.Management.Automation.PSTypeName]'CheckUP.ProcessController'.Type) {
                                [CheckUP.ProcessController]::NtResumeProcess($p.Handle) | Out-Null
                                $affectedCount++
                            }
                        }
                        "EcoMode" {
                            $wsBefore = $p.WorkingSet64
                            $p.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::Idle
                            if ([System.Management.Automation.PSTypeName]'CheckUP.ProcessController'.Type) {
                                [CheckUP.ProcessController]::EnableEcoQoS($p.Handle) | Out-Null
                                [CheckUP.ProcessController]::EmptyWorkingSet($p.Handle) | Out-Null
                            }
                            $p.Refresh()
                            $wsAfter = $p.WorkingSet64
                            if ($wsBefore -gt $wsAfter) {
                                $reclaimedRamBytes += ($wsBefore - $wsAfter)
                            }
                            $affectedCount++
                        }
                    }
                } catch {
                } finally {
                    if ($null -ne $p) {
                        $p.Dispose()
                    }
                }
            }
        }
    }

    $ramDeltaMB = [math]::Round($reclaimedRamBytes / 1MB, 2)
    $ramInfo = if ($Action -eq "EcoMode" -or $ramDeltaMB -gt 0) { " ($ramDeltaMB MB de RAM física liberados)" } else { "" }
    $actionName = switch ($Action) {
        "Sleep"   { "colocados em Sleep (0% CPU)" }
        "Wake"    { "reativados" }
        "EcoMode" { "otimizados no Modo EcoQoS (Prioridade Ociosa + Working Set RAM liberado)" }
    }

    $doneMsg = "Otimização de Processos concluída: $affectedCount instâncias $actionName com sucesso!$ramInfo"
    $logCmd = Get-Command Write-RoutineLog -ErrorAction SilentlyContinue
    if ($logCmd -and $logCmd.Parameters.ContainsKey('metricDeltaMB')) {
        Write-RoutineLog "done" $doneMsg 100 -metricDeltaMB $ramDeltaMB -itemsAffected $affectedCount
    } else {
        try {
            Write-RoutineLog "done" $doneMsg 100 -metricDeltaMB $ramDeltaMB -itemsAffected $affectedCount
        } catch {
            Write-RoutineLog "done" $doneMsg 100
        }
    }
}
Set-Alias -Name Set-CheckupProcessEcoMode -Value Set-CheckupProcessSleepState -ErrorAction SilentlyContinue

