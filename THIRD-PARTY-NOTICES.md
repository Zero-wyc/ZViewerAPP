# Third-Party Notices

## ZViewer

The adapted modules in `src/upstream` and the inherited public assets originate
from Zero-wyc/ZViewer 4.1.7. Preserve the original copyright notice and MIT terms
in [UPSTREAM-LICENSE](UPSTREAM-LICENSE).

## Playsvideo

The MIT-licensed playsvideo 0.4.7 fork is distributed in vendor/playsvideo,
including the original LICENSE. It retains the local MKV cue, AAC timing,
subtitle and audio fixes and adds worker progress and reusable keyframe indexes
ported from ZViewer v4.5.9. Its runtime dependency points to the adjacent
vendored mediabunny. Development-only tools are omitted from its package metadata.

## Mediabunny

`vendor/mediabunny` contains the modules shipped in `mediabunny@1.66.2`. The
modules retain their copyright and Mozilla Public License 2.0 headers. See
[LICENSE](vendor/mediabunny/LICENSE) and
[the vendor maintenance notes](vendor/MEDIABUNNY-LOCAL-PATCHES.md).

The editable JavaScript modules, including local modifications, are distributed
in this repository at `vendor/mediabunny/dist/modules/src`. They must be included
in source distributions even though their parent directory is named `dist`.

## Embedded Bilibili core

`native/bilicore/core` derives from Zero-wyc/ZViewerCLI 4.1.2, under MIT.
The fork removes desktop/service registration, adds capability-aware quality
selection and exposes a token-scoped loopback streaming service for Android.
See [original license](native/bilicore/UPSTREAM-LICENSE) and
[fork notes](native/bilicore/README.md). Its MIT notice is packaged at
`public/licenses/ZViewerCLI-MIT.txt`.

Go's runtime and `golang.org/x/mobile` use BSD terms preserved at
`public/licenses/Go-BSD.txt`. The QR implementation `github.com/skip2/go-qrcode`
uses MIT, preserved at `public/licenses/go-qrcode-MIT.txt`.
Versions are pinned in `native/bilicore/go.mod` and `go.sum`.

## EasyTier

The Android arm64 EasyTier binaries are from EasyTier v2.7.2, downloaded from
the official EasyTier release and packaged from its Magisk arm64 distribution.
They are distributed under the GNU Lesser General Public License v3.0. The
full license text is included at `public/licenses/EasyTier-LGPL-3.0.txt`.
The packaged files are `libeasytier_core.so` and `libeasytier_cli.so` under
`ZV-Android/app/src/main/jniLibs/arm64-v8a`.


The HarmonyOS guest uses the same LGPL-3.0 EasyTier family through the
in-memory N-API bridge `libzvmesh.so`, packaged under
`ZV-HarmonyOS/entry/libs/arm64-v8a`. The matching source and build recipe are
kept in `native/easytier-ohos/bridge` and `scripts/build-easytier-ohos.ps1`.
They pin EasyTier v2.7.2 at commit
`2d5d1c9ee8538dbed4e3111f4f19e73a279a7d3c` and describe how to rebuild and
replace the library. The HarmonyOS release package is ARM64 only. An x86_64
copy may be produced in the ignored build output for simulator testing and is
blocked from the release source and HAP by the packaging check.

The iOS client links the same EasyTier v2.7.2 bridge (`native/easytier-ohos/bridge`,
commit `2d5d1c9ee8538dbed4e3111f4f19e73a279a7d3c`) as a dynamic framework
(`ZVMesh.framework`, built via `scripts/build-easytier-ios.sh`), allowing users
to rebuild and replace `Frameworks/ZVMesh.framework` inside the IPA in accordance
with LGPL-3.0. Both `public/licenses/EasyTier-LGPL-3.0.txt` and
`public/licenses/EasyTier-GPL-3.0.txt` are packaged with the client.

## Android native WebRTC

