const path = require('path');
const fs = require('fs');
const os = require('os');
const net = require('net');
const express = require('express');
const dotenv = require('@dotenvx/dotenvx');
const { MongoClient, ObjectID } = require('mongodb');
const { Parser } = require('json2csv');
const { parse: parseCsv } = require('csv-parse/sync');
const { Client: SshClient } = require('ssh2');
const { buildConfig } = require('./src/server/config');
const { BackupService } = require('./src/server/backupService');
const { createBackupRouter } = require('./src/server/backupRoutes');

dotenv.config();

const config = buildConfig();
const app = express();
const backupService = new BackupService(config);
const port = config.port;
const remoteMongoHost = config.remoteMongoHost;
const remoteMongoPort = config.remoteMongoPort;
const useSshTunnel = config.useSshTunnel;
const tunnelLocalHost = config.tunnelLocalHost;
const tunnelLocalPort = config.tunnelLocalPort;
const mongoUri = config.mongoUri;

let clientPromise;
let sshClient;
let tunnelServer;
let historyId = 1;
const history = [];

app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/api/backup', createBackupRouter(backupService));

function getClient() {
  if (!clientPromise) {
    clientPromise = MongoClient.connect(mongoUri, {
      useNewUrlParser: true,
      useUnifiedTopology: false,
      connectTimeoutMS: 5000,
      socketTimeoutMS: 30000,
    }).catch((error) => {
      clientPromise = null;
      throw error;
    });
  }
  return clientPromise;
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
    username: process.env.SERVER_SSH_USERNAME || userPart || undefined,
    host: hostPart,
  };
}

function buildSshConfig() {
  const hostInfo = parseSshHost(process.env.SERVER_SSH_HOST || '');
  const config = {
    host: hostInfo.host,
    port: Number(process.env.SERVER_SSH_PORT || 22),
    username: hostInfo.username,
    readyTimeout: 10000,
  };

  const keyPath = expandHome(process.env.SERVER_SSH_KEY_PATH);
  const passphrase = process.env.SERVER_SSH_KEY_PASSPHRASE;
  const canUseAgent = process.env.SERVER_SSH_USE_AGENT !== 'false' && Boolean(process.env.SSH_AUTH_SOCK);

  if (passphrase) {
    config.passphrase = passphrase;
  }
  if (canUseAgent && !passphrase) {
    config.agent = process.env.SSH_AUTH_SOCK;
  } else if (keyPath) {
    config.privateKey = fs.readFileSync(keyPath);
  }
  if (process.env.SERVER_SSH_PASSWORD) {
    config.password = process.env.SERVER_SSH_PASSWORD;
  }

  return config;
}

function startSshTunnel() {
  if (!useSshTunnel) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const config = buildSshConfig();
    if (!config.host || !config.username) {
      reject(new Error('SERVER_SSH_HOST must be formatted as user@host, or set SERVER_SSH_USERNAME.'));
      return;
    }

    sshClient = new SshClient();

    sshClient
      .on('ready', () => {
        tunnelServer = net.createServer((localSocket) => {
          sshClient.forwardOut(
            localSocket.remoteAddress || tunnelLocalHost,
            localSocket.remotePort || 0,
            remoteMongoHost,
            remoteMongoPort,
            (error, sshStream) => {
              if (error) {
                localSocket.destroy(error);
                return;
              }
              localSocket.pipe(sshStream).pipe(localSocket);
            }
          );
        });

        tunnelServer.on('error', reject);
        tunnelServer.listen(tunnelLocalPort, tunnelLocalHost, () => {
          console.log(
            `SSH tunnel: ${tunnelLocalHost}:${tunnelLocalPort} -> ${remoteMongoHost}:${remoteMongoPort} via ${config.username}@${config.host}:${config.port}`
          );
          resolve();
        });
      })
      .on('error', reject)
      .on('close', () => {
        clientPromise = null;
      })
      .connect(config);
  });
}

function shutdown() {
  if (tunnelServer) tunnelServer.close();
  if (sshClient) sshClient.end();
  process.exit(0);
}

