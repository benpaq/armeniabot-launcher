// Windows only (CI): the newest installer + app with "Desktop shortcut on updates" off and on (build 15+).
const { spawnSync, execSync } = require('child_process');
const fs = require('fs'), path = require('path');
const { installArgs } = require('../src/updater');
const setup = process.argv[2];
const ps = c => execSync(`powershell -NoProfile -Command "${c}"`).toString().trim();
const desk = ps("[Environment]::GetFolderPath('Desktop')");
const lnk = path.join(desk, 'armeniabot Activities.lnk');
const appDir = path.join(process.env.LOCALAPPDATA, 'Programs', 'armeniabot Activities');
const exe = path.join(appDir, 'armeniabot Activities.exe');
const data = path.join(process.env.APPDATA, 'armeniabot Activities');
const kill = () => spawnSync('taskkill', ['/F', '/T', '/IM', 'armeniabot Activities.exe']);
const wait = s => spawnSync('powershell', ['-NoProfile', '-Command', `Start-Sleep ${s}`]);
const show = t => console.log(`${t}: shortcut on desktop = ${fs.existsSync(lnk)}`);
function run(args) { console.log('> setup', args.join(' ')); console.log('exit', spawnSync(setup, args, { stdio: 'ignore', timeout: 120000 }).status); wait(8); kill(); }
run(installArgs(['/MERGETASKS=desktopicon']));            show('1 install, setting on');
run(installArgs(['/MERGETASKS=!desktopicon']));           show('2 update, setting off (installer should remove it)');
run(installArgs(['/MERGETASKS=!desktopicon']));           show('3 update again, setting off');
run(installArgs(['/MERGETASKS=desktopicon']));            show('4 update, setting on (should come back)');
// the app's own check: setting off, a shortcut to the app on the desktop, first start of this build
fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ desktopShortcut: false }));
fs.rmSync(path.join(data, 'shortcut-build.json'), { force: true });
show('5 before the app starts (setting off, fresh build)');
spawnSync('cmd', ['/c', 'start', '', exe], { stdio: 'ignore' }); wait(15); kill();
show('6 after the app started');
const other = path.join(desk, 'armeniabot Activities.lnk');
ps(`$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${other}'); $s.TargetPath='${exe}'; $s.Save()`);
spawnSync('cmd', ['/c', 'start', '', exe], { stdio: 'ignore' }); wait(15); kill();
show('7 shortcut made by hand, app started again with no update (should stay)');
console.log('--- update.log'); try { console.log(fs.readFileSync(path.join(data, 'update.log'), 'utf8')); } catch (e) { console.log(e.message); }
