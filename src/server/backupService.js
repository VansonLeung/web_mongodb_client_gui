const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { Client: SshClient } = require('ssh2');

class BackupService {
  constructor(config) {
    this.config = config;
    this.jobs = [];
    this.nextJobId = 1;
    fs.mkdirSync(config.backupRoot, { recursive: true });
  }

  listJobs() {
    return this.jobs;
  }

  getJob(id) {
    return this.jobs.find((job) => String(job.id) === String(id));
  }

  async toolStatus() {
    if (this.config.backupExecutionMode === 'remote') {
      const [dump, restore] = await Promise.all([
        this.getRemoteToolVersion('mongodump'),
        this.getRemoteToolVersion('mongorestore'),
      ]);
      return {
        mode: 'remote',
        mongodump: dump,
        mongorestore: restore,
        backupRoot: this.config.remoteBackupRoot,
      };
    }

    const [dump, restore] = await Promise.all([
      this.getToolVersion(this.toolPath('mongodump')),
      this.getToolVersion(this.toolPath('mongorestore')),
    ]);
    return {
      mode: 'local',
      mongodump: dump,
      mongorestore: restore,
      backupRoot: this.config.backupRoot,
      toolsBinDir: this.config.mongoToolsBinDir,
    };
  }

  async getRemoteToolVersion(command) {
    const result = await this.runRemoteCapture(`${command} --version`);
    return {
      available: result.code === 0,
      command,
      version: result.output.trim(),
      exitCode: result.code,
      error: result.code === 0 ? undefined : result.output.trim(),
    };
  }

  toolPath(command) {
    const localPath = path.join(this.config.mongoToolsBinDir, command);
    if (fs.existsSync(localPath)) return localPath;
    return command;
  }

  getToolVersion(command) {
    return new Promise((resolve) => {
      const child = spawn(command, ['--version']);
      let output = '';
      child.stdout.on('data', (chunk) => {
        output += chunk.toString();
      });
      child.stderr.on('data', (chunk) => {
        output += chunk.toString();
      });
      child.on('error', (error) => {
        resolve({ available: false, command, error: error.message });
      });
      child.on('close', (code) => {
        resolve({ available: code === 0, command, version: output.trim(), exitCode: code });
      });
    });
  }

  listBackupFiles() {
    if (this.config.backupExecutionMode === 'remote') return [];
    if (!fs.existsSync(this.config.backupRoot)) return [];
    return fs
      .readdirSync(this.config.backupRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => {
        const fullPath = path.join(this.config.backupRoot, entry.name);
        const stat = fs.statSync(fullPath);
        return {
          name: entry.name,
          path: fullPath,
          modifiedAt: stat.mtime.toISOString(),
        };
      })
      .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  }

  startDump({ db, collections }) {
    if (!db) throw new Error('Database is required.');
    if (this.config.backupExecutionMode === 'remote') return this.startRemoteDump({ db, collections });

    const selectedCollections = normalizeCollections(collections);
    const stamp = timestamp();
    const outDir = path.join(this.config.backupRoot, `${stamp}_${safeName(db)}`);
    const baseArgs = [
      '--host',
      this.config.mongoToolHost,
      '--port',
      String(this.config.mongoToolPort),
      '--db',
      db,
      '--out',
      outDir,
    ];

    const commands = selectedCollections.length
      ? selectedCollections.map((collection) => ({
          command: this.toolPath('mongodump'),
          args: [...baseArgs, '--collection', collection],
        }))
      : [{ command: this.toolPath('mongodump'), args: baseArgs }];

    return this.startJob({
      type: 'dump',
      db,
      collections: selectedCollections,
      outputPath: outDir,
      commands,
    });
  }

  startRemoteDump({ db, collections }) {
    const selectedCollections = normalizeCollections(collections);
    const stamp = timestamp();
    const outDir = `${this.config.remoteBackupRoot}/${stamp}_${safeName(db)}`;
    const baseArgs = [
      '--host',
      this.config.remoteMongoHost,
      '--port',
      String(this.config.remoteMongoPort),
      '--db',
      db,
      '--out',
      outDir,
    ];
    const commands = [
      { remote: true, commandLine: `mkdir -p ${shellQuote(this.config.remoteBackupRoot)}` },
      ...(selectedCollections.length
        ? selectedCollections.map((collection) => ({
            remote: true,
            commandLine: ['mongodump', ...baseArgs, '--collection', collection].map(shellQuote).join(' '),
          }))
        : [{ remote: true, commandLine: ['mongodump', ...baseArgs].map(shellQuote).join(' ') }]),
    ];

    return this.startJob({
      type: 'dump',
      mode: 'remote',
      db,
      collections: selectedCollections,
      outputPath: outDir,
      commands,
    });
  }

