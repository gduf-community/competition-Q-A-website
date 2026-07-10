[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$PublicRepoPath,

    [string]$SourceRepoPath,

    [string]$BaseRef = "origin/main",

    [string]$HeadRef = "HEAD",

    [switch]$Apply
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($SourceRepoPath)) {
    $SourceRepoPath = Join-Path $PSScriptRoot ".."
}

function Resolve-RepoPath {
    param([Parameter(Mandatory = $true)][string]$Path)

    return (Resolve-Path -LiteralPath $Path).Path
}

function Invoke-Git {
    param(
        [Parameter(Mandatory = $true)][string]$RepoPath,
        [Parameter(Mandatory = $true)][string[]]$Arguments,
        [switch]$AllowFailure
    )

    $previousErrorActionPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        $output = & git -c core.excludesfile= -C $RepoPath @Arguments 2>&1
        $exitCode = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $previousErrorActionPreference
    }

    if ($exitCode -ne 0 -and -not $AllowFailure) {
        $message = ($output | Out-String).Trim()
        throw "git $($Arguments -join ' ') failed with exit code ${exitCode}: $message"
    }

    return [pscustomobject]@{
        ExitCode = $exitCode
        Output = @($output)
    }
}

function Set-ActionOutput {
    param(
        [Parameter(Mandatory = $true)][string]$Name,
        [Parameter(Mandatory = $true)][string]$Value
    )

    if ($env:GITHUB_OUTPUT) {
        Add-Content -LiteralPath $env:GITHUB_OUTPUT -Value "${Name}=${Value}" -Encoding utf8
    }
}

