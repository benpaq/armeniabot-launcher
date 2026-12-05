; armeniabot Activities installer (Inno Setup 6). Built by .github/workflows/build.yml:
;   iscc installer\armeniabot-activities.iss /DAppBuild=<run number>
; Installs per-user (no admin prompt) to %LOCALAPPDATA%\Programs\armeniabot Activities.
; The app's updater runs this silently, and it opens the app again when it's done.
; The sign-in and settings live in %APPDATA%\armeniabot Activities, so updates and reinstalls keep them.

#ifndef AppBuild
  #define AppBuild "0"
#endif
#define AppName "armeniabot Activities"
#define AppExe "armeniabot Activities.exe"

[Setup]
AppId={{B6F1C0D2-7E5A-4C39-9A61-3D8E2F4B7C15}
AppName={#AppName}
AppVersion=build {#AppBuild}
AppVerName={#AppName} build {#AppBuild}
AppPublisher=armeniabot
AppPublisherURL=https://downloads.armeniabot.com
DefaultDirName={localappdata}\Programs\{#AppName}
DisableDirPage=yes
DisableProgramGroupPage=yes
DefaultGroupName={#AppName}
PrivilegesRequired=lowest
OutputDir=..\dist
OutputBaseFilename=armeniabot-Activities-Setup
SetupIconFile=..\build\icon.ico
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
CloseApplications=force
RestartApplications=no
UninstallDisplayIcon={app}\{#AppExe}
UninstallDisplayName={#AppName}
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible

[Tasks]
Name: "desktopicon"; Description: "Make a desktop shortcut"; GroupDescription: "Shortcuts:"

[Files]
Source: "..\dist\win-unpacked\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[InstallDelete]
; the last build's program files (the sign-in and settings are elsewhere and stay)
Type: filesandordirs; Name: "{app}\resources"
Type: filesandordirs; Name: "{app}\locales"
; (build 15) the desktop shortcut task off (the app's "Desktop shortcut on updates" setting off: /MERGETASKS=!desktopicon):
; the shortcut an earlier install made goes too, instead of staying on the desktop
Type: files; Name: "{autodesktop}\{#AppName}.lnk"; Tasks: not desktopicon

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\{#AppExe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Run]
; also runs after a silent update from inside the app, so it opens again by itself
Filename: "{app}\{#AppExe}"; Description: "Open {#AppName}"; Flags: nowait postinstall
