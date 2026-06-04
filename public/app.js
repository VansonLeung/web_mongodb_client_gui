const state = {
  db: '',
  collection: '',
  collections: [],
  rows: [],
  selectedRow: null,
  page: 1,
  pageSize: 25,
  total: 0,
  schemaFields: [],
  history: [],
  selectedHistory: null,
  exportDefaultLimit: 1000,
  exportMaxLimit: 10000,
};

const OPERATOR_SUGGESTIONS = [
  { name: '$eq', type: 'operator · comparison', snippet: '"$eq": ' },
  { name: '$ne', type: 'operator · comparison', snippet: '"$ne": ' },
  { name: '$gt', type: 'operator · comparison', snippet: '"$gt": ' },
  { name: '$gte', type: 'operator · comparison', snippet: '"$gte": ' },
  { name: '$lt', type: 'operator · comparison', snippet: '"$lt": ' },
  { name: '$lte', type: 'operator · comparison', snippet: '"$lte": ' },
  { name: '$in', type: 'operator · comparison', snippet: '"$in": []' },
  { name: '$nin', type: 'operator · comparison', snippet: '"$nin": []' },
  { name: '$exists', type: 'operator · element', snippet: '"$exists": true' },
  { name: '$regex', type: 'operator · string', snippet: '"$regex": "", "$options": "i"' },
  { name: '$options', type: 'operator · string', snippet: '"$options": "i"' },
  { name: '$and', type: 'operator · logical', snippet: '"$and": [{}, {}]' },
  { name: '$or', type: 'operator · logical', snippet: '"$or": [{}, {}]' },
  { name: '$nor', type: 'operator · logical', snippet: '"$nor": [{}, {}]' },
  { name: '$elemMatch', type: 'operator · array', snippet: '"$elemMatch": {}' },
  { name: '$all', type: 'operator · array', snippet: '"$all": []' },
  { name: '$size', type: 'operator · array', snippet: '"$size": ' },
  { name: '$type', type: 'operator · element', snippet: '"$type": ""' },
];

const els = {
  connectionStatus: document.querySelector('#connectionStatus'),
  databaseSelect: document.querySelector('#databaseSelect'),
  collectionsList: document.querySelector('#collectionsList'),
  openHistoryButton: document.querySelector('#openHistoryButton'),
  closeHistoryButton: document.querySelector('#closeHistoryButton'),
  historyModal: document.querySelector('#historyModal'),
  historyList: document.querySelector('#historyList'),
  historyDetails: document.querySelector('#historyDetails'),
  selectedCollection: document.querySelector('#selectedCollection'),
  queryInput: document.querySelector('#queryInput'),
  projectionInput: document.querySelector('#projectionInput'),
  sortInput: document.querySelector('#sortInput'),
  querySuggestions: document.querySelector('#querySuggestions'),
  csvFileInput: document.querySelector('#csvFileInput'),
  upsertKeysInput: document.querySelector('#upsertKeysInput'),
  importCsvButton: document.querySelector('#importCsvButton'),
  runQueryButton: document.querySelector('#runQueryButton'),
  exportButton: document.querySelector('#exportButton'),
  exportLimitInput: document.querySelector('#exportLimitInput'),
  exportLimitHint: document.querySelector('#exportLimitHint'),
  resultSummary: document.querySelector('#resultSummary'),
  prevPageButton: document.querySelector('#prevPageButton'),
  nextPageButton: document.querySelector('#nextPageButton'),
  pageLabel: document.querySelector('#pageLabel'),
  pageSizeSelect: document.querySelector('#pageSizeSelect'),
  resultsTable: document.querySelector('#resultsTable'),
  documentTitle: document.querySelector('#documentTitle'),
  documentPreview: document.querySelector('#documentPreview'),
  updateForm: document.querySelector('#updateForm'),
  fieldPathInput: document.querySelector('#fieldPathInput'),
  fieldPathOptions: document.querySelector('#fieldPathOptions'),
  copyCurrentValueButton: document.querySelector('#copyCurrentValueButton'),
  valueInput: document.querySelector('#valueInput'),
  valueIsJsonInput: document.querySelector('#valueIsJsonInput'),
  updateButton: document.querySelector('#updateButton'),
  toast: document.querySelector('#toast'),
};

