import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupRunningApps } from '../src/running-apps.mjs';

const process = (pid, path, name = path.split('/').at(-1)) => ({ pid, name, exe: path.split('/').at(-1), path });

test('one software row includes Codex helpers from the same Windows package', () => {
  const root = 'C:/Program Files/WindowsApps/OpenAI.Codex_26.1111.2228.0_x64__package/app';
  const desktop = [
    process(1, root + '/ChatGPT.exe', 'Codex'),
    process(2, root + '/ChatGPT.exe', 'Codex'),
    process(3, root + '/resources/codex.exe'),
    process(4, root + '/resources/codex-code-mode-host.exe'),
    process(5, root + '/resources/nested/codex-computer-use.exe'),
  ];
  const independent = process(6, 'D:/Tools/codex.exe', 'Codex CLI');
  const apps = groupRunningApps([...desktop, independent]);
  const codex = apps.find(item => item.name === 'Codex');
  assert.equal(apps.length, 2);
  assert.equal(codex.instances, 5);
  assert.equal(codex.paths.length, 4);
  assert.equal(codex.exe, 'ChatGPT.exe');
  assert.deepEqual(codex.members.map(item => item.pid).sort((a, b) => a - b), [1, 2, 3, 4, 5]);
  assert.deepEqual(apps.find(item => item.name === 'Codex CLI').paths, [independent.path]);
});

test('standalone helpers must share both the app directory and executable prefix', () => {
  const apps = groupRunningApps([
    process(1, 'D:/Apps/douyin/douyin.exe'),
    process(2, 'D:/Apps/douyin/douyin_guard.exe'),
    process(3, 'D:/Apps/douyin/8.7/tray/douyin_tray.exe'),
    process(4, 'D:/Apps/douyin/guard.exe'),
    process(5, 'E:/Apps/douyin/douyin.exe'),
    process(6, 'E:/Apps/douyin/douyin_tray.exe'),
  ]);
  assert.deepEqual(apps.map(app => app.instances).sort(), [1, 2, 3]);
});

