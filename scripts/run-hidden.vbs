' 用 wscript 拉起 start.cmd，避免常驻进程弹出一个控制台窗口。
Dim fso, shell, root
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
shell.CurrentDirectory = root
shell.Run """" & root & "\start.cmd""", 0, False
