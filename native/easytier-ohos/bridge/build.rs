use std::{env, process::Command};

fn main() {
    let target_vendor = env::var("CARGO_CFG_TARGET_VENDOR").unwrap_or_default();
    if target_vendor == "apple" {
        println!("cargo:rustc-cdylib-link-arg=-Wl,-install_name,@rpath/ZVMesh.framework/ZVMesh");
        println!("cargo:rustc-cdylib-link-arg=-Wl,-current_version,2.7.2");
        println!("cargo:rustc-cdylib-link-arg=-Wl,-compatibility_version,1.0.0");
        return;
    }

    let obj = format!("{}/napi.o", env::var("OUT_DIR").unwrap());
    let cc = env::var(format!(
        "CC_{}",
        env::var("TARGET").unwrap().replace('-', "_")
    ))
    .unwrap();
    assert!(
        Command::new(cc)
            .args([
                "-std=c11",
                "-Os",
                "-fvisibility=hidden",
                "-c",
                "napi.c",
                "-o",
                &obj
            ])
            .status()
            .unwrap()
            .success()
    );
    println!("cargo:rerun-if-changed=napi.c");
    println!("cargo:rustc-link-arg={obj}");
    println!("cargo:rustc-link-arg=-lace_napi.z");
    println!("cargo:rustc-link-arg=-Wl,-z,defs,-soname,libzvmesh.so");
}