  startRestore({ db, collections, sourcePath, drop }) {
    if (!db) throw new Error('Database is required.');
    if (!sourcePath) throw new Error('Restore source path is required.');
    if (this.config.backupExecutionMode === 'remote') return this.startRemoteRestore({ db, collections, sourcePath, drop });

    const resolvedSource = path.resolve(sourcePath);
    if (!fs.existsSync(resolvedSource)) throw new Error(`Restore source does not exist: ${resolvedSource}`);

    const selectedCollections = normalizeCollections(collections);
    const dbDumpPath = path.basename(resolvedSource) === db ? resolvedSource : path.join(resolvedSource, db);
    const commands = selectedCollections.length
      ? selectedCollections.map((collection) => ({
          command: this.toolPath('mongorestore'),
          args: [
            '--host',
            this.config.mongoToolHost,
            '--port',
            String(this.config.mongoToolPort),
            '--db',
            db,
            ...(drop ? ['--drop'] : []),
            '--collection',
            collection,
            path.join(dbDumpPath, `${collection}.bson`),
          ],
        }))
      : [
          {
            command: this.toolPath('mongorestore'),
            args: [
              '--host',
              this.config.mongoToolHost,
              '--port',
              String(this.config.mongoToolPort),
              '--db',
              db,
              ...(drop ? ['--drop'] : []),
              dbDumpPath,
            ],
          },
        ];

    return this.startJob({
      type: 'restore',
      db,
      collections: selectedCollections,
      sourcePath: resolvedSource,
      drop: Boolean(drop),
      commands,
    });
  }

  startRemoteRestore({ db, collections, sourcePath, drop }) {
    const selectedCollections = normalizeCollections(collections);
    const normalizedSource = String(sourcePath).replace(/\/+$/, '');
    const dbDumpPath = path.posix.basename(normalizedSource) === db ? normalizedSource : `${normalizedSource}/${db}`;
    const commands = selectedCollections.length
      ? selectedCollections.map((collection) => ({
          remote: true,
          commandLine: [
            'mongorestore',
            '--host',
            this.config.remoteMongoHost,
            '--port',
            String(this.config.remoteMongoPort),
            '--db',
            db,
            ...(drop ? ['--drop'] : []),
            '--collection',
            collection,
            `${dbDumpPath}/${collection}.bson`,
          ]
            .map(shellQuote)
            .join(' '),
        }))
      : [
          {
            remote: true,
            commandLine: [
              'mongorestore',
              '--host',
              this.config.remoteMongoHost,
              '--port',
              String(this.config.remoteMongoPort),
              '--db',
              db,
              ...(drop ? ['--drop'] : []),
              dbDumpPath,
            ]
              .map(shellQuote)
              .join(' '),
          },
        ];

    return this.startJob({
      type: 'restore',
      mode: 'remote',
      db,
      collections: selectedCollections,
      sourcePath: normalizedSource,
      drop: Boolean(drop),
      commands,
    });
  }

  startJob(jobInput) {
    const job = {
      id: this.nextJobId++,
      status: 'queued',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      exitCode: null,
      logs: [],
      ...jobInput,
    };
    this.jobs.unshift(job);
    if (this.jobs.length > 50) this.jobs.pop();
    this.runJob(job);
    return job;
  }

  async runJob(job) {
    job.status = 'running';
    this.appendLog(job, `Starting ${job.type} job ${job.id}`);
    this.appendLog(
      job,
      job.mode === 'remote'
        ? `Remote Mongo target ${this.config.remoteMongoHost}:${this.config.remoteMongoPort}`
        : `Mongo target ${this.config.mongoToolHost}:${this.config.mongoToolPort}`
    );

    for (const command of job.commands) {
      const code = command.remote
        ? await this.runRemoteCommand(job, command.commandLine)
        : await this.runCommand(job, command.command, command.args);
      if (code !== 0) {
        job.status = 'failed';
        job.exitCode = code;
        job.finishedAt = new Date().toISOString();
        this.appendLog(job, `Job failed with exit code ${code}`);
        return;
      }
    }

    job.status = 'completed';
    job.exitCode = 0;
    job.finishedAt = new Date().toISOString();
    this.appendLog(job, 'Job completed');
  }

