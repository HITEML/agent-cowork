#Requires -Version 5.1
<#
.SYNOPSIS
    启动 dev-cowork 本地 Web 控制面（Starlette + Uvicorn，仅监听 127.0.0.1）。

.DESCRIPTION
    自动探测真实 python.exe（过滤 WindowsApps 空壳并校验 starlette + uvicorn），
    检查目标端口是否已有实例运行，可选在服务就绪后自动弹出浏览器（-OpenBrowser）。
#>

[CmdletBinding()]
param(
    [ValidateRange(1024, 65535)]
    [int]$Port = 8765,

    [string]$ProjectPath = '',

    [switch]$Reload,

    [switch]$OpenBrowser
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

function Test-WebServerHealthy {
    param([string]$HealthUrl)
    try {
        $req = [System.Net.HttpWebRequest]::Create($HealthUrl)
        $req.Method = 'GET'
        $req.Timeout = 2000
        $req.Proxy = $null
        $resp = [System.Net.HttpWebResponse]$req.GetResponse()
        try {
            return ([int]$resp.StatusCode -eq 200)
        } finally {
            $resp.Close()
        }
    } catch {
        return $false
    }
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
        $candidates.Add((Join-Path $env:LOCALAPPDATA 'Programs\Python\Python313\python.exe'))
        $candidates.Add((Join-Path $env:LOCALAPPDATA 'Programs\Python\Python312\python.exe'))
        $candidates.Add((Join-Path $env:LOCALAPPDATA 'Programs\Python\Python311\python.exe'))
        $candidates.Add((Join-Path $env:LOCALAPPDATA 'anaconda3\python.exe'))
        $candidates.Add((Join-Path $env:LOCALAPPDATA 'miniconda3\python.exe'))
    }
    if ($env:USERPROFILE) {
        $candidates.Add((Join-Path $env:USERPROFILE 'anaconda3\python.exe'))
        $candidates.Add((Join-Path $env:USERPROFILE 'miniconda3\python.exe'))
    }

    # 动态遍历本机已就绪固定盘符根目录下的常见 Anaconda / Miniconda / Python 安装目录
    try {
        $fixedDrives = [System.IO.DriveInfo]::GetDrives() | Where-Object {
            $_.DriveType -eq [System.IO.DriveType]::Fixed -and $_.IsReady
        }
        $commonSubPaths = @(
            'anaconda3\python.exe',
            'miniconda3\python.exe',
            'ProgramData\anaconda3\python.exe',
            'ProgramData\miniconda3\python.exe',
            'Python313\python.exe',
            'Python312\python.exe',
            'Python311\python.exe'
        )
        foreach ($drv in $fixedDrives) {
            $root = $drv.RootDirectory.FullName
            foreach ($sub in $commonSubPaths) {
                $candidates.Add((Join-Path $root $sub))
            }
        }
    } catch {
        # 忽略盘符探测异常，继续使用已有候选列表
    }

    foreach ($cand in ($candidates | Select-Object -Unique)) {
        if (Test-ControlPlanePython $cand) {
            return (Resolve-FullPath $cand)
        }
    }

    throw "未找到安装了 'starlette' 和 'uvicorn' 的可用 python.exe。请设置 COWORK_PYTHON_BIN 环境变量或先安装依赖。"
}

$BaseUrl = "http://127.0.0.1:$Port/"
$HealthUrl = "http://127.0.0.1:$Port/api/health"
$ShouldOpenBrowser = $OpenBrowser.IsPresent -and ($env:COWORK_NO_BROWSER -ne '1')

# 1. 如果控制面已在运行，直接提示并打开浏览器（不报错退出）
if (Test-WebServerHealthy -HealthUrl $HealthUrl) {
    Write-Host '=== dev-cowork 本地 Web 控制面 ==='
    Write-Host "控制面已在运行：$BaseUrl"
    if ($ShouldOpenBrowser) {
        Write-Host '正在为您打开浏览器...'
        Start-Process $BaseUrl
    }
    exit 0
}

$FrameworkRoot = Resolve-FullPath (Split-Path -Parent $PSScriptRoot)
$PythonBin = Find-ControlPlanePython

if (-not [string]::IsNullOrWhiteSpace($ProjectPath)) {
    $resolvedProject = Resolve-FullPath $ProjectPath
    if (-not (Test-Path -LiteralPath $resolvedProject -PathType Container)) {
        throw "指定的项目目录不存在：$resolvedProject"
    }
    $env:COWORK_PROJECT_PATH = $resolvedProject
}

$env:PYTHONUTF8 = '1'
$env:COWORK_WEB_HOST = '127.0.0.1'
$env:COWORK_WEB_PORT = [string]$Port

Write-Host '============================================'
Write-Host '  dev-cowork 本地 Web 控制面正在启动...'
Write-Host '============================================'
Write-Host "访问地址 : $BaseUrl"
Write-Host "框架目录 : $FrameworkRoot"
Write-Host "Python   : $PythonBin"
if ($env:COWORK_PROJECT_PATH) {
    Write-Host "初始项目 : $($env:COWORK_PROJECT_PATH)"
}
if ($ShouldOpenBrowser) {
    Write-Host '自动打开 : 服务就绪后将自动弹出默认浏览器（最多等待 15 秒）'
}
Write-Host '停止方式 : 在此窗口按 Ctrl+C 或直接关闭窗口即可停止服务'
Write-Host ''

$browserJob = $null
if ($ShouldOpenBrowser) {
    $browserJob = Start-Job -ScriptBlock {
        param([string]$TargetHealthUrl, [string]$TargetBaseUrl)
        $deadline = (Get-Date).AddSeconds(15)
        while ((Get-Date) -lt $deadline) {
            try {
                $req = [System.Net.HttpWebRequest]::Create($TargetHealthUrl)
                $req.Method = 'GET'
                $req.Timeout = 1000
                $req.Proxy = $null
                $resp = [System.Net.HttpWebResponse]$req.GetResponse()
                $code = [int]$resp.StatusCode
                $resp.Close()
                if ($code -eq 200) {
                    Start-Process $TargetBaseUrl
                    return
                }
            } catch {
                Start-Sleep -Milliseconds 350
            }
        }
    } -ArgumentList $HealthUrl, $BaseUrl
}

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
    if ($null -ne $browserJob) {
        Stop-Job -Job $browserJob -ErrorAction SilentlyContinue
        Remove-Job -Job $browserJob -Force -ErrorAction SilentlyContinue
    }
    Pop-Location
}