function parseJsonObject(source, fallback) {
  if (source == null || String(source).trim() === '') return fallback;
  const parsed = JSON.parse(source);
  if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') {
    throw new Error('Expected a JSON object.');
  }
  return reviveMongoTypes(parsed);
}

function reviveMongoTypes(value) {
  if (Array.isArray(value)) return value.map(reviveMongoTypes);
  if (!value || typeof value !== 'object') return value;

  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === '$oid') {
    if (!ObjectID.isValid(value.$oid)) throw new Error(`Invalid ObjectID: ${value.$oid}`);
    return new ObjectID(value.$oid);
  }
  if (keys.length === 1 && keys[0] === '$date') {
    const date = new Date(value.$date);
    if (Number.isNaN(date.getTime())) throw new Error(`Invalid date: ${value.$date}`);
    return date;
  }

  return keys.reduce((acc, key) => {
    acc[key] = reviveMongoTypes(value[key]);
    return acc;
  }, {});
}

function serializeMongoTypes(value) {
  if (value instanceof ObjectID) return { $oid: value.toHexString() };
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map(serializeMongoTypes);
  if (!value || typeof value !== 'object') return value;

  return Object.keys(value).reduce((acc, key) => {
    acc[key] = serializeMongoTypes(value[key]);
    return acc;
  }, {});
}

function getDocumentIdInfo(document) {
  if (document._id instanceof ObjectID) {
    return { type: 'objectId', value: document._id.toHexString() };
  }
  return { type: 'json', value: JSON.stringify(serializeMongoTypes(document._id)) };
}

function parseId(idInfo) {
  if (!idInfo || !idInfo.type) throw new Error('Missing document id.');
  if (idInfo.type === 'objectId') {
    if (!ObjectID.isValid(idInfo.value)) throw new Error('Invalid ObjectID.');
    return new ObjectID(idInfo.value);
  }
  if (idInfo.type === 'json') return reviveMongoTypes(JSON.parse(idInfo.value));
  throw new Error('Unsupported id type.');
}

function parseUpdateValue(rawValue, treatAsJson) {
  if (!treatAsJson) return rawValue;
  return reviveMongoTypes(JSON.parse(rawValue));
}

function assertFieldPath(fieldPath) {
  if (!fieldPath || typeof fieldPath !== 'string') throw new Error('Field path is required.');
  if (fieldPath === '_id' || fieldPath.startsWith('_id.')) {
    throw new Error('Updating _id is not allowed.');
  }
  if (fieldPath.includes('$') || fieldPath.split('.').some((part) => !part)) {
    throw new Error('Invalid field path.');
  }
}

function assertCsvFieldPath(fieldPath) {
  if (!fieldPath || typeof fieldPath !== 'string') throw new Error('Field path is required.');
  if (fieldPath.includes('$') || fieldPath.split('.').some((part) => !part)) {
    throw new Error('Invalid field path.');
  }
}

function flattenForCsv(value, prefix = '', output = {}) {
  if (value instanceof Date) {
    output[prefix] = value.toISOString();
    return output;
  }
  if (value instanceof ObjectID) {
    output[prefix] = value.toHexString();
    return output;
  }
  if (Array.isArray(value)) {
    output[prefix] = JSON.stringify(serializeMongoTypes(value));
    return output;
  }
  if (value && typeof value === 'object') {
    Object.keys(value).forEach((key) => {
      flattenForCsv(value[key], prefix ? `${prefix}.${key}` : key, output);
    });
    return output;
  }
  output[prefix] = value;
  return output;
}

function addHistory(entry) {
  const item = {
    id: historyId++,
    at: new Date().toISOString(),
    ...entry,
  };
  history.unshift(item);
  if (history.length > 100) history.pop();
  return item;
}

