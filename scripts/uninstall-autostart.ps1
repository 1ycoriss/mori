# 取消「登录即启动」。
$ErrorActionPreference = 'Stop'
$taskName = 'PersonalAssistant'
Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
Write-Host "已删除计划任务：$taskName"
