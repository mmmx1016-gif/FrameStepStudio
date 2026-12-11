# 给帧序 exe 加签名（在 Windows 上跑）
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File scripts\sign-windows.ps1 -Exe "release\帧序-1.5.4-win64.exe" `
#     -Pfx "D:\cert\mycert.pfx" -Password "证书密码"
#
# 只有 CA 签发的代码签名证书（OV / EV）才会让 SmartScreen 不再提示「未知发布者」。
# 自签名证书只能证明文件没被改动，系统仍然会提示，不要指望它。

param(
  [Parameter(Mandatory = $true)][string]$Exe,
  [Parameter(Mandatory = $true)][string]$Pfx,
  [Parameter(Mandatory = $true)][string]$Password,
  [string]$Timestamp = "http://timestamp.digicert.com"
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $Exe)) { throw "找不到文件：$Exe" }
if (-not (Test-Path $Pfx)) { throw "找不到证书：$Pfx" }

$signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin" -Recurse -Filter signtool.exe -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match "x64" } | Select-Object -First 1
if (-not $signtool) {
  $signtool = Get-Command signtool.exe -ErrorAction SilentlyContinue
}
if (-not $signtool) { throw "没找到 signtool.exe，装一下 Windows SDK 或 VS 的「Windows 应用开发」组件" }

$tool = if ($signtool.Source) { $signtool.Source } else { $signtool.FullName }

& $tool sign /fd SHA256 /tr $Timestamp /td SHA256 /f $Pfx /p $Password $Exe
if ($LASTEXITCODE -ne 0) { throw "签名失败，退出码 $LASTEXITCODE" }

& $tool verify /pa /v $Exe
Write-Host "签名完成：$Exe" -ForegroundColor Green
