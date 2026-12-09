use sha2::{Digest, Sha256};
use std::{env, fs, io};

fn main() {
    let target = env::var("TARGET").expect("Cargo target");
    let extension = if target.contains("windows") { ".exe" } else { "" };
    let sidecar = format!("binaries/xeylroute-mihomo-{target}{extension}");
    println!("cargo:rerun-if-changed={sidecar}");
    let mut binary = fs::File::open(&sidecar).expect("prepare the bundled core with npm run core");
    let mut digest = Sha256::new();
    io::copy(&mut binary, &mut digest).expect("read the bundled core");
    println!("cargo:rustc-env=XEYLROUTE_CORE_SHA256={:x}", digest.finalize());
    tauri_build::build()
}
