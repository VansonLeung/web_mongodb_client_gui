const path = require('path');

function buildConfig(env = process.env) {
  const remoteMongoHost = env.SERVER_MONGODB_LOCAL_HOST || '127.0.0.1';
  const remoteMongoPort = Number(env.SERVER_MONGODB_LOCAL_PORT || 27017);
  const useSshTunnel = env.USE_SSH_TUNNEL !== 'false' && Boolean(env.SERVER_SSH_HOST);
  const tunnelLocalHost = env.TUNNEL_LOCAL_HOST || '127.0.0.1';
  const tunnelLocalPort = Number(env.TUNNEL_LOCAL_PORT || 27018);
  const directMongoUri = `mongodb://${remoteMongoHost}:${remoteMongoPort}`;
  const tunneledMongoUri = `mongodb://${tunnelLocalHost}:${tunnelLocalPort}`;

  return {
    port: Number(env.PORT || 3000),
    remoteMongoHost,
    remoteMongoPort,
    useSshTunnel,
    tunnelLocalHost,
    tunnelLocalPort,
    directMongoUri,
    tunneledMongoUri,
    mongoUri: env.MONGODB_URI || (useSshTunnel ? tunneledMongoUri : directMongoUri),
    mongoToolHost: useSshTunnel ? tunnelLocalHost : remoteMongoHost,
    mongoToolPort: useSshTunnel ? tunnelLocalPort : remoteMongoPort,
    backupRoot: path.resolve(env.BACKUP_ROOT || path.join(process.cwd(), 'backups')),
    mongoToolsBinDir: env.MONGODB_TOOLS_BIN_DIR || path.join(process.cwd(), 'vendor', 'mongodb-database-tools', 'bin'),
    exportDefaultLimit: Number(env.EXPORT_DEFAULT_LIMIT || 1000),
    exportMaxLimit: Number(env.EXPORT_MAX_LIMIT || 10000),
    backupExecutionMode: env.BACKUP_EXECUTION_MODE || (useSshTunnel ? 'remote' : 'local'),
    remoteBackupRoot: env.REMOTE_BACKUP_ROOT || '/tmp/mongodb-gui-backups',
    ssh: {
      host: env.SERVER_SSH_HOST || '',
      port: Number(env.SERVER_SSH_PORT || 22),
      keyPath: env.SERVER_SSH_KEY_PATH || '',
      keyPassphrase: env.SERVER_SSH_KEY_PASSPHRASE || '',
      password: env.SERVER_SSH_PASSWORD || '',
      username: env.SERVER_SSH_USERNAME || '',
      useAgent: env.SERVER_SSH_USE_AGENT !== 'false',
    },
  };
}

module.exports = { buildConfig };
