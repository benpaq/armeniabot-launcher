; armeniabot Activities installer (Inno Setup 6). Built by .github/workflows/build.yml, three ways (2026-12-11):
;   iscc installer\armeniabot-activities.iss /DAppBuild=<run number>
;       the full installer, armeniabot-Activities-Setup-Full.exe: everything inside it (works offline)
;   iscc ... /DAppBuild=<n> /DWeb /DAppUrl=<url of the app's .7z> /DAppSha=<its sha256>
;       the web installer, armeniabot-Activities-Setup.exe (the download link): a few MB, downloads the app's .7z from
;       this build's release while it installs, checks its sha256 and unpacks it
;   iscc ... /DAppBuild=<n> /DPatch /DRuntimeKey=<key>
;       a small update, armeniabot-Activities-Update-<key>.exe: only the app's own files (resources\), for a PC whose
;       Electron (everything outside resources\, hashed into the key, resources\runtime.txt) is the same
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
#if defined(Web)
OutputBaseFilename=armeniabot-Activities-Setup
#elif defined(Patch)
OutputBaseFilename=armeniabot-Activities-Update-{#RuntimeKey}
#else
OutputBaseFilename=armeniabot-Activities-Setup-Full
#endif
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

#if defined(Patch)
[Files]
Source: "..\dist\win-unpacked\resources\*"; DestDir: "{app}\resources"; Flags: ignoreversion recursesubdirs createallsubdirs
#elif !defined(Web)
[Files]
Source: "..\dist\win-unpacked\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
#endif

[InstallDelete]
; the last build's program files (the sign-in and settings are elsewhere and stay)
Type: filesandordirs; Name: "{app}\resources"
#if !defined(Patch)
Type: filesandordirs; Name: "{app}\locales"
#endif
; (build 15) the desktop shortcut task off (the app's "Desktop shortcut on updates" setting off: /MERGETASKS=!desktopicon):
; the shortcut an earlier install made goes too, instead of staying on the desktop
Type: files; Name: "{autodesktop}\{#AppName}.lnk"; Tasks: not desktopicon

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\{#AppExe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Run]
; also runs after a silent update from inside the app, so it opens again by itself
Filename: "{app}\{#AppExe}"; Description: "Open {#AppName}"; Flags: nowait postinstall

[UninstallDelete]
; (the web installer unpacks the app itself, so Windows' uninstall list doesn't know its files one by one)
Type: filesandordirs; Name: "{app}"

#if defined(Web)
[Code]
// the web installer: get this build's app (.7z) from GitHub, checked against its sha256, then unpack it into {app}
var
  DownloadPage: TDownloadWizardPage;
  Payload: String;

function OnDownloadProgress(const Url, FileName: String; const Progress, ProgressMax: Int64): Boolean;
begin
  Result := True;
end;

function OnExtractProgress(const ArchiveName, FileName: String; const Progress, ProgressMax: Int64): Boolean;
begin
  if ProgressMax > 0 then
    WizardForm.ProgressGauge.Position := WizardForm.ProgressGauge.Min + Integer((Int64(WizardForm.ProgressGauge.Max - WizardForm.ProgressGauge.Min) * Progress) div ProgressMax);
  Result := True;
end;

procedure InitializeWizard;
begin
  DownloadPage := CreateDownloadPage('Downloading armeniabot Activities', 'Getting the app from GitHub. This only takes a minute.', @OnDownloadProgress);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  Payload := ExpandConstant('{tmp}\armeniabot-Activities-app.7z');
  try
    if WizardSilent then
      DownloadTemporaryFile('{#AppUrl}', 'armeniabot-Activities-app.7z', '{#AppSha}', @OnDownloadProgress)
    else begin
      DownloadPage.Clear;
      DownloadPage.Add('{#AppUrl}', 'armeniabot-Activities-app.7z', '{#AppSha}');
      DownloadPage.Show;
      try
        DownloadPage.Download;
      finally
        DownloadPage.Hide;
      end;
    end;
  except
    Result := 'The app could not be downloaded: ' + GetExceptionMessage + #13#10#13#10 + 'Check your internet and try again, or use the full installer from downloads.armeniabot.com.';
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then begin
    WizardForm.StatusLabel.Caption := 'Unpacking the app...';
    ExtractArchive(Payload, ExpandConstant('{app}'), '', True, @OnExtractProgress);
    DeleteFile(Payload);
  end;
end;
#endif

#if defined(Patch)
[Code]
// a small update only fits a PC that has the full app, with this same Electron (resources\runtime.txt)
function PrepareToInstall(var NeedsRestart: Boolean): String;
var Key: AnsiString;
begin
  Result := '';
  if not FileExists(ExpandConstant('{app}\{#AppExe}')) then
    Result := 'This is an update for armeniabot Activities, but the app isn''t installed. Get the installer from downloads.armeniabot.com.'
  else if not LoadStringFromFile(ExpandConstant('{app}\resources\runtime.txt'), Key) or (Trim(String(Key)) <> '{#RuntimeKey}') then
    Result := 'This small update doesn''t fit the version on this PC. Get the full installer from downloads.armeniabot.com.';
end;
#endif
