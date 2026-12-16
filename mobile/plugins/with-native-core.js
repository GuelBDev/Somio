const { withAndroidManifest, withDangerousMod, withGradleProperties, withInfoPlist } = require('expo/config-plugins');
const fs = require('node:fs/promises');
const path = require('node:path');

/** Generates this plugin's Android resource without regenerating unrelated native files. */
async function writeNetworkSecurityConfig(platformProjectRoot) {
  const folder = path.join(platformProjectRoot, 'app/src/main/res/xml');
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, 'sonora_network_security.xml'), `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="false"><trust-anchors><certificates src="system" /></trust-anchors></base-config>
  <domain-config cleartextTrafficPermitted="true"><domain includeSubdomains="false">127.0.0.1</domain><domain includeSubdomains="false">localhost</domain></domain-config>
</network-security-config>
`);
}

/** Permit the Rust loopback transport while keeping remote cleartext traffic disabled. */
module.exports = function withNativeCore(config) {
  config = withGradleProperties(config, config => {
    config.modResults = config.modResults.filter(item => !['reactNativeArchitectures', 'android.minSdkVersion'].includes(item.key));
    config.modResults.push({ type: 'property', key: 'reactNativeArchitectures', value: 'arm64-v8a,x86_64' });
    config.modResults.push({ type: 'property', key: 'android.minSdkVersion', value: '26' });
    return config;
  });
  config = withAndroidManifest(config, config => {
    const app = config.modResults.manifest.application[0];
    config.modResults.manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';
    app.$['android:networkSecurityConfig'] = '@xml/sonora_network_security';
    const replace = new Set((app.$['tools:replace'] || '').split(',').map(value => value.trim()).filter(Boolean));
    replace.add('android:networkSecurityConfig');
    app.$['tools:replace'] = Array.from(replace).join(',');
    return config;
  });
  config = withDangerousMod(config, ['android', async config => {
    await writeNetworkSecurityConfig(config.modRequest.platformProjectRoot);
    return config;
  }]);
  return withInfoPlist(config, config => {
    config.modResults.NSAppTransportSecurity = { ...config.modResults.NSAppTransportSecurity, NSAllowsLocalNetworking: true };
    return config;
  });
};
module.exports.writeNetworkSecurityConfig = writeNetworkSecurityConfig;
