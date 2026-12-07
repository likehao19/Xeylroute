use std::{collections::BTreeMap, ffi::OsStr, os::windows::ffi::OsStrExt, path::Path, ptr};
use windows_sys::Win32::System::Registry::{
    RegCloseKey, RegEnumKeyExW, RegGetValueW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER,
    HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY, RRF_RT_REG_EXPAND_SZ,
    RRF_RT_REG_SZ,
};

#[derive(Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct InstalledApp {
    pub(super) root: String,
    pub(super) name: String,
    pub(super) primary_path: Option<String>,
}

struct RegistryKey(HKEY);

impl Drop for RegistryKey {
    fn drop(&mut self) {
        unsafe { RegCloseKey(self.0) };
    }
}

fn wide(value: &str) -> Vec<u16> {
    OsStr::new(value).encode_wide().chain([0]).collect()
}

fn read_string(key: HKEY, subkey: &[u16], field: &str) -> Option<String> {
    let mut data = [0u16; 4096];
    let mut size = std::mem::size_of_val(&data) as u32;
    let result = unsafe {
        RegGetValueW(
            key,
            subkey.as_ptr(),
            wide(field).as_ptr(),
            RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ,
            ptr::null_mut(),
            data.as_mut_ptr().cast(),
            &mut size,
        )
    };
    if result != 0 {
        return None;
    }
    let length = data.iter().position(|&unit| unit == 0)?;
    String::from_utf16(&data[..length])
        .ok()
        .filter(|value| !value.trim().is_empty())
}

pub(super) fn normalized(path: &str) -> String {
    path.trim()
        .trim_matches('"')
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_lowercase()
}

fn registration(key: HKEY, subkey: &[u16]) -> Option<InstalledApp> {
    let name = read_string(key, subkey, "DisplayName")?;
    let primary_path = read_string(key, subkey, "DisplayIcon").and_then(|icon| {
        let value = icon.trim();
        let file = if let Some(quoted) = value.strip_prefix('"') {
            quoted.split_once('"')?.0
        } else if let Some((file, _)) = value
            .rsplit_once(',')
            .filter(|(_, index)| index.trim().parse::<i32>().is_ok())
        {
            file
        } else {
            value
        };
        let path = normalized(file);
        (path.ends_with(".exe") && Path::new(&path).is_absolute()).then_some(path)
    });
    let root = read_string(key, subkey, "InstallLocation")
        .map(|path| normalized(&path))
        .filter(|path| !path.is_empty())
        .or_else(|| {
            let executable = Path::new(primary_path.as_ref()?);
            let folder = executable.parent()?;
            (folder.file_name()? == executable.file_stem()?)
                .then(|| folder.to_string_lossy().into_owned())
        })?;
    let folder = Path::new(&root);
    if !folder.is_absolute() || root.starts_with("//") || folder.components().count() < 3 {
        return None;
    }
    let leaf = folder.file_name()?.to_str()?;
    if [
        "windows",
        "system32",
        "program files",
        "program files (x86)",
        "programdata",
        "common files",
        "users",
        "windowsapps",
        "bin",
    ]
    .contains(&leaf)
    {
        return None;
    }
    let primary_path = primary_path.filter(|path| Path::new(path).starts_with(folder));
    Some(InstalledApp {
        root,
        name,
        primary_path,
    })
}

pub(super) fn installed_apps() -> Vec<InstalledApp> {
    let uninstall = wide(r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall");
    let mut apps = BTreeMap::<String, Option<InstalledApp>>::new();
    for hive in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        for view in [KEY_WOW64_64KEY, KEY_WOW64_32KEY] {
            let mut raw = ptr::null_mut();
            if unsafe { RegOpenKeyExW(hive, uninstall.as_ptr(), 0, KEY_READ | view, &mut raw) } != 0
            {
                continue;
            }
            let key = RegistryKey(raw);
            for index in 0.. {
                let mut subkey = [0u16; 256];
                let mut length = subkey.len() as u32;
                if unsafe {
                    RegEnumKeyExW(
                        key.0,
                        index,
                        subkey.as_mut_ptr(),
                        &mut length,
                        ptr::null(),
                        ptr::null_mut(),
                        ptr::null_mut(),
                        ptr::null_mut(),
                    )
                } != 0
                {
                    break;
                }
                if let Some(app) = registration(key.0, &subkey) {
                    apps.entry(app.root.clone())
                        .and_modify(|prior| {
                            if prior.as_ref().is_some_and(|prior| prior != &app) {
                                *prior = None;
                            }
                        })
                        .or_insert(Some(app));
                }
            }
        }
    }
    let mut apps: Vec<_> = apps.into_values().flatten().collect();
    apps.sort_by_key(|app| std::cmp::Reverse(app.root.len()));
    apps
}