function showToast(message, isError = false) {
  els.toast.textContent = message;
  els.toast.classList.toggle('error', isError);
  els.toast.hidden = false;
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => {
    els.toast.hidden = true;
  }, 4500);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (!response.ok) {
    let message = response.statusText;
    try {
      const body = await response.json();
      message = body.error || message;
    } catch (error) {
      message = await response.text();
    }
    throw new Error(message);
  }
  return response.json();
}

function jsonText(element) {
  const text = element.value.trim();
  JSON.parse(text || '{}');
  return text || '{}';
}

function renderDatabases(databases) {
  els.databaseSelect.innerHTML = '';
  databases.forEach((database) => {
    const option = document.createElement('option');
    option.value = database.name;
    option.textContent = database.name;
    els.databaseSelect.appendChild(option);
  });
  state.db = databases[0] ? databases[0].name : '';
  els.databaseSelect.value = state.db;
}

function renderCollections() {
  els.collectionsList.innerHTML = '';
  state.collections.forEach((name) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `collection-item${name === state.collection ? ' active' : ''}`;
    button.textContent = name;
    button.addEventListener('click', () => {
      state.collection = name;
      state.page = 1;
      state.selectedRow = null;
      state.schemaFields = [];
      renderCollections();
      renderSelection();
      runQuery();
    });
    els.collectionsList.appendChild(button);
  });
}

function renderSelection() {
  els.selectedCollection.textContent = state.collection || 'None';
  els.runQueryButton.disabled = !state.db || !state.collection;
  els.exportButton.disabled = !state.db || !state.collection;
  els.importCsvButton.disabled = !state.db || !state.collection;
  els.updateButton.disabled = !state.selectedRow;
  els.copyCurrentValueButton.disabled = !state.selectedRow || !els.fieldPathInput.value.trim();
}

function renderSchemaOptions() {
  els.fieldPathOptions.innerHTML = '';
  state.schemaFields.forEach((field) => {
    const option = document.createElement('option');
    option.value = field.path;
    option.label = field.type;
    els.fieldPathOptions.appendChild(option);
  });
}

function renderHistory() {
  els.historyList.innerHTML = '';
  if (!state.history.length) {
    const empty = document.createElement('button');
    empty.type = 'button';
    empty.disabled = true;
    empty.className = 'history-item';
    empty.innerHTML = '<strong>No commands yet</strong><span>Queries, exports, imports, and updates appear here.</span>';
    els.historyList.appendChild(empty);
    els.historyDetails.textContent = '{}';
    return;
  }

  if (!state.selectedHistory) state.selectedHistory = state.history[0];
  state.history.slice(0, 25).forEach((item) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `history-item${state.selectedHistory && state.selectedHistory.id === item.id ? ' active' : ''}`;
    const details = historyDetails(item);
    button.innerHTML = `<strong>${item.command} · ${item.collection || ''}</strong><span>${details}</span>`;
    button.addEventListener('click', () => {
      state.selectedHistory = item;
      renderHistory();
    });
    els.historyList.appendChild(button);
  });
  renderHistoryDetails();
}

function renderHistoryDetails() {
  if (!state.selectedHistory) {
    els.historyDetails.textContent = '{}';
    return;
  }
  els.historyDetails.textContent = JSON.stringify(state.selectedHistory.details || state.selectedHistory, null, 2);
}

async function openHistoryModal() {
  await loadHistory();
  els.historyModal.hidden = false;
  els.closeHistoryButton.focus();
}

function closeHistoryModal() {
  els.historyModal.hidden = true;
  els.openHistoryButton.focus();
}

function historyDetails(item) {
  const time = new Date(item.at).toLocaleTimeString();
  if (item.command === 'select') return `${time} · ${item.resultCount}/${item.total} rows · ${item.query}`;
  if (item.command === 'export') return `${time} · ${item.exportedCount} rows · ${item.query}`;
  if (item.command === 'update') return `${time} · ${item.fieldPath} · modified ${item.modifiedCount}`;
  if (item.command === 'upsert-import') return `${time} · ${item.rowCount} rows · upserted ${item.upsertedCount} · skipped ${item.skippedCount}`;
  return time;
}

function collectColumns(rows) {
  const columns = ['_id'];
  rows.forEach((row) => {
    Object.keys(row.document).forEach((key) => {
      if (!columns.includes(key)) columns.push(key);
    });
  });
  return columns;
}

