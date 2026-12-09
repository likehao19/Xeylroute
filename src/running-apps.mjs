export const normalizedProgramPath = path => String(path || '').replaceAll('\\', '/').toLowerCase();
const crashReporter = /^(?:crashpad_handler|.*crashhandler)$/;

/**
 * Extract the outermost macOS `.app/` bundle root (e.g. `/applications/google chrome.app/`)
 * so nested helper apps inside `Contents/Frameworks/.../Helper.app/` group into the main app.
 * @param {string} normalizedPath
 */
function macosBundleRoot(normalizedPath) {
  const match = normalizedPath.match(/^.*?\/[^/]+\.app\//);
  return match ? match[0] : undefined;
}

/** @param {string} path */
function windowsAppOwner(path) {
  const meeting = path.match(/^([a-z]:(?:\/[^/]+)*\/wemeet)\/(?:wemeetapp|(?:\d+(?:\.\d+)+\/)?(?:wmexternal|xnnexternal|wemeetcrashhandler))\.exe$/);
  if (meeting) return { key: `${meeting[1]}/wemeetapp.exe`, rank: 0, primary: path.endsWith('/wemeetapp.exe') };

  const cargo = path.match(/^([a-z]:(?:\/[^/]+)*)\/(\.cargo\/bin|\.rustup\/toolchains\/[^/]+\/bin)\/cargo\.exe$/);
  if (cargo) {
    const primary = cargo[2] !== '.cargo/bin';
    return { key: `${cargo[1]}/.cargo/bin/cargo.exe`, rank: primary ? 0 : 1, primary };
  }
}

/** @param {string} child @param {string} parent */
function isWindowsHelperOf(child, parent) {
  if (child === parent) return true;
  const directory = parent.slice(0, parent.lastIndexOf('/') + 1);
  const app = parent.slice(directory.length, -4);
  if (child.startsWith(directory)) {
    const relative = child.slice(directory.length);
    if (/(?:^|\/)(?:crashpad_handler|[^/]*crashhandler)\.exe$/.test(relative)) return true;
    if (directory.endsWith(`/${app}/`) && /^\d+(?:\.\d+)+\//.test(relative)) return true;
  }
  const appData = child.split('/appdata/')[1]?.split('/');
  if (directory.endsWith(`/${app}/`) && appData
    && ['local', 'locallow', 'roaming'].includes(appData[0]) && appData.slice(1, -1).includes(app)) return true;
  // These applet runtimes live in per-user data instead of the host's install directory.
  return (parent.endsWith('/weixin.exe') && /\/tencent\/xwechat\/xplugin\/plugins\/radiumwmpf\/wechatappex\.exe$/.test(child))
    || (parent.endsWith('/wxwork.exe') && /\/tencent\/wxwork\/wmpf_applet\/.*\/wechatappex\.exe$/.test(child));
}

/**
 * Score how likely an executable is to be the primary binary inside a package/bundle.
 * Lower score wins.
 * @param {string} path
 * @param {string | undefined} bundleRoot
 */
function primaryRank(path, bundleRoot) {
  if (!bundleRoot) return 0;
  const rel = path.slice(bundleRoot.length);
  if (rel.startsWith('contents/macos/') && !rel.includes('helper')) return 0;
  if (rel.startsWith('contents/macos/')) return 1;
  if (!rel.includes('/frameworks/') && !rel.includes('helper')) return 2;
  return 3;
}

/**
 * @template {{path:string, name:string, exe:string, pid?:number, parentPid?:number, startedAt?:string, background?:boolean, packageName?:string|null, installedApp?: {root:string, name:string, primaryPath:string|null}|null}} T
 * @param {T[]} processes
 */
export function groupRunningApps(processes) {
  /** @type {Map<string, T[]>} */
  const paths = new Map();
  const byPid = new Map(processes.filter(process => process.pid).map(process => [process.pid, process]));
  /** @param {T} process */
  function liveOwnerPath(process) {
    let path = normalizedProgramPath(process.path);
    let parent = byPid.get(process.parentPid);
    // Windows creation ticks are decimal strings. Compare without losing precision.
    while (parent?.startedAt && process.startedAt
      && (parent.startedAt.length < process.startedAt.length
        || (parent.startedAt.length === process.startedAt.length && parent.startedAt < process.startedAt))) {
      const parentPath = normalizedProgramPath(parent.path);
      if (process.installedApp && process.installedApp.root !== parent.installedApp?.root) break;
      if (!isWindowsHelperOf(path, parentPath)) break;
      process = parent;
      path = parentPath;
      parent = byPid.get(process.parentPid);
    }
    return path;
  }
  for (const process of processes) {
    const path = normalizedProgramPath(process.path);
    if (paths.has(path)) paths.get(path).push(process);
    else paths.set(path, [process]);
  }
  const executables = [...paths].map(([path, members]) => {
    const packageName = members[0].packageName?.toLowerCase() || path.match(/\/windowsapps\/([^/]+_[^/]+)\//)?.[1];
    const macBundle = macosBundleRoot(path);
    const liveOwners = new Set(members.map(liveOwnerPath));
    const liveOwner = liveOwners.size === 1 ? liveOwners.values().next().value : undefined;
    return {
      path,
      members,
      directory: path.slice(0, path.lastIndexOf('/')),
      stem: path.slice(path.lastIndexOf('/') + 1).replace(/\.exe$/, ''),
      packageRoot: packageName ? `package:${packageName}` : macBundle,
      macBundle,
      windowsOwner: windowsAppOwner(path),
      installedApp: members[0].installedApp,
      liveOwner: liveOwner !== path ? liveOwner : undefined,
    };
  });
  /** @type {Map<string, (typeof executables)[number][]>} */
  const applications = new Map();
  const executablesByPath = new Map(executables.map(entry => [entry.path, entry]));
  for (const entry of executables) {
    const owner = entry.packageRoot || entry.windowsOwner ? undefined : executables
      .filter(candidate => !candidate.packageRoot
        && candidate.directory.endsWith('/' + candidate.stem)
        && (entry.directory === candidate.directory || entry.directory.startsWith(candidate.directory + '/'))
        && (entry.stem.startsWith(candidate.stem + '_') || entry.stem.startsWith(candidate.stem + '-')))
      .sort((a, b) => b.directory.length - a.directory.length)[0];
    const liveOwner = executablesByPath.get(entry.liveOwner);
    const key = entry.packageRoot || entry.windowsOwner?.key || entry.installedApp?.root || liveOwner?.packageRoot
      || liveOwner?.windowsOwner?.key || liveOwner?.installedApp?.root || liveOwner?.path || owner?.path || entry.path;
    const group = applications.get(key) || [];
    group.push(entry);
    applications.set(key, group);
  }
  return [...applications].map(([owner, group]) => {
    group.sort((a, b) =>
      Number(b.path === b.installedApp?.primaryPath) - Number(a.path === a.installedApp?.primaryPath)
      || (a.windowsOwner?.rank ?? 0) - (b.windowsOwner?.rank ?? 0)
      || Number(b.path === owner) - Number(a.path === owner)
      || primaryRank(a.path, a.macBundle) - primaryRank(b.path, b.macBundle)
      || Number(crashReporter.test(a.stem)) - Number(crashReporter.test(b.stem))
      || Number(a.members.every(member => member.background)) - Number(b.members.every(member => member.background))
      || a.directory.length - b.directory.length
      || b.members.length - a.members.length
      || a.path.localeCompare(b.path)
    );
    const primary = group[0].members[0];
    const members = group.flatMap(entry => entry.members);
    const installedApp = group.find(entry => entry.installedApp?.root === owner)?.installedApp;
    const primaryCandidates = group.filter(entry => entry.windowsOwner?.primary
      || (!entry.windowsOwner && entry.path === owner)
      || entry.path === entry.installedApp?.primaryPath
      || (entry.macBundle && primaryRank(entry.path, entry.macBundle) === 0));
    const primaryPath = primaryCandidates.length === 1 ? primaryCandidates[0].members[0].path : undefined;
    const background = members.every(member => member.background === true)
      || /^package:(?:microsoft\.(?:widgetsplatformruntime|startexperiencesapp)|microsoftwindows\.client\.webexperience)_/.test(owner)
      || (!installedApp && group.every(entry => crashReporter.test(entry.stem)));
    return { ...primary, name: installedApp?.name || primary.name, appKey: owner, primaryPath, members, background,
      paths: group.map(entry => entry.members[0].path), instances: members.length };
  }).sort((a, b) => {
    const first = a.name.toLowerCase();
    const second = b.name.toLowerCase();
    return first === second ? 0 : first < second ? -1 : 1;
  });
}
