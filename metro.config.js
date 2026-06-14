const path = require('path');

const { getDefaultConfig } = require('expo/metro-config');
const { resolve } = require('metro-resolver');

const config = getDefaultConfig(__dirname);

const escapePathForRegex = (value) =>
  value
    .replace(/[|{}()[\]^$+*?.]/g, '\\$&')
    .replace(/[/\\]+/g, '[/\\\\]');

const blockedDirectories = [
  '.venv',
  '.expo',
  '.pytest_cache',
  '.ruff_cache',
  '.opencode',
  'dist',
  path.join('services', 'api'),
  path.join('android', '.gradle'),
  path.join('android', 'build'),
  path.join('android', 'app', 'build'),
];

// Keep Metro focused on the frontend tree instead of crawling backend
// virtualenvs and native build outputs that can exhaust Node heap space.
config.resolver.blockList = blockedDirectories.map((relativePath) => {
    const absolutePath = path.resolve(__dirname, relativePath);
    return new RegExp(`^${escapePathForRegex(absolutePath)}($|[/\\\\].*)`);
  });

config.resolver.resolveRequest = (context, moduleName, platform) => {
  const redirectedModuleName =
    moduleName === 'event-target-shim/index' ? 'event-target-shim' : moduleName;

  return resolve(context, redirectedModuleName, platform);
};

module.exports = config;