function valueKind(value) {
  if (value === null) return 'null';
  if (value instanceof Date) return 'date';
  if (value instanceof ObjectID) return 'objectId';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function addSchemaField(map, pathName, kind) {
  if (!pathName) return;
  if (!map.has(pathName)) {
    map.set(pathName, { path: pathName, type: kind, count: 0 });
  }
  const field = map.get(pathName);
  field.count += 1;
  if (!field.type.includes(kind)) field.type = `${field.type}|${kind}`;
}

function collectSchemaFields(value, prefix, map) {
  const kind = valueKind(value);
  if (prefix) addSchemaField(map, prefix, kind);

  if (Array.isArray(value)) {
    value.slice(0, 5).forEach((item) => {
      if (item && typeof item === 'object' && !(item instanceof Date) && !(item instanceof ObjectID)) {
        collectSchemaFields(item, prefix, map);
      }
    });
    return;
  }

  if (value && typeof value === 'object' && !(value instanceof Date) && !(value instanceof ObjectID)) {
    Object.keys(value).forEach((key) => {
      const nextPrefix = prefix ? `${prefix}.${key}` : key;
      collectSchemaFields(value[key], nextPrefix, map);
    });
  }
}

function getByPath(source, fieldPath) {
  if (!fieldPath) return undefined;
  return fieldPath.split('.').reduce((current, part) => {
    if (current == null) return undefined;
    if (Array.isArray(current)) {
      const firstObject = current.find((item) => item && typeof item === 'object');
      return firstObject ? firstObject[part] : undefined;
    }
    return current[part];
  }, source);
}

function parseKeyColumns(value) {
  const keyColumns = Array.isArray(value)
    ? value
    : String(value || '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
  if (!keyColumns.length) throw new Error('At least one upsert key column is required.');
  keyColumns.forEach(assertCsvFieldPath);
  return keyColumns;
}

function setByPath(target, fieldPath, value) {
  const parts = fieldPath.split('.');
  let cursor = target;
  parts.forEach((part, index) => {
    if (index === parts.length - 1) {
      cursor[part] = value;
      return;
    }
    if (!cursor[part] || typeof cursor[part] !== 'object' || Array.isArray(cursor[part])) {
      cursor[part] = {};
    }
    cursor = cursor[part];
  });
}

function rowToDocument(row) {
  return Object.keys(row).reduce((doc, key) => {
    if (!key) return doc;
    setByPath(doc, key, csvCellValue(key, row[key]));
    return doc;
  }, {});
}

function csvCellValue(key, value) {
  if (key === '_id' && ObjectID.isValid(value)) return new ObjectID(value);
  return value;
}

function withoutId(document) {
  const clone = { ...document };
  delete clone._id;
  return clone;
}

app.get('/api/health', async (req, res, next) => {
  try {
    const client = await getClient();
    const admin = client.db('admin');
    const serverStatus = await admin.command({ serverStatus: 1 });
    res.json({
      ok: true,
      mongoUri,
      version: serverStatus.version || 'unknown',
      exportDefaultLimit: config.exportDefaultLimit,
      exportMaxLimit: config.exportMaxLimit,
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/databases', async (req, res, next) => {
  try {
    const client = await getClient();
    const result = await client.db('admin').admin().listDatabases();
    const databases = result.databases
      .map((db) => ({ name: db.name, sizeOnDisk: db.sizeOnDisk || 0 }))
      .filter((db) => !['admin', 'config', 'local'].includes(db.name));
    res.json({ databases });
  } catch (error) {
    next(error);
  }
});

app.get('/api/history', (req, res) => {
  res.json({ history });
});

app.get('/api/:db/collections', async (req, res, next) => {
  try {
    const client = await getClient();
    const collections = await client
      .db(req.params.db)
      .listCollections({}, { nameOnly: true })
      .toArray();
    res.json({ collections: collections.map((collection) => collection.name).sort() });
  } catch (error) {
    next(error);
  }
});

app.get('/api/:db/stats', async (req, res, next) => {
  try {
    const client = await getClient();
    const db = client.db(req.params.db);
    const dbStats = await db.command({ dbStats: 1, scale: 1 });
    const collections = await db.listCollections({}, { nameOnly: true }).toArray();
    const collectionStats = [];

    for (const collection of collections) {
      try {
        const stats = await db.command({ collStats: collection.name, scale: 1 });
        collectionStats.push({
          name: collection.name,
          count: stats.count || 0,
          size: stats.size || 0,
          avgObjSize: stats.avgObjSize || 0,
          storageSize: stats.storageSize || 0,
          totalIndexSize: stats.totalIndexSize || 0,
          nindexes: stats.nindexes || 0,
          totalSize: (stats.storageSize || 0) + (stats.totalIndexSize || 0),
        });
      } catch (error) {
        collectionStats.push({
          name: collection.name,
          error: error.message,
        });
      }
    }

    res.json({
      database: req.params.db,
      stats: {
        collections: dbStats.collections || 0,
        objects: dbStats.objects || 0,
        dataSize: dbStats.dataSize || 0,
        storageSize: dbStats.storageSize || 0,
        indexSize: dbStats.indexSize || 0,
        fileSize: dbStats.fileSize || 0,
        nsSizeMB: dbStats.nsSizeMB || 0,
        totalSize: (dbStats.storageSize || 0) + (dbStats.indexSize || 0),
      },
      collections: collectionStats.sort((a, b) => (b.totalSize || 0) - (a.totalSize || 0)),
      raw: dbStats,
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/:db/:collection/schema', async (req, res, next) => {
  try {
    const query = parseJsonObject(req.body.query, {});
    const sampleSize = Math.min(500, Math.max(1, Number(req.body.sampleSize || 100)));
    const client = await getClient();
    const docs = await client
      .db(req.params.db)
      .collection(req.params.collection)
      .find(query)
      .limit(sampleSize)
      .toArray();

    const fields = new Map();
    docs.forEach((doc) => collectSchemaFields(doc, '', fields));
    res.json({
      sampleSize: docs.length,
      fields: Array.from(fields.values()).sort((a, b) => a.path.localeCompare(b.path)),
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/:db/:collection/query', async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.body.page || 1));
    const pageSize = Math.min(200, Math.max(1, Number(req.body.pageSize || 25)));
    const query = parseJsonObject(req.body.query, {});
    const projection = parseJsonObject(req.body.projection, {});
    const sort = parseJsonObject(req.body.sort, {});

    const client = await getClient();
    const collection = client.db(req.params.db).collection(req.params.collection);
    const total = await collection.count(query);
    const docs = await collection
      .find(query, { projection })
      .sort(sort)
      .skip((page - 1) * pageSize)
      .limit(pageSize)
      .toArray();

    addHistory({
      command: 'select',
      db: req.params.db,
      collection: req.params.collection,
      query: req.body.query || '{}',
      projection: req.body.projection || '{}',
      sort: req.body.sort || '{}',
      page,
      pageSize,
      resultCount: docs.length,
      total,
      details: {
        find: req.params.collection,
        filter: query,
        projection,
        sort,
        skip: (page - 1) * pageSize,
        limit: pageSize,
      },
    });

    res.json({
      page,
      pageSize,
      total,
      rows: docs.map((doc) => ({
        id: getDocumentIdInfo(doc),
        document: serializeMongoTypes(doc),
      })),
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/:db/:collection/export.csv', async (req, res, next) => {
  try {
    const query = parseJsonObject(req.body.query, {});
    const projection = parseJsonObject(req.body.projection, {});
    const sort = parseJsonObject(req.body.sort, {});
    const requestedLimit = Number(req.body.limit || config.exportDefaultLimit);
    const limit = Math.min(config.exportMaxLimit, Math.max(1, requestedLimit));

    const client = await getClient();
    const docs = await client
      .db(req.params.db)
      .collection(req.params.collection)
      .find(query, { projection })
      .sort(sort)
      .limit(limit)
      .toArray();

    const rows = docs.map((doc) => flattenForCsv(doc));
    const parser = new Parser();
    const csv = parser.parse(rows);
    const filename = `${req.params.db}.${req.params.collection}.csv`;
    addHistory({
      command: 'export',
      db: req.params.db,
      collection: req.params.collection,
      query: req.body.query || '{}',
      projection: req.body.projection || '{}',
      sort: req.body.sort || '{}',
      exportedCount: rows.length,
      limit,
      details: {
        export: 'csv',
        find: req.params.collection,
        filter: query,
        projection,
        sort,
        limit,
      },
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  } catch (error) {
    next(error);
  }
});

app.post('/api/:db/:collection/update-one', async (req, res, next) => {
  try {
    const id = parseId(req.body.id);
    const fieldPath = req.body.fieldPath;
    assertFieldPath(fieldPath);
    const value = parseUpdateValue(req.body.value, Boolean(req.body.valueIsJson));

    const client = await getClient();
    const collection = client.db(req.params.db).collection(req.params.collection);
    const filter = { _id: id };
    const before = await collection.findOne(filter);
    if (!before) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const result = await collection.updateOne(filter, { $set: { [fieldPath]: value } });
    const after = await collection.findOne(filter);

    addHistory({
      command: 'update',
      db: req.params.db,
      collection: req.params.collection,
      fieldPath,
      id: req.body.id,
      matchedCount: result.matchedCount,
      modifiedCount: result.modifiedCount,
      details: {
        updateOne: req.params.collection,
        filter,
        update: { $set: { [fieldPath]: value } },
      },
    });

    res.json({
      matchedCount: result.matchedCount,
      modifiedCount: result.modifiedCount,
      before: serializeMongoTypes(before),
      after: serializeMongoTypes(after),
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/:db/:collection/import-csv', async (req, res, next) => {
  try {
    const csvText = String(req.body.csvText || '');
    const keyColumns = parseKeyColumns(req.body.keyColumns);
    if (!csvText.trim()) throw new Error('CSV content is required.');

    const rows = parseCsv(csvText, {
      columns: true,
      skip_empty_lines: true,
      bom: true,
      trim: true,
    });
    if (!rows.length) throw new Error('CSV contains no data rows.');

    const client = await getClient();
    const collection = client.db(req.params.db).collection(req.params.collection);
    let insertedOrMatched = 0;
    let modified = 0;
    let upserted = 0;
    const skipped = [];
    const operationSamples = [];

    for (const [index, row] of rows.entries()) {
      const missingKey = keyColumns.find((key) => row[key] == null || row[key] === '');
      if (missingKey) {
        skipped.push({ row: index + 2, reason: `Missing upsert key column: ${missingKey}` });
        continue;
      }

      const doc = rowToDocument(row);
      const filter = keyColumns.reduce((acc, key) => {
        setByPath(acc, key, csvCellValue(key, row[key]));
        return acc;
      }, {});
      const update = { $set: withoutId(doc) };
      if (!Object.keys(update.$set).length) delete update.$set;
      if (doc._id != null) update.$setOnInsert = { _id: doc._id };
      if (operationSamples.length < 20) {
        operationSamples.push({
          updateOne: req.params.collection,
          filter,
          update,
          options: { upsert: true },
        });
      }
      const result = await collection.updateOne(filter, update, { upsert: true });
      insertedOrMatched += result.matchedCount || 0;
      modified += result.modifiedCount || 0;
      upserted += result.upsertedCount || 0;
    }

    addHistory({
      command: 'upsert-import',
      db: req.params.db,
      collection: req.params.collection,
      keyColumns,
      rowCount: rows.length,
      matchedCount: insertedOrMatched,
      modifiedCount: modified,
      upsertedCount: upserted,
      skippedCount: skipped.length,
      details: {
        import: 'csv',
        keyColumns,
        rowCount: rows.length,
        operationsShown: operationSamples.length,
        operationSamples,
        skipped,
      },
    });

    res.json({
      rowCount: rows.length,
      matchedCount: insertedOrMatched,
      modifiedCount: modified,
      upsertedCount: upserted,
      skipped,
    });
  } catch (error) {
    next(error);
  }
});

app.use((error, req, res, next) => {
  console.error(error);
  res.status(400).json({ error: error.message || 'Request failed.' });
});

async function start() {
  await startSshTunnel();
  app.listen(port, () => {
    console.log(`MongoDB GUI running at http://localhost:${port}`);
    console.log(`MongoDB target: ${mongoUri}`);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

start().catch((error) => {
  console.error(error);
  process.exit(1);
});