test('macOS .app bundle groups main executable with nested Framework helper apps', () => {
  const chrome = [
    process(101, '/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/130/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer)', 'Google Chrome'),
    process(102, '/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/130/Helpers/Google Chrome Helper (GPU).app/Contents/MacOS/Google Chrome Helper (GPU)', 'Google Chrome'),
    process(100, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'Google Chrome'),
  ];
  const cli = process(200, '/opt/homebrew/bin/node', 'node');
  const apps = groupRunningApps([...chrome, cli]);
  assert.equal(apps.length, 2);
  const grouped = apps.find(item => item.name === 'Google Chrome');
  assert.equal(grouped.instances, 3);
  assert.equal(grouped.exe, 'Google Chrome');
  assert.equal(grouped.paths.length, 3);
  assert.equal(grouped.paths[0], '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
});

test('Tencent Meeting groups known helpers under the main executable of each installation', () => {
  const root = 'E:/App/Tencent/WeMeet';
  const apps = groupRunningApps([
    { ...process(1, `${root}/3.49.3.407/WMExternal.exe`, '腾讯会议'),
      installedApp: { root: `${root.toLowerCase()}/3.49.3.407`, name: '腾讯会议', primaryPath: null } },
    process(2, `${root}/wemeetapp.exe`, '腾讯会议'),
    process(3, `${root}/3.49.3.407/XnnExternal.exe`, '腾讯会议'),
    process(4, `${root}/3.49.3.407/WeMeetCrashHandler.exe`, '腾讯会议'),
    process(5, 'D:/Apps/WeMeet/wemeetapp.exe', '腾讯会议'),
    process(6, `${root}/3.49.3.407/Other.exe`, '腾讯会议'),
  ]);
  const meeting = apps.find(app => app.path === `${root}/wemeetapp.exe`);
  assert.equal(apps.length, 3);
  assert.equal(meeting.instances, 4);
  assert.equal(meeting.paths.length, 4);
});

test('Cargo groups a Rustup launcher with its toolchain executable in the same home directory', () => {
  const toolchain = 'C:/Users/dev/.rustup/toolchains/stable-x86_64-pc-windows-msvc/bin/cargo.exe';
  const apps = groupRunningApps([
    process(1, 'C:/Users/dev/.cargo/bin/cargo.exe', 'cargo'),
    process(2, toolchain, 'cargo'),
    process(3, 'D:/Tools/cargo.exe', 'cargo'),
    process(4, 'C:/Users/other/.cargo/bin/cargo.exe', 'cargo'),
  ]);
  assert.equal(apps.length, 3);
  const cargo = apps.find(app => app.path === toolchain);
  assert.deepEqual(cargo.paths, [toolchain, 'C:/Users/dev/.cargo/bin/cargo.exe']);
  assert.equal(cargo.instances, 2);
});

test('Windows applets and crash reporters follow their verified host without merging names across apps', () => {
  const child = (pid, parentPid, path, startedAt = String(1000 + pid)) => ({
    ...process(pid, path), parentPid, startedAt,
  });
  const apps = groupRunningApps([
    child(1, 0, 'E:/Tencent/Weixin/Weixin.exe'),
    child(2, 1, 'C:/Profile/Tencent/xwechat/xplugin/plugins/RadiumWMPF/WeChatAppEx.exe'),
    child(3, 2, 'C:/Profile/Tencent/xwechat/xplugin/plugins/RadiumWMPF/WeChatAppEx.exe'),
    child(4, 1, 'E:/Tencent/Weixin/4.2.1.11/crashpad_handler.exe'),
    child(5, 0, 'E:/Apps/WXWork/WXWork.exe'),
    child(6, 5, 'C:/Profile/Tencent/WXWork/wmpf_Applet/2.1/runtime/WeChatAppEx.exe'),
    child(7, 5, 'E:/Apps/WXWork/5.0.16.6016/WeComAgent/wecom-agent.exe'),
    child(8, 5, 'E:/Apps/WXWork/5.0.16.6016/bugly/x64/crashpad_handler.exe'),
    child(9, 5, 'E:/Apps/WXWork/old/crashpad_handler.exe', '1000'),
    child(10, 1, 'D:/Other/crashpad_handler.exe'),
    child(11, 1, 'E:/Tencent/Weixin/OtherApp.exe'),
  ]);
  assert.deepEqual(apps.find(app => app.pid === 1).members.map(item => item.pid).sort(), [1, 2, 3, 4]);
  assert.deepEqual(apps.find(app => app.pid === 5).members.map(item => item.pid).sort(), [5, 6, 7, 8]);
  assert.deepEqual(apps.filter(app => app.instances === 1).map(app => app.pid).sort((a, b) => a - b), [9, 10, 11]);
});

test('installed applications use their own install root and keep background executables accessible', () => {
  const root = 'e:/apps/wxwork';
  const registration = { root, name: '企业微信', primaryPath: `${root}/wxwork.exe` };
  const main = { ...process(1, `${root}/WXWork.exe`), installedApp: registration, startedAt: '1001' };
  const drive = { ...process(2, 'C:/Users/dev/AppData/Roaming/Tencent/WXWork/WXDrive_x64/16.20/WXDrive_x64.exe'), parentPid: 1, startedAt: '1002' };
  const service = { ...process(3, `${root}/service.exe`), installedApp: registration, background: true };
  const otherRoot = 'd:/apps/wxwork';
  const separate = { ...process(4, `${otherRoot}/WXWork.exe`), installedApp: { ...registration, root: otherRoot, primaryPath: null } };
  const background = { ...process(5, 'C:/Apps/Office/Notification.exe'), background: true };
  const apps = groupRunningApps([drive, service, separate, background, main]);
  assert.equal(apps.length, 3);
  const wxwork = apps.find(app => app.pid === 1);
  assert.equal(wxwork.name, '企业微信');
  assert.equal(wxwork.background, false);
  assert.deepEqual(wxwork.members.map(member => member.pid).sort(), [1, 2, 3]);
  assert.equal(apps.find(app => app.pid === 5).background, true);
  const reporter = { ...process(6, `${root}/crashpad_handler.exe`), installedApp: registration };
  assert.equal(groupRunningApps([reporter, service])[0].exe, 'service.exe');
});

test('Windows package identity groups helpers and identifies system widget packages with custom paths', () => {
  const packageName = 'Microsoft.WidgetsPlatformRuntime_1.0.0.0_x64__test';
  const apps = groupRunningApps([
    { ...process(1, 'D:/Custom/WidgetService.exe'), packageName },
    { ...process(2, 'D:/Custom/helpers/PluginHost.exe'), packageName },
    process(3, 'D:/Dev/node.exe'),
  ]);
  assert.equal(apps.length, 2);
  assert.equal(apps.find(app => app.pid === 1).background, true);
  assert.equal(apps.find(app => app.pid === 1).instances, 2);
  assert.equal(apps.find(app => app.pid === 3).background, false);
});

test('an install without a known launcher does not nominate its most common helper for routing', () => {
  const root = 'c:/apps/demo';
  const installedApp = { root, name: 'Demo', primaryPath: null };
  const main = { ...process(1, `${root}/Demo.exe`), installedApp };
  const helper = { ...process(2, `${root}/Helper.exe`), installedApp };
  const helpers = [helper, { ...helper, pid: 3 }];
  const [uncertain] = groupRunningApps([main, ...helpers]);
  assert.equal(uncertain.exe, 'Helper.exe');
  assert.equal(uncertain.primaryPath, undefined);
  const launcher = { ...installedApp, primaryPath: `${root}/demo.exe` };
  const [confirmed] = groupRunningApps([main, ...helpers].map(item => ({ ...item, installedApp: launcher })));
  assert.equal(confirmed.primaryPath, main.path);
  assert.equal(confirmed.appKey, uncertain.appKey);
});
