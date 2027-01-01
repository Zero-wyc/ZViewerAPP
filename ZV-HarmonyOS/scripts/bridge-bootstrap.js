(() => {
  // The proxy is installed by ArkWeb before the local page starts its modules.
  if (location.origin !== 'https://zviewer.local') return;
  if (window.zviewerHost?.getPlatform?.() !== 'harmony') return;
  let nextId = 1;
  const pending = new Map();
  window.__zvHarmonyResponse = (id, error, result) => {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    clearTimeout(entry.timer);
    if (error) entry.reject(new Error(error));
    else entry.resolve(result == null ? undefined : JSON.parse(result));
  };
  const request = (action, value) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timeout = action === 'requestOriginalServer' ? 20000
      : action === 'easyTierStart' ? 40000
      : action === 'easyTierStop' ? 15000
      : action === 'easyTierStatus' ? 5000
      : action.startsWith('bilibili') ? 30000 : 10000;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Harmony ${action} timed out`));
    }, timeout);
    pending.set(id, { resolve, reject, timer });
    try {
      window.zviewerHost.request(id, action, JSON.stringify(value));
    } catch (error) {
      window.__zvHarmonyResponse(id, String(error));
    }
  });
  window.addEventListener('pagehide', () => {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Harmony page closed'));
      pending.delete(id);
    }
  });
  window.zviewerNative = {
    platform: 'harmony',
    easyTierAvailable: window.zviewerHost.isEasyTierAvailable?.() === true,
    getAppInfo: () => request('getAppInfo', null),
    getScreenShareCaptureSupport: () => request('getScreenShareCaptureSupport', null),
    armScreenShareCapture: (options) => request('armScreenShareCapture', options),
    cancelScreenShareCapture: (options) => request('cancelScreenShareCapture', options),
    screenShareCaptureStarted: (options) => request('screenShareCaptureStarted', options),
    openExternalUrl: (url) => request('openExternalUrl', url),
    configureServerConnection: (policy) => request('configureServerConnection', policy),
    probeServerConnection: (options) => request('probeServerConnection', options),
    requestOriginalServer: (options) => request('requestOriginalServer', options),
    easyTierStatus: () => request('easyTierStatus', null),
    easyTierStart: (options) => request('easyTierStart', options),
    easyTierStop: () => request('easyTierStop', null),
    saveServerCredential: (options) => request('saveServerCredential', options),
    readServerCredential: (options) => request('readServerCredential', options),
    removeServerCredential: (options) => request('removeServerCredential', options),
    updateMediaSession: (state) => request('updateMediaSession', state),
    clearMediaSession: (sessionId) => request('clearMediaSession', sessionId),
    minimizeApp: () => window.zviewerHost.minimizeApp(),
    toggleOrientation: (isLandscape) => request('toggleOrientation', isLandscape),
    getBrightness: () => request('getBrightness', null),
    setBrightness: (brightness) => request('setBrightness', brightness),
    unlockOrientation: () => request('unlockOrientation', null),
    setImmersive: (enabled) => request('setImmersive', enabled),
    setSystemBarStyle: (dark) => request('setSystemBarStyle', dark),
    requestMicrophonePermission: () => request('requestMicrophonePermission', null).then(() => true, () => false),
    bilibiliStart: () => request('bilibiliStart', null),
    bilibiliRegisterHostMedia: (media) => request('bilibiliRegisterHostMedia', media),
    bilibiliStatus: () => request('bilibiliStatus', null),
    bilibiliCreateQr: () => request('bilibiliCreateQr', null),
    bilibiliPollQr: (key) => request('bilibiliPollQr', { key }),
    bilibiliCancelQr: () => request('bilibiliCancelQr', null),
    bilibiliLogout: () => request('bilibiliLogout', null),
  };
})();
