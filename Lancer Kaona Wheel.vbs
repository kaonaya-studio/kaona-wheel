Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
exePath = dir & "\release\win-unpacked\Kaona Wheel.exe"

If fso.FileExists(exePath) Then
  shell.Run """" & exePath & """", 0, False
Else
  shell.CurrentDirectory = dir
  shell.Run "cmd /c npm start", 0, False
End If
