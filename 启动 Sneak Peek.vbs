' Sneak Peek —— 静默启动器（双击即可，不弹黑窗）
Option Explicit
Dim fso, sh, dir, exe
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

dir = fso.GetParentFolderName(WScript.ScriptFullName)
exe = dir & "\node_modules\electron\dist\electron.exe"

If Not fso.FileExists(exe) Then
  MsgBox "找不到运行文件：" & vbCrLf & exe & vbCrLf & vbCrLf & _
         "请确认整个 sneak-peek 文件夹是完整的（不要只复制快捷方式）。", 48, "Sneak Peek"
  WScript.Quit 1
End If

sh.CurrentDirectory = dir
' 0 = 隐藏窗口方式启动，避免闪一下命令行
sh.Run """" & exe & """ """ & dir & """", 0, False
