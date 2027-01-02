import { readFile, writeFile } from 'node:fs/promises'

const pkgUrl = new URL('../package.json', import.meta.url)
const pbxUrl = new URL('../ZV-iOS/App/App.xcodeproj/project.pbxproj', import.meta.url)
const spmUrl = new URL('../ZV-iOS/App/CapApp-SPM/Package.swift', import.meta.url)

export function computeIosBuildNumber(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version).trim())
  if (!match) {
    throw new Error(`Unsupported package.json version for iOS build number: ${version}`)
  }
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  return major * 100 + minor * 10 + patch
}

export async function syncIosProjectMetadata() {
  const pkg = JSON.parse(await readFile(pkgUrl, 'utf8'))
  const version = String(pkg.version).trim()
  const buildNumber = computeIosBuildNumber(version)

  const pbxOriginal = await readFile(pbxUrl, 'utf8')
  const pbxUpdated = pbxOriginal
    .replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${version};`)
    .replace(/CURRENT_PROJECT_VERSION = [^;]+;/g, `CURRENT_PROJECT_VERSION = ${buildNumber};`)
  if (pbxUpdated !== pbxOriginal) {
    await writeFile(pbxUrl, pbxUpdated, 'utf8')
  }

  // @capacitor/cli@8.5.2 writes `platforms: [.iOS(.v26)]` under `swift-tools-version: 5.9`
  // when IPHONEOS_DEPLOYMENT_TARGET is 26.0, which fails SwiftPM parsing on Xcode 26
  // because `.v26` requires swift-tools-version 6.2. String form `"26.0"` works in 5.9+.
  const spmOriginal = await readFile(spmUrl, 'utf8')
  const spmUpdated = spmOriginal.replace(/\.iOS\(\.v26\)/g, '.iOS("26.0")')
  if (spmUpdated !== spmOriginal) {
    await writeFile(spmUrl, spmUpdated, 'utf8')
  }

  return { version, buildNumber }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('sync-ios.mjs')) {
  const result = await syncIosProjectMetadata()
  console.log(`Synced iOS metadata: version=${result.version}, build=${result.buildNumber}`)
}