  runRemoteCommand(job, commandLine) {
    return new Promise((resolve) => {
      this.appendLog(job, `$ ssh ${this.remoteLabel()} ${commandLine}`);
      const ssh = new SshClient();
      ssh
        .on('ready', () => {
          ssh.exec(commandLine, (error, stream) => {
            if (error) {
              this.appendLog(job, error.message);
              ssh.end();
              resolve(1);
              return;
            }
            stream.on('data', (chunk) => this.appendLog(job, chunk.toString()));
            stream.stderr.on('data', (chunk) => this.appendLog(job, chunk.toString()));
            stream.on('close', (code) => {
              ssh.end();
              resolve(code || 0);
            });
          });
        })
        .on('error', (error) => {
          this.appendLog(job, error.message);
          resolve(255);
        })
        .connect(this.buildSshConfig());
    });
  }

  runRemoteCapture(commandLine) {
    return new Promise((resolve) => {
      let output = '';
      const ssh = new SshClient();
      ssh
        .on('ready', () => {
          ssh.exec(commandLine, (error, stream) => {
            if (error) {
              ssh.end();
              resolve({ code: 1, output: error.message });
              return;
            }
            stream.on('data', (chunk) => {
              output += chunk.toString();
            });
            stream.stderr.on('data', (chunk) => {
              output += chunk.toString();
            });
            stream.on('close', (code) => {
              ssh.end();
              resolve({ code: code || 0, output });
            });
          });
        })
        .on('error', (error) => resolve({ code: 255, output: error.message }))
        .connect(this.buildSshConfig());
    });
  }

  buildSshConfig() {
    const hostInfo = parseSshHost(this.config.ssh.host || '');
    const sshConfig = {
      host: hostInfo.host,
      port: this.config.ssh.port,
      username: this.config.ssh.username || hostInfo.username,
      readyTimeout: 10000,
    };

    const keyPath = expandHome(this.config.ssh.keyPath);
    if (this.config.ssh.keyPassphrase) sshConfig.passphrase = this.config.ssh.keyPassphrase;
    if (this.config.ssh.useAgent && process.env.SSH_AUTH_SOCK && !this.config.ssh.keyPassphrase) {
      sshConfig.agent = process.env.SSH_AUTH_SOCK;
    } else if (keyPath) {
      sshConfig.privateKey = fs.readFileSync(keyPath);
    }
    if (this.config.ssh.password) sshConfig.password = this.config.ssh.password;
    return sshConfig;
  }

  remoteLabel() {
    const hostInfo = parseSshHost(this.config.ssh.host || '');
    return `${this.config.ssh.username || hostInfo.username}@${hostInfo.host}`;
  }

  runCommand(job, command, args) {
    return new Promise((resolve) => {
      this.appendLog(job, `$ ${command} ${args.map(shellQuote).join(' ')}`);
      const child = spawn(command, args);
      child.stdout.on('data', (chunk) => this.appendLog(job, chunk.toString()));
      child.stderr.on('data', (chunk) => this.appendLog(job, chunk.toString()));
      child.on('error', (error) => {
        this.appendLog(job, error.message);
        resolve(127);
      });
      child.on('close', resolve);
    });
  }

  appendLog(job, message) {
    const lines = String(message)
      .split(/\r?\n/)
      .filter((line) => line.length);
    lines.forEach((line) => {
      job.logs.push({ at: new Date().toISOString(), line });
    });
    if (job.logs.length > 2000) job.logs.splice(0, job.logs.length - 2000);
  }
}

function normalizeCollections(collections) {
  if (Array.isArray(collections)) return collections.map((item) => String(item).trim()).filter(Boolean);
  return String(collections || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function safeName(value) {
  return String(value).replace(/[^a-zA-Z0-9_.-]/g, '_');
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function shellQuote(value) {
  const text = String(value);
  if (/^[a-zA-Z0-9_./:=@-]+$/.test(text)) return text;
  return `'${text.replace(/'/g, "'\\''")}'`;
}

function expandHome(filePath) {
  if (!filePath) return filePath;
  if (filePath === '~') return os.homedir();
  if (filePath.startsWith('~/')) return path.join(os.homedir(), filePath.slice(2));
  return filePath;
}

function parseSshHost(value) {
  const [userPart, hostPart] = value.includes('@') ? value.split('@') : ['', value];
  return {
    username: userPart || undefined,
    host: hostPart,
  };
}

module.exports = { BackupService };
