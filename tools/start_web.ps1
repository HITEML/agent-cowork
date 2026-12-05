#Requires -Version 5.1
<#
.SYNOPSIS
    Start the dev-cowork local Web Control Plane (Starlette + Uvicorn) on 127.0.0.1.

.DESCRIPTION
    Auto-discovers a real python.exe (filtering out Microsoft WindowsApps stubs
    and verifying starlette + uvicorn availability), optionally selects an
    initial project via COWORK_PROJECT_PATH, and launches Uvicorn bound strictly
    to loopback 127.0.0.1.
#>

[CmdletBinding()]
param(
    [ValidateRange(1024, 65535)]
    [int]$Port = 8765,

    [string]$ProjectPath = '',

    [switch]$Reload
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $Utf8NoBom
$OutputEncoding = $Utf8NoBom

function Resolve-FullPath {
    param([string]$Path)
    return ([System.IO.Path]::GetFullPath($Path)).TrimEnd([char[]]@('\', '/'))
}

function Test-ControlPlanePython {
    param([string]$Candidate)
    if ([string]::IsNullOrWhiteSpace($Candidate)) { return $false }
    if (-not (Test-Path -LiteralPath $Candidate -PathType Leaf)) { return $false }
    if ($Candidate -like '*\Microsoft\WindowsApps\*') { return $false }
    try {
        $null = & $Candidate -c "import starlette, uvicorn" 2>&1
        return ($LASTEXITCODE -eq 0)
    } catch {
        return $false
    }
}

function Find-ControlPlanePython {
    $candidates = New-Object System.Collections.Generic.List[string]
    if ($env:COWORK_PYTHON_BIN) {
        $candidates.Add($env:COWORK_PYTHON_BIN)
    }
    if ($env:CONDA_PREFIX) {
        $candidates.Add((Join-Path $env:CONDA_PREFIX 'python.exe'))
    }
    foreach ($cmdName in @('python', 'python3')) {
        $found = @(Get-Command $cmdName -All -ErrorAction SilentlyContinue)
        foreach ($c in $found) {
            if ($c.CommandType -eq 'Application' -and $c.Source) {
                $candidates.Add($c.Source)
            }
        }
    }
    if ($env:LOCALAPPDATA) {
        $candidates.Add((Join-Path $env:LOCALAPPDATA 'Programs\Python\Python312\python.exe'))
        $candidates.Add((Join-Path $env:LOCALAPPDATA 'Programs\Python\Python311\python.exe'))
    }
    if ($env:USERPROFILE) {
        $candidates.Add((Join-Path $env:USERPROFILE 'anaconda3\python.exe'))
        $candidates.Add((Join-Path $env:USERPROFILE 'miniconda3\python.exe'))
    }

    foreach ($cand in ($candidates | Select-Object -Unique)) {
        if (Test-ControlPlanePython $cand) {
            return (Resolve-FullPath $cand)
        }
    }

    throw "No usable python.exe with 'starlette' and 'uvicorn' installed was found. Set COWORK_PYTHON_BIN or install starlette and uvicorn."
}

$FrameworkRoot = Resolve-FullPath (Split-Path -Parent $PSScriptRoot)
$PythonBin = Find-ControlPlanePython

if (-not [string]::IsNullOrWhiteSpace($ProjectPath)) {
    $resolvedProject = Resolve-FullPath $ProjectPath
    if (-not (Test-Path -LiteralPath $resolvedProject -PathType Container)) {
        throw "ProjectPath directory does not exist: $resolvedProject"
    }
    $env:COWORK_PROJECT_PATH = $resolvedProject
}

$env:PYTHONUTF8 = '1'
$env:COWORK_WEB_HOST = '127.0.0.1'
$env:COWORK_WEB_PORT = [string]$Port

Write-Host '=== dev-cowork Web Control Plane ==='
Write-Host "Framework : $FrameworkRoot"
Write-Host "Python    : $PythonBin"
Write-Host "URL       : http://127.0.0.1:$Port/"
if ($env:COWORK_PROJECT_PATH) {
    Write-Host "Project   : $($env:COWORK_PROJECT_PATH)"
}
Write-Host ''

Push-Location -LiteralPath $FrameworkRoot
try {
    $uvicornArgs = @(
        '-m', 'uvicorn',
        'server.app:app',
        '--host', '127.0.0.1',
        '--port', [string]$Port
    )
    if ($Reload) {
        $uvicornArgs += '--reload'
    }
    & $PythonBin @uvicornArgs
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