The experimental Android screen-sharing sender uses `io.github.webrtc-sdk:android:144.7559.15`.
WebRTC uses BSD-style license terms, with additional notices for its bundled dependencies.
See [the Android SDK distribution](https://github.com/webrtc-sdk/android),
[WebRTC license](https://webrtc.googlesource.com/src/+/refs/heads/main/LICENSE) and
[third-party notices](https://webrtc.googlesource.com/src/+/refs/heads/main/third_party/).
The AAR is fetched by Gradle; local binaries and test TURN credentials are not source assets.

## Interface design (Miuix)

Miuix (https://github.com/compose-miuix-ui/miuix), Copyright 2025-2026,
compose-miuix-ui contributors, Apache License 2.0. `src/mobile/miuix/`
re-implements selected design parameters, spring curves and the glass refraction
approach in CSS/TypeScript, modified from the original Kotlin sources. The icons in
`src/mobile/miuix/icons.ts` are Material Symbols Rounded
(https://github.com/google/material-design-icons), Copyright Google LLC, Apache
License 2.0. The license text is at `public/licenses/Miuix-Apache-2.0.txt`.
`src/mobile/miuix/lucide.tsx` renders the same set for modules that still import
`lucide-react` names. The danmaku toggle outlines the character U+5F39 from
Source Han Sans CN Bold (Copyright Adobe, SIL Open Font License 1.1).

## Interface font (HarmonyOS Sans)

This software uses HarmonyOS Sans. `public/fonts/HarmonyOS_Sans_SC.ttf` is
Copyright 2021 Huawei Device Co., Ltd., distributed unmodified with both
client packages under the HarmonyOS Sans Fonts License Agreement at
`public/fonts/LICENSE-HarmonyOS-Sans.txt`. Do not subset, convert or otherwise
modify it.

## Subtitle rendering (libass)

ASS/SSA subtitles are rendered by libass compiled to WebAssembly and loaded
through `jassub@2.5.38` (ported from ZViewer v5.3.9). The wasm build combines
several licenses; FriBiDi (LGPL-2.1-or-later) is the only component with
additional obligations.

| Component | Purpose | License | Source |
|---|---|---|---|
| JASSUB 2.5.x | Browser wrapper for libass (JS layer) | MIT, see `public/licenses/JASSUB-MIT.txt` | https://github.com/ThaUnknown/jassub |
| libass | ASS/SSA layout and rendering | ISC | https://github.com/libass/libass |
| HarfBuzz | Glyph shaping (including CJK) | MIT | https://github.com/harfbuzz/harfbuzz |
| FriBiDi | Bidirectional text | LGPL-2.1-or-later | https://github.com/fribidi/fribidi |
| FreeType | Font parsing | FTL (chosen from FTL or GPL-2.0-or-later) | https://gitlab.freedesktop.org/freetype/freetype |

LGPL compliance: the libraries are compiled into `jassub-worker-modern.wasm`
and `jassub-worker.wasm`, shipped as separate assets and called only through
JASSUB's public API; they are not statically linked into client code. Users can
rebuild the wasm from the sources above, replace `assets/jassub-worker*.wasm`
and rebuild the APK/HAP from this repository without changing client source.

## FLV playback on iOS (mpegts.js)

`mpegts.js@1.8.2` (https://github.com/xqq/mpegts.js), Apache License 2.0, is used
for FLV playback on iOS where Safari / WKWebView exposes `ManagedMediaSource`
instead of standard `MediaSource`. Android and HarmonyOS continue using `flv.js`.

## Subtitle font (Noto Sans SC)

`public/fonts/NotoSansSC-Regular.woff2` is the Noto Sans SC Regular face from
`notofonts/noto-cjk` tag `Sans2.004`, path `Sans/SubsetOTF/SC/NotoSansSC-Regular.otf`.
It is converted with `fonttools ttLib.woff2 compress -o NotoSansSC-Regular.woff2 NotoSansSC-Regular.otf`
with its character coverage intact. The SIL Open Font License 1.1 ships at
`public/fonts/OFL-NotoSansSC.txt`. Original font: https://github.com/notofonts/noto-cjk.

## Subtitle font (MaokenZhuyuanTi)

`public/fonts/MaokenZhuyuanTi-Regular.woff2` is MaokenZhuyuanTi Regular
Version 1.000 (2023-02-22), compressed from the original TTF without subsetting.
The TTF is also distributed in `@fontpkg/maoken-zhuyuan-ti@1.0.0`.
The SIL Open Font License 1.1 and copyright notices are included in
`public/fonts/OFL-MaokenZhuyuanTi.txt`. Publisher: https://www.maoken.com/freefonts/17948.html.

## JavaScript dependencies

Dependency versions and origins are recorded in `package-lock.json`. React,
Capacitor, the media players, codec resources, fonts and other bundled components
retain their respective licenses and copyright notices. The ZViewer MIT license
does not replace any third-party license.
