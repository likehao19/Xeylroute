export const normalizedProgramPath = path => String(path || '').replaceAll('\\', '/').toLowerCase();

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
  if (meeting) return { key: `${meeting[1]}/wemeetapp.exe`, rank: 0 };

  const cargo = path.match(/^([a-z]:(?:\/[^/]+)*)\/(\.cargo\/bin|\.rustup\/toolchains\/[^/]+\/bin)\/cargo\.exe$/);
  if (cargo) {
    return { key: `${cargo[1]}/.cargo/bin/cargo.exe`, rank: cargo[2] === '.cargo/bin' ? 1 : 0 };
  }
}

/** @param {string} child @param {string} parent */
function isWindowsHelperOf(child, parent) {
  if (child === parent) return true;
  const directory = parent.slice(0, parent.lastIndexOf('/') + 1);
  if (child.startsWith(directory)) {
    const relative = child.slice(directory.length);
    if (/(?:^|\/)(?:crashpad_handler|[^/]*crashhandler)\.exe$/.test(relative)) return true;
    const app = parent.slice(directory.length, -4);
    if (directory.endsWith(`/${app}/`) && /^\d+(?:\.\d+)+\//.test(relative)) return true;
  }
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
 * @template {{path:string, name:string, exe:string, pid?:number, parentPid?:number, startedAt?:string}} T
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
    const winPackage = path.match(/^.*?\/windowsapps\/[^/]+_[^/]+\//)?.[0];
    const macBundle = macosBundleRoot(path);
    const liveOwners = new Set(members.map(liveOwnerPath));
    const liveOwner = liveOwners.size === 1 ? liveOwners.values().next().value : undefined;
    return {
      path,
      members,
      directory: path.slice(0, path.lastIndexOf('/')),
      stem: path.slice(path.lastIndexOf('/') + 1).replace(/\.exe$/, ''),
      packageRoot: winPackage || macBundle,
      macBundle,
      windowsOwner: windowsAppOwner(path),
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
    const key = entry.packageRoot || entry.windowsOwner?.key || liveOwner?.packageRoot
      || liveOwner?.windowsOwner?.key || liveOwner?.path || owner?.path || entry.path;
    const group = applications.get(key) || [];
    group.push(entry);
    applications.set(key, group);
  }
  return [...applications].map(([owner, group]) => {
    group.sort((a, b) =>
      (a.windowsOwner?.rank ?? 0) - (b.windowsOwner?.rank ?? 0)
      || Number(b.path === owner) - Number(a.path === owner)
      || primaryRank(a.path, a.macBundle) - primaryRank(b.path, b.macBundle)
      || a.directory.length - b.directory.length
      || b.members.length - a.members.length
      || a.path.localeCompare(b.path)
    );
    const primary = group[0].members[0];
    const members = group.flatMap(entry => entry.members);
    return { ...primary, members, paths: group.map(entry => entry.members[0].path), instances: members.length };
  }).sort((a, b) => {
    const first = a.name.toLowerCase();
    const second = b.name.toLowerCase();
    return first === second ? 0 : first < second ? -1 : 1;
  });
}
