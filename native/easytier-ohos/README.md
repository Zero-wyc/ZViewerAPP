# EasyTier HarmonyOS bridge

This directory contains the source of the small N-API bridge used by
`ZV-HarmonyOS/entry/libs/arm64-v8a/libzvmesh.so`.

- EasyTier release: `v2.7.2`
- EasyTier source commit: `2d5d1c9ee8538dbed4e3111f4f19e73a279a7d3c`

The bridge keeps the TOML configuration in memory, accepts only the mobile
profile used by ZViewer, and exposes `version`, `status`, `start`, and `stop`
through N-API. It does not write network secrets to files or logs.

## Rebuild and replace the library

Run the repository script from PowerShell with a DevEco SDK native directory.
The script downloads the pinned EasyTier ZIP into a temporary directory,
extracts it without requiring Windows symlink privileges, copies this bridge
into that source tree, builds the requested ABI, checks the ELF machine, and
writes the result to a temporary output directory.

```powershell
pwsh ./scripts/build-easytier-ohos.ps1 -Arch aarch64 -Sdk $env:DEVECO_SDK_HOME/native
```

Pass `-Install` to replace the tracked ARM64 library after the build has been
reviewed. Build an x86_64 library without `-Install` for an emulator-only HAP.
The formal release source must contain only
`ZV-HarmonyOS/entry/libs/arm64-v8a/libzvmesh.so`. Run
`npm run test:packaging` before packaging a release HAP.

The LGPL-3.0 notice is shipped at
`public/licenses/EasyTier-LGPL-3.0.txt`. A user can rebuild this bridge from
the pinned source and replace the `.so` before rebuilding the HAP.
