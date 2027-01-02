import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'com.zviewer.mobile',
  appName: 'ZViewer',
  webDir: 'dist',
  backgroundColor: '#111417',
  plugins: {
    SystemBars: {
      style: 'DARK',
      insetsHandling: 'disable',
    },
  },
  android: {
    path: 'ZV-Android',
    // Native signaling carries SDP/ICE credentials; never log bridge arguments.
    loggingBehavior: 'none',
    allowMixedContent: true,
  },
  ios: {
    path: 'ZV-iOS',
    // Native signaling carries SDP/ICE credentials; never log bridge arguments.
    loggingBehavior: 'none',
    contentInset: 'never',
    preferredContentMode: 'mobile',
  },
}

export default config
