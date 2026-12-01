# 注册「登录即启动」的计划任务，让助手不依赖任何人工打开的窗口。
# 用法（普通权限即可）：
#   powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$taskName = 'PersonalAssistant'
$launcher = Join-Path $root 'scripts\run-hidden.vbs'

if (-not (Test-Path -LiteralPath $launcher)) {
    throw "找不到启动器：$launcher"
}

# 经 wscript 启动，进程不弹控制台窗口
$action = New-ScheduledTaskAction `
    -Execute 'wscript.exe' `
    -Argument "`"$launcher`"" `
    -WorkingDirectory $root

$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME

$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit ([TimeSpan]::Zero)

$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive

Register-ScheduledTask `
    -TaskName $taskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Principal $principal `
    -Description '个人助手：飞书收件箱常驻（无窗口）' `
    -Force | Out-Null

Write-Host "已注册计划任务：$taskName"
Write-Host "立即启动：  Start-ScheduledTask -TaskName $taskName"
Write-Host "查看状态：  Get-ScheduledTask -TaskName $taskName | Get-ScheduledTaskInfo"
Write-Host "日志：      $root\.local\logs\bot.log"
