use std::{env, process::{exit, Command}};

fn main() {
    let sdk = env::var("OHOS_NATIVE").unwrap();
    let arch = env::var("ZV_ARCH").unwrap();
    let status = Command::new(format!("{sdk}/llvm/bin/clang.exe"))
        .arg(format!("--target={arch}-linux-ohos"))
        .arg(format!("--sysroot={sdk}/sysroot"))
        .args(["-D__MUSL__", "-fPIC"])
        .args(env::args_os().skip(1))
        .status()
        .unwrap();
    exit(status.code().unwrap_or(1));
}
