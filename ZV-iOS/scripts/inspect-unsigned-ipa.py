"""Offline inspection for ZViewer Capacitor unsigned iOS device IPA."""
from __future__ import annotations
import argparse
import hashlib
import json
import plistlib
import struct
import sys
import zipfile
from pathlib import Path

HARMONYOS_SANS_SHA256 = '8978e05044e7089ad6a9de38c505c8148305607983487435a916d2610700a7ca'
REQUIRED_SWIFT_SYMBOLS = [
    'CredentialVaultPlugin',
    'ServerConnectionPlugin',
    'ExternalLinksPlugin',
    'PlayerDisplayPlugin',
    'BilibiliProxyPlugin',
    'AudioRoutingPlugin',
    'ScreenSharePlugin',
    'EasyTierPlugin',
    'zviewer.local/bilicore',
]
FORBIDDEN_MARKERS = [
    b'AGENTS.md',
]
# One private string per line (test server, passwords). The file is ignored by git: this script is public.
PRIVATE_MARKERS_PATH = Path(__file__).resolve().parents[2] / 'release' / 'private-markers.txt'


def private_markers() -> list[bytes]:
    if not PRIVATE_MARKERS_PATH.is_file():
        print(f'WARNING: {PRIVATE_MARKERS_PATH} is missing, private strings are not checked', file=sys.stderr)
        return []
    return [line.strip() for line in PRIVATE_MARKERS_PATH.read_bytes().splitlines() if line.strip()]


def inspect_macho(blob: bytes) -> dict:
    # A real device ARM64 binary must have Mach-O 64-bit little-endian magic and
    # LC_BUILD_VERSION platform = IOS (2), not IOSSIMULATOR (7).
    magic = struct.unpack_from('<I', blob)[0]
    if magic != 0xFEEDFACF:
        raise ValueError('Expected a thin 64-bit Mach-O binary (ARM64 device only)')
    cpu, _subtype, _kind, count, _size, _flags, _reserved = struct.unpack_from('<7I', blob, 4)
    platform = None
    signed = False
    encrypted = False
    cursor = 32
    for _ in range(count):
        command, length = struct.unpack_from('<2I', blob, cursor)
        if command == 0x32:  # LC_BUILD_VERSION
            platform = struct.unpack_from('<I', blob, cursor + 8)[0]
        elif command == 0x1D:  # LC_CODE_SIGNATURE
            signed = True
        elif command == 0x2C:  # LC_ENCRYPTION_INFO_64
            encrypted = struct.unpack_from('<I', blob, cursor + 16)[0] != 0
        if length < 8 or cursor + length > len(blob):
            raise ValueError('Invalid Mach-O load command')
        cursor += length
    return {
        'arm64': cpu == 0x0100000C,
        'platform': platform,
        'signed': signed,
        'encrypted': encrypted,
    }


def parse_version_tuple(raw: str) -> tuple[int, ...]:
    return tuple(int(part) for part in str(raw).split('.') if part.isdigit())


