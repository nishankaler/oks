const electron = require('electron')

// Set this before Chromium starts its network service. Disposable test profiles
// must not ask macOS to create or unlock a login keychain for cookie storage.
if (process.platform === 'darwin') electron.app.commandLine.appendSwitch('use-mock-keychain')

module.exports = electron
