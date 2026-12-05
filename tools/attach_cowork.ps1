#Requires -Version 5.1
<#
.SYNOPSIS
    Attach the dev-cowork five-role multi-agent framework to a target project.

.DESCRIPTION
    Performs zero-global-pollution project-local mounting for all three hosts
    (Codex, Antigravity, Claude Code) in one command:
      1. <project>\.agents\skills\*       (Junction links to 6 cowork skills)
      2. <project>\.agents\agents\*       (Copies of 3 agy agent personas)
      3. <project>\.codex\config.toml     (Codex Leader MCP config)
      4. <project>\.agents\mcp_config.json (Antigravity Leader MCP config)
      5. <project>\.mcp.json              (Claude Code Leader MCP config)
      6. <project>\.cowork\config.json    (Role routing, defaults & claude_transport)
      7. <project>\.gitignore             (Idempotent ignore entries)

    Global ~/.codex/config.toml is NOT touched unless -TrustInCodex is explicitly
    specified (and is always backed up with a timestamp before modification).
#>

[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$ProjectPath,

    [ValidateSet('auto', 'codex', 'antigravity', 'claude')]
    [string]$DefaultLeader = 'auto',

    [string]$ClaudeConfigDir = '',

    [switch]$TrustInCodex,

    [switch]$ForceConfig,

    [string[]]$WriterAllowedRoots = @()
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $Utf8NoBom
$OutputEncoding = $Utf8NoBom

# ─── Helpers ─────────────────────────────────────────────────────────────────

function Resolve-FullPath {
    param([string]$Path)
    return ([System.IO.Path]::GetFullPath($Path)).TrimEnd([char[]]@('\', '/'))
}

function Write-Utf8File {
    param([string]$Path, [string]$Content)
    $parent = Split-Path -Parent $Path
    if ($parent -and -not (Test-Path -LiteralPath $parent)) {
        New-Item -ItemType Directory -Path $parent -Force | Out-Null
    }
    [System.IO.File]::WriteAllText($Path, $Content, $Utf8NoBom)
}

function Format-TomlString {
    param([string]$Value)
    if ($null -eq $Value) { $Value = '' }
    $escaped = $Value.Replace('\', '\\').Replace('"', '\"').Replace("`r", '\r').Replace("`n", '\n').Replace("`t", '\t')
    return '"' + $escaped + '"'
}

function ConvertTo-JsonStringArray {
    param([string[]]$Items)
    $encoded = New-Object System.Collections.Generic.List[string]
    foreach ($item in $Items) {
        $encoded.Add((Format-TomlString $item))
    }
    return '[' + ($encoded -join ',') + ']'
}

function Test-RealPythonExe {
    param([string]$Candidate)
    if ([string]::IsNullOrWhiteSpace($Candidate)) { return $false }
    if (-not (Test-Path -LiteralPath $Candidate -PathType Leaf)) { return $false }
    if ($Candidate -like '*\Microsoft\WindowsApps\*') { return $false }
    try {
        $null = & $Candidate --version 2>&1
        return ($LASTEXITCODE -eq 0)
    } catch {
        return $false
    }
}

function Find-PythonBin {
    if ($env:COWORK_PYTHON_BIN -and (Test-RealPythonExe $env:COWORK_PYTHON_BIN)) {
        return (Resolve-FullPath $env:COWORK_PYTHON_BIN)
    }
    $candidates = New-Object System.Collections.Generic.List[string]
    foreach ($cmdName in @('python', 'python3')) {
        $found = @(Get-Command $cmdName -All -ErrorAction SilentlyContinue)
        foreach ($c in $found) {
            if ($c.CommandType -eq 'Application' -and $c.Source) {
                $candidates.Add($c.Source)
            }
        }
    }
    if ($env:CONDA_PREFIX) {
        $candidates.Add((Join-Path $env:CONDA_PREFIX 'python.exe'))
    }
    foreach ($cand in ($candidates | Select-Object -Unique)) {
        if (Test-RealPythonExe $cand) {
            return (Resolve-FullPath $cand)
        }
    }
    return 'python'
}

function Find-ClaudeBin {
    if ($env:CLAUDE_BIN -and (Test-Path -LiteralPath $env:CLAUDE_BIN -PathType Leaf)) {
        return (Resolve-FullPath $env:CLAUDE_BIN)
    }
    $exeCmd = Get-Command 'claude.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($exeCmd -and $exeCmd.Source -and (Test-Path -LiteralPath $exeCmd.Source -PathType Leaf)) {
        return (Resolve-FullPath $exeCmd.Source)
    }
    $candidates = New-Object System.Collections.Generic.List[string]
    if ($env:APPDATA) {
        $npmBase = Join-Path $env:APPDATA 'npm\node_modules\@anthropic-ai\claude-code'
        $candidates.Add((Join-Path $npmBase 'bin\claude.exe'))
        $candidates.Add((Join-Path $npmBase 'node_modules\@anthropic-ai\claude-code-win32-x64\claude.exe'))
    }
    if ($env:USERPROFILE) {
        $candidates.Add((Join-Path $env:USERPROFILE '.local\bin\claude.exe'))
        $candidates.Add((Join-Path $env:USERPROFILE '.claude\local\claude.exe'))
    }
    if ($env:LOCALAPPDATA) {
        $candidates.Add((Join-Path $env:LOCALAPPDATA 'Programs\claude\claude.exe'))
    }
    foreach ($p in $candidates) {
        if (Test-Path -LiteralPath $p -PathType Leaf) {
            return (Resolve-FullPath $p)
        }
    }
    $cmdFallback = Get-Command 'claude.cmd' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmdFallback -and $cmdFallback.Source) {
        return (Resolve-FullPath $cmdFallback.Source)
    }
    return 'claude'
}

function Find-AgyBin {
    if ($env:AGY_BIN -and (Test-Path -LiteralPath $env:AGY_BIN -PathType Leaf)) {
        return (Resolve-FullPath $env:AGY_BIN)
    }
    $exeCmd = Get-Command 'agy.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($exeCmd -and $exeCmd.Source -and (Test-Path -LiteralPath $exeCmd.Source -PathType Leaf)) {
        return (Resolve-FullPath $exeCmd.Source)
    }
    $candidates = New-Object System.Collections.Generic.List[string]
    if ($env:LOCALAPPDATA) {
        $candidates.Add((Join-Path $env:LOCALAPPDATA 'agy\bin\agy.exe'))
        $candidates.Add((Join-Path $env:LOCALAPPDATA 'Programs\Antigravity\bin\agy.exe'))
    }
    if ($env:USERPROFILE) {
        $candidates.Add((Join-Path $env:USERPROFILE '.antigravity\bin\agy.exe'))
    }
    foreach ($p in $candidates) {
        if (Test-Path -LiteralPath $p -PathType Leaf) {
            return (Resolve-FullPath $p)
        }
    }
    $anyAgy = Get-Command 'agy' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($anyAgy -and $anyAgy.Source) {
        return (Resolve-FullPath $anyAgy.Source)
    }
    return 'agy'
}

function Find-CodexBin {
    if ($env:CODEX_BIN -and (Test-Path -LiteralPath $env:CODEX_BIN -PathType Leaf)) {
        return (Resolve-FullPath $env:CODEX_BIN)
    }
    $exeCmd = Get-Command 'codex.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($exeCmd -and $exeCmd.Source -and (Test-Path -LiteralPath $exeCmd.Source -PathType Leaf)) {
        return (Resolve-FullPath $exeCmd.Source)
    }
    $npmRoots = New-Object System.Collections.Generic.List[string]
    $cmdFallback = Get-Command 'codex.cmd' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmdFallback -and $cmdFallback.Source) {
        $npmRoots.Add((Join-Path (Split-Path -Parent $cmdFallback.Source) 'node_modules\@openai'))
    }
    if ($env:APPDATA) {
        $npmRoots.Add((Join-Path $env:APPDATA 'npm\node_modules\@openai'))
    }
    foreach ($root in ($npmRoots | Select-Object -Unique)) {
        if (-not (Test-Path -LiteralPath $root -PathType Container)) { continue }
        $known = @(
            (Join-Path $root 'codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe'),
            (Join-Path $root 'codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\codex\codex.exe'),
            (Join-Path $root 'codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe')
        )
        foreach ($p in $known) {
            if (Test-Path -LiteralPath $p -PathType Leaf) {
                return (Resolve-FullPath $p)
            }
        }
        $foundExe = Get-ChildItem -LiteralPath $root -Recurse -Filter 'codex.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($foundExe) {
            return (Resolve-FullPath $foundExe.FullName)
        }
    }
    if ($cmdFallback -and $cmdFallback.Source) {
        return (Resolve-FullPath $cmdFallback.Source)
    }
    return 'codex'
}

function Should-WriteConfig {
    param([string]$TargetPath, [switch]$Force)
    if ($Force -or -not (Test-Path -LiteralPath $TargetPath)) {
        return $true
    }
    Write-Warning "Skipping existing config (pass -ForceConfig to overwrite): $TargetPath"
    return $false
}

function Ensure-SkillJunction {
    param([string]$LinkPath, [string]$TargetDir, [switch]$Force)
    $parent = Split-Path -Parent $LinkPath
    if (-not (Test-Path -LiteralPath $parent)) {
        New-Item -ItemType Directory -Path $parent -Force | Out-Null
    }
    if (Test-Path -LiteralPath $LinkPath) {
        $item = Get-Item -LiteralPath $LinkPath -Force
        $isLink = $item.LinkType -in @('Junction', 'SymbolicLink')
        if ($isLink) {
            $currentTarget = ''
            if ($item.Target) {
                $rawTarget = if ($item.Target -is [array]) { $item.Target[0] } else { [string]$item.Target }
                $currentTarget = Resolve-FullPath $rawTarget
            }
            if ([System.StringComparer]::OrdinalIgnoreCase.Equals($currentTarget, (Resolve-FullPath $TargetDir))) {
                return 'unchanged'
            }
            [System.IO.Directory]::Delete($LinkPath, $false)
        } elseif ($Force) {
            Remove-Item -LiteralPath $LinkPath -Recurse -Force
        } else {
            Write-Warning "Real directory exists at $LinkPath (pass -ForceConfig to replace)."
            return 'skipped'
        }
    }
    New-Item -ItemType Junction -Path $LinkPath -Target $TargetDir | Out-Null
    return 'linked'
}

function Update-ProjectGitignore {
    param([string]$TargetProject)
    $gitignorePath = Join-Path $TargetProject '.gitignore'
    $markerStart = '# >>> dev-cowork managed >>>'
    $markerEnd = '# <<< dev-cowork managed <<<'
    $managedEntries = @(
        '.cowork/',
        '.codex/',
        '.agents/',
        '.mcp.json',
        '.claude-profiles/'
    )
    $block = ($markerStart + "`n" + ($managedEntries -join "`n") + "`n" + $markerEnd + "`n")

    if (-not (Test-Path -LiteralPath $gitignorePath)) {
        Write-Utf8File -Path $gitignorePath -Content $block
        return 'created'
    }

    $existing = [System.IO.File]::ReadAllText($gitignorePath, [System.Text.Encoding]::UTF8)
    $normalized = $existing.Replace("`r`n", "`n")
    $pattern = '(?s)' + [regex]::Escape($markerStart) + '.*?' + [regex]::Escape($markerEnd) + '\n?'
    if ([regex]::IsMatch($normalized, $pattern)) {
        $updated = [regex]::Replace($normalized, $pattern, $block)
        if ($updated -ne $normalized) {
            Write-Utf8File -Path $gitignorePath -Content $updated
            return 'updated'
        }
        return 'unchanged'
    }

    $prefix = if ($normalized.Length -gt 0 -and -not $normalized.EndsWith("`n")) { "`n`n" } elseif ($normalized.Length -gt 0) { "`n" } else { '' }
    Write-Utf8File -Path $gitignorePath -Content ($normalized + $prefix + $block)
    return 'appended'
}

function Add-CodexProjectTrust {
    param([string]$TargetProject)
    $codexDir = Join-Path $HOME '.codex'
    $codexConfig = Join-Path $codexDir 'config.toml'
    if (-not (Test-Path -LiteralPath $codexDir)) {
        New-Item -ItemType Directory -Path $codexDir -Force | Out-Null
    }

    $existing = ''
    if (Test-Path -LiteralPath $codexConfig) {
        $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
        $backupPath = "$codexConfig.bak-$stamp"
        Copy-Item -LiteralPath $codexConfig -Destination $backupPath -Force
        Write-Host "Backed up global Codex config to: $backupPath"
        $existing = [System.IO.File]::ReadAllText($codexConfig, [System.Text.Encoding]::UTF8).Replace("`r`n", "`n")
    }

    $sectionHeader = '[projects.' + (Format-TomlString $TargetProject) + ']'
    if ($existing.Contains($sectionHeader)) {
        Write-Host "Codex global config already contains project entry for: $TargetProject"
        return
    }

    $addition = "`n" + $sectionHeader + "`ntrust_level = ""trusted""`n"
    $prefix = if ($existing.Length -gt 0 -and -not $existing.EndsWith("`n")) { "`n" } else { '' }
    Write-Utf8File -Path $codexConfig -Content ($existing + $prefix + $addition)
    Write-Host "Added trusted project entry to: $codexConfig"
}

# ─── Resolve Paths & Binaries ────────────────────────────────────────────────

$FrameworkRoot = Resolve-FullPath (Split-Path -Parent $PSScriptRoot)
$SkillsSrcDir = Join-Path $FrameworkRoot 'skills'
$AgentsSrcDir = Join-Path $FrameworkRoot 'agents'
$McpSrcDir = Join-Path $FrameworkRoot 'mcp-servers'

foreach ($requiredDir in @($SkillsSrcDir, $AgentsSrcDir, $McpSrcDir)) {
    if (-not (Test-Path -LiteralPath $requiredDir -PathType Container)) {
        throw "Framework directory missing: $requiredDir"
    }
}

if (-not (Test-Path -LiteralPath $ProjectPath)) {
    New-Item -ItemType Directory -Path $ProjectPath -Force | Out-Null
}
$ResolvedProject = Resolve-FullPath $ProjectPath

$ResolvedWriterRoots = New-Object System.Collections.Generic.List[string]
if ($WriterAllowedRoots.Count -gt 0) {
    foreach ($r in $WriterAllowedRoots) {
        if (-not [string]::IsNullOrWhiteSpace($r)) {
            $ResolvedWriterRoots.Add((Resolve-FullPath $r))
        }
    }
}
if ($ResolvedWriterRoots.Count -eq 0) {
    $ResolvedWriterRoots.Add($ResolvedProject)
}
$WriterAllowedRootsArray = @($ResolvedWriterRoots | Select-Object -Unique)
$WriterAllowedRootsJson = ConvertTo-JsonStringArray $WriterAllowedRootsArray

$PythonBin = Find-PythonBin
$ClaudeBin = Find-ClaudeBin
$AgyBin = Find-AgyBin
$CodexBin = Find-CodexBin

$CodexExecServer = Resolve-FullPath (Join-Path $McpSrcDir 'codex-exec\server.py')
$AgyExecServer = Resolve-FullPath (Join-Path $McpSrcDir 'antigravity-exec\server.py')
$ClaudeReviewServer = Resolve-FullPath (Join-Path $McpSrcDir 'claude-review\server.py')
$ModelWorkerServer = Resolve-FullPath (Join-Path $McpSrcDir 'model-worker\server.py')

$ResolvedClaudeConfigDir = ''
if (-not [string]::IsNullOrWhiteSpace($ClaudeConfigDir)) {
    $ResolvedClaudeConfigDir = Resolve-FullPath $ClaudeConfigDir
}

# ─── 1. Mount Skills via PowerShell Junctions ────────────────────────────────

$TargetSkillsDir = Join-Path $ResolvedProject '.agents\skills'
$skillDirs = @(Get-ChildItem -LiteralPath $SkillsSrcDir -Directory | Sort-Object Name)
$linkedSkills = New-Object System.Collections.Generic.List[string]
foreach ($skillDir in $skillDirs) {
    $dest = Join-Path $TargetSkillsDir $skillDir.Name
    $status = Ensure-SkillJunction -LinkPath $dest -TargetDir $skillDir.FullName -Force:$ForceConfig
    $linkedSkills.Add("$($skillDir.Name) ($status)")
}

# ─── 2. Copy 3 Agent Personas into .agents/agents/ ───────────────────────────

$TargetAgentsDir = Join-Path $ResolvedProject '.agents\agents'
New-Item -ItemType Directory -Path $TargetAgentsDir -Force | Out-Null
$agentFiles = @(Get-ChildItem -LiteralPath $AgentsSrcDir -Filter '*.md' -File | Sort-Object Name)
$copiedAgents = New-Object System.Collections.Generic.List[string]
foreach ($agentFile in $agentFiles) {
    $destAgent = Join-Path $TargetAgentsDir $agentFile.Name
    if (Should-WriteConfig -TargetPath $destAgent -Force:$ForceConfig) {
        Copy-Item -LiteralPath $agentFile.FullName -Destination $destAgent -Force
        $copiedAgents.Add($agentFile.Name)
    }
}

# ─── 3. Write <project>\.codex\config.toml (Codex Leader) ────────────────────

$CodexTomlPath = Join-Path $ResolvedProject '.codex\config.toml'
if (Should-WriteConfig -TargetPath $CodexTomlPath -Force:$ForceConfig) {
    $claudeConfigLine = ''
    if ($ResolvedClaudeConfigDir) {
        $claudeConfigLine = "CLAUDE_CONFIG_DIR = $(Format-TomlString $ResolvedClaudeConfigDir)`n"
    }
    $tomlLines = @(
        '# Generated by dev-cowork/tools/attach_cowork.ps1 (project-local Codex Leader config)',
        'mcp_optional_startup_grace_ms = 0',
        '',
        '[mcp_servers.antigravity-exec]',
        "command = $(Format-TomlString $PythonBin)",
        "args = [$(Format-TomlString $AgyExecServer)]",
        'tool_timeout_sec = 600',
        '',
        '[mcp_servers.antigravity-exec.env]',
        'PYTHONUTF8 = "1"',
        "AGY_BIN = $(Format-TomlString $AgyBin)",
        'AGY_EXEC_MODEL = "claude-opus-5-5-high"',
        'AGY_EXEC_EFFORT = "high"',
        'AGY_EXEC_AGENT = "cowork-readonly"',
        '',
        '[mcp_servers.claude-review]',
        "command = $(Format-TomlString $PythonBin)",
        "args = [$(Format-TomlString $ClaudeReviewServer)]",
        'tool_timeout_sec = 600',
        '',
        '[mcp_servers.claude-review.env]',
        'PYTHONUTF8 = "1"',
        "CLAUDE_BIN = $(Format-TomlString $ClaudeBin)",
        'CLAUDE_AUTH_MODE = "api"'
    )
    $tomlText = ($tomlLines -join "`n") + "`n" + $claudeConfigLine + @"

[mcp_servers.model-worker]
command = $(Format-TomlString $PythonBin)
args = [$(Format-TomlString $ModelWorkerServer)]
tool_timeout_sec = 600

[mcp_servers.model-worker.env]
PYTHONUTF8 = "1"
AGY_BIN = $(Format-TomlString $AgyBin)
CLAUDE_BIN = $(Format-TomlString $ClaudeBin)
MODEL_WORKER_DEFAULT_AGY_MODEL = "gemini-4-neon-high"
MODEL_WORKER_AGY_AGENT = "cowork-writer"
MODEL_WORKER_ALLOWED_ROOTS = $(Format-TomlString $WriterAllowedRootsJson)
"@
    Write-Utf8File -Path $CodexTomlPath -Content ($tomlText.Replace("`r`n", "`n"))
}

# ─── Shared Env Builders for JSON MCP Configs ────────────────────────────────

$codexExecEnv = [ordered]@{
    PYTHONUTF8          = '1'
    CODEX_BIN           = $CodexBin
    CODEX_EXEC_SANDBOX  = 'workspace-write'
}

$agyExecEnv = [ordered]@{
    PYTHONUTF8      = '1'
    AGY_BIN         = $AgyBin
    AGY_EXEC_MODEL  = 'claude-opus-5-5-high'
    AGY_EXEC_EFFORT = 'high'
    AGY_EXEC_AGENT  = 'cowork-readonly'
}

$claudeReviewEnv = [ordered]@{
    PYTHONUTF8       = '1'
    CLAUDE_BIN       = $ClaudeBin
    CLAUDE_AUTH_MODE = 'api'
}
if ($ResolvedClaudeConfigDir) {
    $claudeReviewEnv['CLAUDE_CONFIG_DIR'] = $ResolvedClaudeConfigDir
}

$modelWorkerEnv = [ordered]@{
    PYTHONUTF8                     = '1'
    AGY_BIN                        = $AgyBin
    CLAUDE_BIN                     = $ClaudeBin
    MODEL_WORKER_DEFAULT_AGY_MODEL = 'gemini-4-neon-high'
    MODEL_WORKER_AGY_AGENT         = 'cowork-writer'
    MODEL_WORKER_ALLOWED_ROOTS     = $WriterAllowedRootsJson
}

# ─── 4. Write <project>\.agents\mcp_config.json (Antigravity Leader) ─────────

$AgyMcpPath = Join-Path $ResolvedProject '.agents\mcp_config.json'
if (Should-WriteConfig -TargetPath $AgyMcpPath -Force:$ForceConfig) {
    $agyConfig = [ordered]@{
        mcpServers = [ordered]@{
            'codex-exec' = [ordered]@{
                command = $PythonBin
                args    = @($CodexExecServer)
                env     = $codexExecEnv
            }
            'claude-review' = [ordered]@{
                command = $PythonBin
                args    = @($ClaudeReviewServer)
                env     = $claudeReviewEnv
            }
            'model-worker' = [ordered]@{
                command = $PythonBin
                args    = @($ModelWorkerServer)
                env     = $modelWorkerEnv
            }
        }
    }
    $jsonText = ($agyConfig | ConvertTo-Json -Depth 10).Replace("`r`n", "`n") + "`n"
    Write-Utf8File -Path $AgyMcpPath -Content $jsonText
}

# ─── 5. Write <project>\.mcp.json (Claude Code Leader) ───────────────────────

$ClaudeMcpPath = Join-Path $ResolvedProject '.mcp.json'
if (Should-WriteConfig -TargetPath $ClaudeMcpPath -Force:$ForceConfig) {
    $claudeConfig = [ordered]@{
        mcpServers = [ordered]@{
            'codex-exec' = [ordered]@{
                command = $PythonBin
                args    = @($CodexExecServer)
                env     = $codexExecEnv
            }
            'antigravity-exec' = [ordered]@{
                command = $PythonBin
                args    = @($AgyExecServer)
                env     = $agyExecEnv
            }
            'model-worker' = [ordered]@{
                command = $PythonBin
                args    = @($ModelWorkerServer)
                env     = $modelWorkerEnv
            }
        }
    }
    $jsonText = ($claudeConfig | ConvertTo-Json -Depth 10).Replace("`r`n", "`n") + "`n"
    Write-Utf8File -Path $ClaudeMcpPath -Content $jsonText
}

# ─── 6. Write <project>\.cowork\config.json ──────────────────────────────────

$CoworkConfigPath = Join-Path $ResolvedProject '.cowork\config.json'
if (Should-WriteConfig -TargetPath $CoworkConfigPath -Force:$ForceConfig) {
    $coworkConfig = [ordered]@{
        schema_version   = '1.0'
        framework_root   = $FrameworkRoot
        project_root     = $ResolvedProject
        default_leader   = $DefaultLeader
        claude_transport = 'auto'
        quota_policy     = [ordered]@{
            prefer_agy_when_remaining_gt_zero = $true
            frontend_exhausted_fallback       = @('claude-review-edit', 'gemini-4-neon-high')
            review_exhausted_fallback         = 'claude-review'
        }
        models           = [ordered]@{
            claude_agy_default = 'claude-opus-5-5-high'
            claude_agy_effort  = 'high'
            gemini_writer      = 'gemini-4-neon-high'
            gemini_api_fallback = 'gemini-2.5-pro'
        }
        agents           = [ordered]@{
            readonly    = 'cowork-readonly'
            frontend_op = 'cowork-frontend-op'
            writer      = 'cowork-writer'
        }
        roles            = [ordered]@{
            leader            = [ordered]@{ host = $DefaultLeader }
            designer          = [ordered]@{ primary = 'claude'; cross_check = 'gpt'; agent = 'cowork-readonly' }
            operator_backend  = [ordered]@{ primary = 'codex'; sandbox = 'workspace-write' }
            operator_frontend = [ordered]@{ primary = 'claude'; agent = 'cowork-frontend-op'; fallback = 'claude-review:edit|gemini-4-neon-high' }
            writer            = [ordered]@{ primary = 'gemini'; mcp = 'model-worker'; agent = 'cowork-writer' }
            reviewer          = [ordered]@{ independent_pair = @('claude', 'gpt'); agent = 'cowork-readonly'; codex_read_only = $true }
        }
        writer_allowed_roots = $WriterAllowedRootsArray
        detected_binaries = [ordered]@{
            python = $PythonBin
            claude = $ClaudeBin
            agy    = $AgyBin
            codex  = $CodexBin
        }
    }
    $jsonText = ($coworkConfig | ConvertTo-Json -Depth 10).Replace("`r`n", "`n") + "`n"
    Write-Utf8File -Path $CoworkConfigPath -Content $jsonText
}

# ─── 7. Idempotent .gitignore Update ─────────────────────────────────────────

$gitignoreStatus = Update-ProjectGitignore -TargetProject $ResolvedProject

# ─── Optional Global Codex Trust (explicit opt-in only) ──────────────────────

if ($TrustInCodex) {
    Add-CodexProjectTrust -TargetProject $ResolvedProject
}

# ─── Summary ─────────────────────────────────────────────────────────────────

Write-Host ''
Write-Host '=== dev-cowork attached successfully ==='
Write-Host "ProjectPath    : $ResolvedProject"
Write-Host "DefaultLeader  : $DefaultLeader"
Write-Host "Python         : $PythonBin"
Write-Host "Claude         : $ClaudeBin"
Write-Host "Antigravity    : $AgyBin"
Write-Host "Codex          : $CodexBin"
Write-Host "Skills         : $($linkedSkills -join ', ')"
Write-Host "Agents         : $($copiedAgents -join ', ')"
Write-Host "Codex Config   : $CodexTomlPath"
Write-Host "Agy MCP Config : $AgyMcpPath"
Write-Host "Claude MCP     : $ClaudeMcpPath"
Write-Host "Cowork Config  : $CoworkConfigPath"
Write-Host ".gitignore     : $gitignoreStatus"