def inspect_ipa(path: Path, expected_version: str | None = None, expected_build: str | None = None) -> dict:
    private = private_markers()
    with zipfile.ZipFile(path) as archive:
        names = archive.namelist()
        roots = {
            name.split('/')[1]
            for name in names
            if name.startswith('Payload/') and len(name.split('/')) > 2 and name.split('/')[1].endswith('.app')
        }
        if len(roots) != 1:
            raise AssertionError(f'Expected exactly one Payload/*.app, found: {sorted(roots)}')
        root = 'Payload/' + roots.pop() + '/'

        info = plistlib.loads(archive.read(root + 'Info.plist'))
        if info.get('CFBundleIdentifier') != 'com.zviewer.mobile':
            raise AssertionError(f"Unexpected bundle ID: {info.get('CFBundleIdentifier')}")
        if expected_version and info.get('CFBundleShortVersionString') != expected_version:
            raise AssertionError(f"Version mismatch: {info.get('CFBundleShortVersionString')} != {expected_version}")
        if expected_build and str(info.get('CFBundleVersion')) != str(expected_build):
            raise AssertionError(f"Build mismatch: {info.get('CFBundleVersion')} != {expected_build}")
        min_os = info.get('MinimumOSVersion', '')
        if parse_version_tuple(min_os) < (26, 0):
            raise AssertionError(f'MinimumOSVersion must be >= 26.0, got: {min_os}')

        ats = info.get('NSAppTransportSecurity') or {}
        if ats.get('NSAllowsArbitraryLoads') is True:
            raise AssertionError('Global NSAllowsArbitraryLoads must remain disabled')

        for key in ('NSMicrophoneUsageDescription', 'NSLocalNetworkUsageDescription', 'NSPhotoLibraryAddUsageDescription'):
            if not info.get(key):
                raise AssertionError(f'Missing Info.plist usage description: {key}')
        bg_modes = info.get('UIBackgroundModes') or []
        if 'audio' not in bg_modes:
            raise AssertionError('UIBackgroundModes must include audio')

        if 'UIMainStoryboardFile' in info:
            raise AssertionError('UIMainStoryboardFile conflicts with programmatic SceneDelegate')
        scene_configs = (
            (info.get('UIApplicationSceneManifest') or {})
            .get('UISceneConfigurations', {})
            .get('UIWindowSceneSessionRoleApplication', [])
        )
        if any('UISceneStoryboardFile' in cfg for cfg in scene_configs):
            raise AssertionError('UISceneStoryboardFile conflicts with programmatic SceneDelegate')
        if root + 'AppIcon60x60@2x.png' not in names or root + 'AppIcon76x76@2x~ipad.png' not in names:
            raise AssertionError('Missing compiled AppIcon PNGs in app bundle')
        if len(archive.read(root + 'AppIcon60x60@2x.png')) == 4734:
            raise AssertionError('AppIcon appears to be Capacitor default template icon')

        if root + 'embedded.mobileprovision' in names:
            raise AssertionError('Unexpected embedded.mobileprovision in unsigned IPA')
        if any(name.startswith(root + '_CodeSignature/') for name in names):
            raise AssertionError('Unexpected _CodeSignature directory in unsigned IPA')

        binary = archive.read(root + info['CFBundleExecutable'])
        macho = inspect_macho(binary)
        if not (macho['arm64'] and macho['platform'] == 2):
            raise AssertionError(f'Executable is not an ARM64 iOS device binary: {macho}')
        if macho['signed'] or macho['encrypted']:
            raise AssertionError(f'Unsigned IPA executable must not be signed or encrypted: {macho}')

        missing_symbols = [sym for sym in REQUIRED_SWIFT_SYMBOLS if sym.encode('utf-8') not in binary]
        if missing_symbols:
            raise AssertionError(f'Missing native Swift/Go symbols: {missing_symbols}')

        if root + 'public/index.html' not in names:
            raise AssertionError('Missing Capacitor web assets (public/index.html)')
        font_path = root + 'public/fonts/HarmonyOS_Sans_SC.ttf'
        if font_path not in names:
            raise AssertionError('Missing bundled HarmonyOS_Sans_SC.ttf')
        font_sha = hashlib.sha256(archive.read(font_path)).hexdigest()
        if font_sha != HARMONYOS_SANS_SHA256:
            raise AssertionError(f'Bundled HarmonyOS_Sans_SC.ttf hash mismatch: {font_sha}')

        # Sensitive data check in text assets and Info.plist
        for name in names:
            if name.endswith(('.html', '.js', '.css', '.json', '.plist', '.txt', '.md')):
                data = archive.read(name)
                for marker in FORBIDDEN_MARKERS:
                    if marker in data:
                        raise AssertionError(f'Sensitive marker {marker!r} found in {name}')
                if any(marker in data for marker in private):
                    raise AssertionError(f'A private string was found in {name}')

        frameworks = sorted({
            name[len(root):].split('/')[1]
            for name in names
            if name.startswith(root + 'Frameworks/') and '.framework/' in name
        })
        zvmesh_macho = None
        zvmesh_bin_path = root + 'Frameworks/ZVMesh.framework/ZVMesh'
        if zvmesh_bin_path in names:
            zvmesh_blob = archive.read(zvmesh_bin_path)
            zvmesh_macho = inspect_macho(zvmesh_blob)
            if not (zvmesh_macho['arm64'] and zvmesh_macho['platform'] == 2):
                raise AssertionError(f'ZVMesh.framework is not an ARM64 iOS device binary: {zvmesh_macho}')
            if zvmesh_macho['signed'] or zvmesh_macho['encrypted']:
                raise AssertionError(f'Unsigned IPA ZVMesh.framework must not be signed: {zvmesh_macho}')
            if b'zvmesh_run' not in zvmesh_blob:
                raise AssertionError('ZVMesh.framework missing exported zvmesh_run symbol')

        return {
            'bundleId': info['CFBundleIdentifier'],
            'version': info['CFBundleShortVersionString'],
            'build': str(info['CFBundleVersion']),
            'minimumOS': min_os,
            'deviceFamilies': info.get('UIDeviceFamily'),
            'macho': macho,
            'frameworks': frameworks,
            'zvmeshMacho': zvmesh_macho,
            'hasEasyTierPlugin': b'EasyTierPlugin' in binary,
            'backgroundModes': bg_modes,
            'ats': ats,
            'fontSha256Ok': True,
        }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('ipa', type=Path)
    parser.add_argument('--expected-version', default=None)
    parser.add_argument('--expected-build', default=None)
    parser.add_argument('--skip-sha256', action='store_true')
    args = parser.parse_args()

    result = inspect_ipa(args.ipa, args.expected_version, args.expected_build)
    result['bytes'] = args.ipa.stat().st_size
    if not args.skip_sha256:
        digest = hashlib.sha256()
        with args.ipa.open('rb') as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b''):
                digest.update(chunk)
        result['sha256'] = digest.hexdigest()
    print(json.dumps(result, indent=2, ensure_ascii=False))


if __name__ == '__main__':
    main()
