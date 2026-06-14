const os = require('os');

const API_PORT = '8000';
const appJson = require('./app.json');

function getOptionalEnvValue(name) {
  const rawValue = process.env[name];
  if (typeof rawValue !== 'string') {
    return null;
  }

  const trimmedValue = rawValue.trim();
  return trimmedValue || null;
}

function upsertPlugin(plugins, pluginName, pluginConfig) {
  const nextPlugins = Array.isArray(plugins) ? [...plugins] : [];
  const pluginIndex = nextPlugins.findIndex((plugin) => {
    if (typeof plugin === 'string') {
      return plugin === pluginName;
    }

    if (Array.isArray(plugin)) {
      return plugin[0] === pluginName;
    }

    return false;
  });

  const nextEntry = pluginConfig ? [pluginName, pluginConfig] : pluginName;

  if (pluginIndex >= 0) {
    nextPlugins[pluginIndex] = nextEntry;
  } else {
    nextPlugins.push(nextEntry);
  }

  return nextPlugins;
}

function isPrivateIpv4(address) {
  if (typeof address !== 'string') {
    return false;
  }

  return (
    address.startsWith('10.') ||
    address.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(address)
  );
}

function getInterfacePriority(name) {
  const normalized = String(name || '').toLowerCase();

  if (
    normalized.includes('vethernet') ||
    normalized.includes('hyper-v') ||
    normalized.includes('virtual') ||
    normalized.includes('vmware') ||
    normalized.includes('docker') ||
    normalized.includes('loopback') ||
    normalized.includes('wsl') ||
    normalized.includes('bluetooth')
  ) {
    return 0;
  }

  if (
    normalized.includes('wi-fi') ||
    normalized.includes('wifi') ||
    normalized.includes('wlan') ||
    normalized.includes('wireless')
  ) {
    return 4;
  }

  if (normalized.includes('ethernet')) {
    return 3;
  }

  return 2;
}

function resolveLocalApiUrls() {
  const interfaces = os.networkInterfaces();
  const candidates = [];

  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries || []) {
      if (!entry || entry.family !== 'IPv4' || entry.internal || !isPrivateIpv4(entry.address)) {
        continue;
      }

      candidates.push({
        address: entry.address,
        name,
        priority: getInterfacePriority(name),
      });
    }
  }

  candidates.sort((left, right) => {
    if (right.priority !== left.priority) {
      return right.priority - left.priority;
    }

    if (left.name !== right.name) {
      return left.name.localeCompare(right.name);
    }

    return left.address.localeCompare(right.address);
  });

  return Array.from(new Set(candidates.map((candidate) => `http://${candidate.address}:${API_PORT}`)));
}

module.exports = ({ config }) => {
  const expoConfig = appJson.expo ?? config ?? {};
  const localApiUrls = resolveLocalApiUrls();
  const localApiUrl = localApiUrls[0] ?? null;
  const googleSignIn = {
    webClientId: getOptionalEnvValue('EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID'),
    iosClientId: getOptionalEnvValue('EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID'),
    iosUrlScheme: getOptionalEnvValue('EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME'),
  };
  const plugins = googleSignIn.iosUrlScheme
    ? upsertPlugin(expoConfig.plugins, '@react-native-google-signin/google-signin', {
        iosUrlScheme: googleSignIn.iosUrlScheme,
      })
    : expoConfig.plugins;

  return {
    ...expoConfig,
    plugins,
    extra: {
      ...(expoConfig.extra ?? {}),
      localApiUrl,
      localApiUrls,
      googleSignIn,
    },
  };
};
