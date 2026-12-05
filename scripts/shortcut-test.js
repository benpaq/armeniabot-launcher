// Windows only (CI): install, delete the desktop shortcut, then "update" the way updater.js does with the setting off.
const { spawnSync, execSync } = require('child_process');
const fs = require('fs'), path = require('path'), os = require('os');
const { installArgs } = require('../src/updater');
const setup = process.argv[2];
const desk = execSync('powershell -NoProfile -Command "[Environment]::GetFolderPath(\'Desktop\')"').toString().trim();
const pub = execSync('powershell -NoProfile -Command "[Environment]::GetFolderPath(\'CommonDesktopDirectory\')"').toString().trim();
const lnk = d => path.join(d, 'armeniabot Activities.lnk');
const kill = () => spawnSync('taskkill', ['/F', '/T', '/IM', 'armeniabot Activities.exe']);
const reg = () => { try { return execSync('reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{B6F1C0D2-7E5A-4C39-9A61-3D8E2F4B7C15}_is1" /v "Inno Setup: Selected Tasks"').toString().trim().split('\n').pop(); } catch { return '(none)'; } };
const show = t => console.log(`${t}: user desktop ${fs.existsSync(lnk(desk))}, public desktop ${fs.existsSync(lnk(pub))}, tasks ${reg()}`);
function run(args) {
  console.log('> setup', args.join(' '));
  const r = spawnSync(setup, args, { stdio: 'inherit' });
  console.log('exit', r.status);
  spawnSync('powershell', ['-NoProfile', '-Command', 'Start-Sleep 8']);
  kill();
}
console.log('desktop', desk);
run(installArgs([]));                                    show('1 first install');
fs.rmSync(lnk(desk), { force: true });                   show('2 deleted by hand');
run(installArgs(['/MERGETASKS=!desktopicon']));          show('3 update, setting off');
run(installArgs(['/MERGETASKS=!desktopicon']));          show('4 update again, setting off');
run(installArgs([]));                                    show('5 update, setting on');
// the updater's own spawn (detached, like the app)
fs.rmSync(lnk(desk), { force: true });
const { spawn } = require('child_process');
const p = spawn(setup, installArgs(['/MERGETASKS=!desktopicon']), { detached: true, stdio: 'ignore', windowsHide: false });
p.on('exit', () => { spawnSync('powershell', ['-NoProfile', '-Command', 'Start-Sleep 8']); kill(); show('6 detached spawn like the app, setting off'); });
