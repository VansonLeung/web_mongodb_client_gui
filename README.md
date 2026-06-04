# Local MongoDB GUI

Small local browser GUI for old MongoDB servers. It can open the SSH tunnel from Node.js, using values from `.env`.

## Setup

Install dependencies:

```bash
npm install
```

Configure `.env`:

```env
SERVER_SSH_HOST=root@example.com
SERVER_SSH_PORT=22
SERVER_SSH_KEY_PATH=~/.ssh/id_rsa
SERVER_MONGODB_LOCAL_HOST=localhost
SERVER_MONGODB_LOCAL_PORT=27017
```

If your SSH key is already loaded in `ssh-agent`, the app uses that by default. If not, either load it:

```bash
ssh-add ~/.ssh/id_rsa
```

Or provide a key passphrase:

```env
SERVER_SSH_KEY_PASSPHRASE=your_passphrase
```

Start the GUI:

```bash
npm start
```

Open:

```text
http://localhost:3000
```

By default, the app opens a local tunnel on `127.0.0.1:27018` and connects MongoDB through that tunnel. To change it:

```env
TUNNEL_LOCAL_PORT=27019
```

To disable the Node.js SSH tunnel and connect directly to `SERVER_MONGODB_LOCAL_HOST:SERVER_MONGODB_LOCAL_PORT`:

```env
USE_SSH_TUNNEL=false
```

## Query Format

Queries, projections, and sorting use JSON objects.

Examples:

```json
{"status":"active"}
```

```json
{"createdAt":{"$gte":{"$date":"2024-01-01T00:00:00.000Z"}}}
```

```json
{"_id":{"$oid":"665f0c7b66e5c2a6a7471111"}}
```

Updates are intentionally conservative: select a document from query results, enter one field path, and update that one document by `_id`.

## CSV Import

Choose a CSV file in the UI, then enter one or more upsert key columns separated by commas:

```text
email
```

```text
externalId, source
```

The app uses those columns as the upsert filter and writes the CSV row into the selected collection. Dotted CSV headers such as `profile.name` create nested object fields. Rows missing any selected key column are skipped.

Values are imported as strings, except `_id` values that look like MongoDB ObjectIDs are converted to ObjectIDs.

## Session History

Recent query, export, import, and update commands are shown in the left panel for the current server session. Update values are redacted from history.

## Backup / Restore

The **Backup / Restore** toolbar button opens a modal for `mongodump` and `mongorestore` jobs. Jobs run on the server side and stream logs into the modal so the GUI remains monitorable.

The Mac running this app must have MongoDB Database Tools installed:

```bash
mongodump --version
mongorestore --version
```

Backup execution defaults to `remote` when SSH is configured, because old MongoDB servers often need old `mongodump` tools installed on the server. Override it with:

```env
BACKUP_EXECUTION_MODE=local
```

For local mode, backups are written under:

```text
./backups
```

Override the backup root:

```env
BACKUP_ROOT=/path/to/backups
```

For remote mode, backups are written on the remote server under:

```text
/tmp/mongodb-gui-backups
```

Override it with:

```env
REMOTE_BACKUP_ROOT=/path/on/server/backups
```

Dump supports the current database with either all collections or a comma-separated collection list. Restore supports a source folder, optional collection list, and an explicit `drop existing data before restore` checkbox.

## CSV Export Limit

The export row limit is configurable from the UI. Defaults can also be set in `.env`:

```env
EXPORT_DEFAULT_LIMIT=1000
EXPORT_MAX_LIMIT=10000
```

The server always enforces `EXPORT_MAX_LIMIT`.
