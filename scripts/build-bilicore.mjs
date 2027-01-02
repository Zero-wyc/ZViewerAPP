import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const cwd = fileURLToPath(new URL('../native/bilicore/', import.meta.url))
const revision = 'v0.0.0-20260908204917-8b95e45f8d3e'
const args = process.argv.slice(2)
const targetArg = args.find((arg) => arg.startsWith('--target='))?.slice('--target='.length) ?? 'android'
const deviceOnly = args.includes('--device-only')

function run(goArgs) {
  const result = spawnSync('go', goArgs, { cwd, stdio: 'inherit', env: process.env })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

// Pin generator and runtime to the same revision; no generated binaries are committed.
run(['install', `golang.org/x/mobile/cmd/gobind@${revision}`])
run(['run', 'golang.org/x/mobile/cmd/gomobile', 'init'])

if (targetArg === 'ios') {
  const output = fileURLToPath(new URL('../ZV-iOS/App/Frameworks/', import.meta.url))
  mkdirSync(output, { recursive: true })
  const bindTarget = deviceOnly ? 'ios/arm64' : 'ios/arm64,iossimulator/arm64,iossimulator/amd64'
  run([
    'run',
    'golang.org/x/mobile/cmd/gomobile',
    'bind',
    '-trimpath',
    '-ldflags=-s -w',
    `-target=${bindTarget}`,
    '-iosversion',
    '26.0',
    '-o',
    output + 'Bilicore.xcframework',
    './mobile',
  ])
} else if (targetArg === 'android') {
  const output = fileURLToPath(new URL('../ZV-Android/app/libs/', import.meta.url))
  mkdirSync(output, { recursive: true })
  // trimpath removes Go source paths; -w also removes C/NDK DWARF paths that
  // gomobile's Go path trimming alone cannot sanitize. Runtime code is unchanged.
  run([
    'run',
    'golang.org/x/mobile/cmd/gomobile',
    'bind',
    '-trimpath',
    '-ldflags=-s -w',
    '-target=android/arm64',
    '-androidapi',
    '24',
    '-o',
    output + 'bilicore.aar',
    './mobile',
  ])
} else {
  console.error(`Unsupported bilicore target: ${targetArg}`)
  process.exit(1)
}