function cellText(value) {
  if (value == null) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function renderResults() {
  const columns = collectColumns(state.rows);
  els.resultsTable.innerHTML = '';

  const thead = document.createElement('thead');
  const headerRow = document.createElement('tr');
  columns.forEach((column) => {
    const th = document.createElement('th');
    th.textContent = column;
    headerRow.appendChild(th);
  });
  thead.appendChild(headerRow);
  els.resultsTable.appendChild(thead);

  const tbody = document.createElement('tbody');
  state.rows.forEach((row) => {
    const tr = document.createElement('tr');
    tr.className = row === state.selectedRow ? 'selected' : '';
    tr.addEventListener('click', () => {
      state.selectedRow = row;
      renderResults();
      renderDocumentPreview();
      renderSelection();
    });

    columns.forEach((column) => {
      const td = document.createElement('td');
      td.title = cellText(row.document[column]);
      td.textContent = cellText(row.document[column]);
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });
  els.resultsTable.appendChild(tbody);

  const from = state.total === 0 ? 0 : (state.page - 1) * state.pageSize + 1;
  const to = Math.min(state.total, state.page * state.pageSize);
  els.resultSummary.textContent = `${from}-${to} of ${state.total} results`;
  els.pageLabel.textContent = `Page ${state.page}`;
  els.prevPageButton.disabled = state.page <= 1;
  els.nextPageButton.disabled = state.page * state.pageSize >= state.total;
}

function renderDocumentPreview() {
  if (!state.selectedRow) {
    els.documentTitle.textContent = 'No document';
    els.documentPreview.textContent = '{}';
    return;
  }
  els.documentTitle.textContent = cellText(state.selectedRow.document._id);
  els.documentPreview.textContent = JSON.stringify(state.selectedRow.document, null, 2);
}

async function loadHistory() {
  const data = await api('/api/history');
  state.history = data.history;
  if (state.history.length) {
    const existing = state.selectedHistory && state.history.find((item) => item.id === state.selectedHistory.id);
    state.selectedHistory = existing || state.history[0];
  } else {
    state.selectedHistory = null;
  }
  renderHistory();
}

async function loadSchema() {
  if (!state.db || !state.collection) return;
  const data = await api(
    `/api/${encodeURIComponent(state.db)}/${encodeURIComponent(state.collection)}/schema`,
    {
      method: 'POST',
      body: JSON.stringify({ query: jsonText(els.queryInput), sampleSize: 100 }),
    }
  );
  state.schemaFields = data.fields;
  renderSchemaOptions();
}

async function loadCollections() {
  if (!state.db) return;
  const data = await api(`/api/${encodeURIComponent(state.db)}/collections`);
  state.collections = data.collections;
  state.collection = data.collections[0] || '';
  state.page = 1;
  state.selectedRow = null;
  state.schemaFields = [];
  renderCollections();
  renderSelection();
  renderDocumentPreview();
  if (state.collection) await runQuery();
}

async function runQuery() {
  if (!state.db || !state.collection) return;

  const body = {
    query: jsonText(els.queryInput),
    projection: jsonText(els.projectionInput),
    sort: jsonText(els.sortInput),
    page: state.page,
    pageSize: state.pageSize,
  };

  const data = await api(
    `/api/${encodeURIComponent(state.db)}/${encodeURIComponent(state.collection)}/query`,
    { method: 'POST', body: JSON.stringify(body) }
  );
  state.rows = data.rows;
  state.total = data.total;
  state.selectedRow = null;
  renderResults();
  renderDocumentPreview();
  renderSelection();
  await loadSchema();
  await loadHistory();
}

async function exportCsv() {
  if (!state.db || !state.collection) return;
  const limit = Math.min(state.exportMaxLimit, Math.max(1, Number(els.exportLimitInput.value || state.exportDefaultLimit)));
  els.exportLimitInput.value = String(limit);
  const response = await fetch(
    `/api/${encodeURIComponent(state.db)}/${encodeURIComponent(state.collection)}/export.csv`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: jsonText(els.queryInput),
        projection: jsonText(els.projectionInput),
        sort: jsonText(els.sortInput),
        limit,
      }),
    }
  );

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || 'Export failed.');
  }

  const blob = await response.blob();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `${state.db}.${state.collection}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(link.href);
  await loadHistory();
}

async function importCsv() {
  const file = els.csvFileInput.files[0];
  if (!file) throw new Error('Choose a CSV file first.');
  const keyColumns = els.upsertKeysInput.value
    .split(',')
    .map((key) => key.trim())
    .filter(Boolean);
  if (!keyColumns.length) throw new Error('Enter at least one upsert key column.');

  const csvText = await file.text();
  const result = await api(
    `/api/${encodeURIComponent(state.db)}/${encodeURIComponent(state.collection)}/import-csv`,
    {
      method: 'POST',
      body: JSON.stringify({ csvText, keyColumns }),
    }
  );
  showToast(
    `Imported ${result.rowCount} rows. Upserted ${result.upsertedCount}, modified ${result.modifiedCount}, skipped ${result.skipped.length}.`,
    Boolean(result.skipped.length)
  );
  await runQuery();
}

async function updateSelected(event) {
  event.preventDefault();
  if (!state.selectedRow) return;
  const fieldPath = els.fieldPathInput.value.trim();
  const value = els.valueInput.value;
  if (!fieldPath) {
    showToast('Field path is required.', true);
    return;
  }
  if (els.valueIsJsonInput.checked) JSON.parse(value);

  const result = await api(
    `/api/${encodeURIComponent(state.db)}/${encodeURIComponent(state.collection)}/update-one`,
    {
      method: 'POST',
      body: JSON.stringify({
        id: state.selectedRow.id,
        fieldPath,
        value,
        valueIsJson: els.valueIsJsonInput.checked,
      }),
    }
  );
  showToast(`Updated ${result.modifiedCount} document.`);
  await runQuery();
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

function copyCurrentValue() {
  if (!state.selectedRow) return;
  const fieldPath = els.fieldPathInput.value.trim();
  const value = getByPath(state.selectedRow.document, fieldPath);
  if (value === undefined) {
    showToast('No current value found for that field path.', true);
    return;
  }
  els.valueInput.value = JSON.stringify(value, null, 2);
  els.valueIsJsonInput.checked = true;
}

function currentQueryToken() {
  const cursor = els.queryInput.selectionStart;
  const before = els.queryInput.value.slice(0, cursor);
  const quoteMatch = before.match(/"([^"]*)$/);
  if (quoteMatch) {
    const start = cursor - quoteMatch[1].length;
    return { prefix: quoteMatch[1], start, quoteStart: start - 1, mode: 'quoted' };
  }
  const bareMatch = before.match(/([A-Za-z0-9_.$]*)$/);
  return { prefix: bareMatch ? bareMatch[1] : '', start: cursor - (bareMatch ? bareMatch[1].length : 0), mode: 'bare' };
}

function showQuerySuggestions() {
  const token = currentQueryToken();
  if (token.prefix.length < 1) {
    els.querySuggestions.hidden = true;
    return;
  }

  const fieldMatches = state.schemaFields
    .filter((field) => field.path.toLowerCase().includes(token.prefix.toLowerCase()))
    .slice(0, 10)
    .map((field) => ({
      label: field.path,
      type: field.type,
      insert: field.path,
      kind: 'field',
    }));
  const operatorMatches = OPERATOR_SUGGESTIONS
    .filter((operator) => operator.name.toLowerCase().includes(token.prefix.toLowerCase()))
    .slice(0, 10)
    .map((operator) => ({
      label: operator.name,
      type: operator.type,
      insert: operator.snippet,
      kind: 'operator',
    }));
  const matches = [...operatorMatches, ...fieldMatches].slice(0, 14);
  if (!matches.length) {
    els.querySuggestions.hidden = true;
    return;
  }

  const rect = els.queryInput.getBoundingClientRect();
  els.querySuggestions.style.left = `${rect.left}px`;
  els.querySuggestions.style.top = `${rect.bottom + window.scrollY + 4}px`;
  els.querySuggestions.innerHTML = '';
  matches.forEach((field) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'suggestion';
    button.innerHTML = `<code>${field.label}</code><span>${field.type}</span>`;
    button.addEventListener('mousedown', (event) => {
      event.preventDefault();
      insertQuerySuggestion(field, token);
    });
    els.querySuggestions.appendChild(button);
  });
  els.querySuggestions.hidden = false;
}

function insertQuerySuggestion(suggestion, token) {
  const input = els.queryInput;
  const end = input.selectionStart;
  let insertText = suggestion.insert;
  let start = token.start;
  if (suggestion.kind === 'field' && token.mode === 'bare') {
    insertText = `"${suggestion.insert}": `;
  } else if (suggestion.kind === 'operator' && token.mode === 'quoted') {
    start = token.quoteStart;
  }
  input.value = input.value.slice(0, start) + insertText + input.value.slice(end);
  const cursor = start + insertText.length;
  input.focus();
  input.setSelectionRange(cursor, cursor);
  els.querySuggestions.hidden = true;
}

async function boot() {
  try {
    renderHistory();
    const health = await api('/api/health');
    els.connectionStatus.textContent = `MongoDB ${health.version}`;
    els.connectionStatus.className = 'status ok';
    state.exportDefaultLimit = Number(health.exportDefaultLimit || 1000);
    state.exportMaxLimit = Number(health.exportMaxLimit || 10000);
    els.exportLimitInput.value = String(state.exportDefaultLimit);
    els.exportLimitInput.max = String(state.exportMaxLimit);
    els.exportLimitHint.textContent = `Server max: ${state.exportMaxLimit.toLocaleString()} rows`;

    const data = await api('/api/databases');
    renderDatabases(data.databases);
    if (!data.databases.length) {
      showToast('No user databases found.', true);
      return;
    }
    await loadCollections();
  } catch (error) {
    els.connectionStatus.textContent = 'Connection failed';
    els.connectionStatus.className = 'status error';
    showToast(error.message, true);
  }
}

els.databaseSelect.addEventListener('change', async () => {
  try {
    state.db = els.databaseSelect.value;
    await loadCollections();
  } catch (error) {
    showToast(error.message, true);
  }
});

els.runQueryButton.addEventListener('click', async () => {
  try {
    state.page = 1;
    await runQuery();
  } catch (error) {
    showToast(error.message, true);
  }
});

els.exportButton.addEventListener('click', async () => {
  try {
    await exportCsv();
  } catch (error) {
    showToast(error.message, true);
  }
});

els.importCsvButton.addEventListener('click', async () => {
  try {
    await importCsv();
  } catch (error) {
    showToast(error.message, true);
  }
});

els.openHistoryButton.addEventListener('click', async () => {
  try {
    await openHistoryModal();
  } catch (error) {
    showToast(error.message, true);
  }
});

els.closeHistoryButton.addEventListener('click', closeHistoryModal);
els.historyModal.addEventListener('click', (event) => {
  if (event.target === els.historyModal) closeHistoryModal();
});

els.prevPageButton.addEventListener('click', async () => {
  try {
    state.page = Math.max(1, state.page - 1);
    await runQuery();
  } catch (error) {
    showToast(error.message, true);
  }
});

els.nextPageButton.addEventListener('click', async () => {
  try {
    state.page += 1;
    await runQuery();
  } catch (error) {
    showToast(error.message, true);
  }
});

els.pageSizeSelect.addEventListener('change', async () => {
  try {
    state.pageSize = Number(els.pageSizeSelect.value);
    state.page = 1;
    await runQuery();
  } catch (error) {
    showToast(error.message, true);
  }
});

els.updateForm.addEventListener('submit', async (event) => {
  try {
    await updateSelected(event);
  } catch (error) {
    showToast(error.message, true);
  }
});

els.fieldPathInput.addEventListener('input', renderSelection);
els.copyCurrentValueButton.addEventListener('click', copyCurrentValue);
els.queryInput.addEventListener('input', showQuerySuggestions);
els.queryInput.addEventListener('keyup', showQuerySuggestions);
els.queryInput.addEventListener('click', showQuerySuggestions);
document.addEventListener('click', (event) => {
  if (event.target !== els.queryInput && !els.querySuggestions.contains(event.target)) {
    els.querySuggestions.hidden = true;
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !els.historyModal.hidden) {
    closeHistoryModal();
  }
});

renderSelection();
renderResults();
renderDocumentPreview();
if (window.createDbStatusManager) {
  window.createDbStatusManager({
    getState: () => state,
    showToast,
    api,
  });
}
if (window.createBackupManager) {
  window.createBackupManager({
    getState: () => state,
    showToast,
    api,
  });
}
boot();