function Normalize-RepoPath {
    param([Parameter(Mandatory = $true)][string]$Path)

    return $Path.Replace("\", "/")
}

function Test-PublicUiPath {
    param([Parameter(Mandatory = $true)][string]$Path)

    $normalized = Normalize-RepoPath $Path
    $allowedRoot = $normalized.StartsWith("src/", [System.StringComparison]::Ordinal) -or
        $normalized.StartsWith("public/", [System.StringComparison]::Ordinal)

    if (-not $allowedRoot) {
        return $false
    }

    $deniedPrefixes = @(
        "src/actions/",
        "src/app/api/",
        "src/lib/auth/",
        "src/lib/db/",
        "src/lib/security/",
        "src/lib/server/",
        "src/lib/storage/",
        "src/server/"
    )

    foreach ($prefix in $deniedPrefixes) {
        if ($normalized.StartsWith($prefix, [System.StringComparison]::Ordinal)) {
            return $false
        }
    }

    $deniedFiles = @(
        "src/lib/mock-data.ts",
        "src/proxy.ts"
    )

    return -not ($deniedFiles -contains $normalized)
}

function Test-TrackedInPublicRepo {
    param(
        [Parameter(Mandatory = $true)][string]$RepoPath,
        [Parameter(Mandatory = $true)][string]$Path
    )

    $result = Invoke-Git -RepoPath $RepoPath -Arguments @(
        "ls-files",
        "--error-unmatch",
        "--",
        $Path
    ) -AllowFailure

    return $result.ExitCode -eq 0
}

function Assert-NoAddedSecrets {
    param([Parameter(Mandatory = $true)][string]$PatchPath)

    $addedText = (Get-Content -LiteralPath $PatchPath -Encoding utf8 |
        Where-Object { $_.StartsWith("+") -and -not $_.StartsWith("+++") } |
        ForEach-Object { $_.Substring(1) }) -join "`n"

    $patterns = @(
        "-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----",
        "github_pat_[A-Za-z0-9_]{20,}",
        "gh[pousr]_[A-Za-z0-9]{20,}",
        "AKIA[0-9A-Z]{16}",
        "(?i)(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?)://[^\s:]+:[^\s@]+@"
    )

    foreach ($pattern in $patterns) {
        if ($addedText -match $pattern) {
            throw "The generated public patch matched a sensitive-content pattern. Review it manually before publishing."
        }
    }
}

$sourceRepo = Resolve-RepoPath $SourceRepoPath
$publicRepo = Resolve-RepoPath $PublicRepoPath

Invoke-Git -RepoPath $sourceRepo -Arguments @("rev-parse", "--is-inside-work-tree") | Out-Null
Invoke-Git -RepoPath $publicRepo -Arguments @("rev-parse", "--is-inside-work-tree") | Out-Null
Invoke-Git -RepoPath $sourceRepo -Arguments @("rev-parse", "--verify", "${BaseRef}^{commit}") | Out-Null
Invoke-Git -RepoPath $sourceRepo -Arguments @("rev-parse", "--verify", "${HeadRef}^{commit}") | Out-Null

$publicStatus = Invoke-Git -RepoPath $publicRepo -Arguments @("status", "--porcelain")
if ($publicStatus.Output.Count -gt 0) {
    throw "The public repository checkout must be clean before synchronization."
}

$range = "${BaseRef}...${HeadRef}"
$statusResult = Invoke-Git -RepoPath $sourceRepo -Arguments @(
    "-c",
    "core.quotepath=false",
    "diff",
    "--name-status",
    "--find-renames",
    $range,
    "--"
)

$eligiblePaths = [System.Collections.Generic.List[string]]::new()
$skipped = [System.Collections.Generic.List[string]]::new()

foreach ($line in $statusResult.Output) {
    if ([string]::IsNullOrWhiteSpace($line)) {
        continue
    }

    $parts = $line -split "`t"
    $status = $parts[0]
    $paths = @($parts | Select-Object -Skip 1 | ForEach-Object { Normalize-RepoPath $_ })

    if ($paths.Count -eq 0) {
        continue
    }

    $allPathsEligible = $true
    foreach ($path in $paths) {
        if (-not (Test-PublicUiPath $path)) {
            $allPathsEligible = $false
            $skipped.Add("${status}`t${path}`toutside public UI boundary")
            continue
        }

        if (-not (Test-TrackedInPublicRepo -RepoPath $publicRepo -Path $path)) {
            $allPathsEligible = $false
            $skipped.Add("${status}`t${path}`tnot already tracked by public repository")
        }
    }

    if ($allPathsEligible) {
        foreach ($path in $paths) {
            if (-not $eligiblePaths.Contains($path)) {
                $eligiblePaths.Add($path)
            }
        }
    }
}

Write-Host "Public UI synchronization range: $range"

if ($skipped.Count -gt 0) {
    Write-Host "Skipped private-only or unapproved paths:"
    foreach ($entry in $skipped) {
        Write-Host "  $entry"
    }
}

Set-ActionOutput -Name "eligible_count" -Value ([string]$eligiblePaths.Count)
Set-ActionOutput -Name "skipped_count" -Value ([string]$skipped.Count)

if ($eligiblePaths.Count -eq 0) {
    Write-Host "No public UI files are eligible for synchronization."
    Set-ActionOutput -Name "changed" -Value "false"
    exit 0
}

foreach ($path in $eligiblePaths) {
    $numStat = Invoke-Git -RepoPath $sourceRepo -Arguments @(
        "diff",
        "--numstat",
        $range,
        "--",
        $path
    )

    if (($numStat.Output -join "`n") -match "(?m)^-\s+-\s+") {
        throw "Binary change '$path' requires a manual public-repository review."
    }
}

$patchPath = Join-Path ([System.IO.Path]::GetTempPath()) (
    "public-ui-sync-{0}.patch" -f ([System.Guid]::NewGuid().ToString("N"))
)

try {
    $diffArguments = [System.Collections.Generic.List[string]]::new()
    foreach ($argument in @(
        "-c",
        "core.quotepath=false",
        "diff",
        "--binary",
        "--full-index",
        "--output=${patchPath}",
        $range,
        "--"
    )) {
        $diffArguments.Add($argument)
    }
    foreach ($path in $eligiblePaths) {
        $diffArguments.Add($path)
    }

    Invoke-Git -RepoPath $sourceRepo -Arguments $diffArguments.ToArray() | Out-Null

    if (-not (Test-Path -LiteralPath $patchPath) -or (Get-Item -LiteralPath $patchPath).Length -eq 0) {
        Write-Host "The eligible file set produced an empty patch."
        Set-ActionOutput -Name "changed" -Value "false"
        exit 0
    }

    Assert-NoAddedSecrets -PatchPath $patchPath

    $checkResult = Invoke-Git -RepoPath $publicRepo -Arguments @(
        "apply",
        "--check",
        "--whitespace=nowarn",
        $patchPath
    ) -AllowFailure

    if ($checkResult.ExitCode -ne 0) {
        $details = ($checkResult.Output | Out-String).Trim()
        throw "The private PR patch conflicts with the public repository and needs manual porting: $details"
    }

    if (-not $Apply) {
        Write-Host "Dry run succeeded. Re-run with -Apply to update the public checkout."
        Write-Host "Eligible paths:"
        foreach ($path in $eligiblePaths) {
            Write-Host "  $path"
        }
        Set-ActionOutput -Name "changed" -Value "true"
        exit 0
    }

    Invoke-Git -RepoPath $publicRepo -Arguments @(
        "apply",
        "--whitespace=nowarn",
        $patchPath
    ) | Out-Null

    $resultingStatus = Invoke-Git -RepoPath $publicRepo -Arguments @("status", "--porcelain")
    $changed = $resultingStatus.Output.Count -gt 0
    Set-ActionOutput -Name "changed" -Value ($changed.ToString().ToLowerInvariant())

    if ($changed) {
        Write-Host "Applied public UI changes:"
        foreach ($line in $resultingStatus.Output) {
            Write-Host "  $line"
        }
    }
}
finally {
    if (Test-Path -LiteralPath $patchPath) {
        Remove-Item -LiteralPath $patchPath -Force
    }
}
