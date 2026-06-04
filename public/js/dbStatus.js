(function () {
  function createDbStatusManager({ getState, showToast, api }) {
    const els = {
      openButton: document.querySelector('#openDbStatusButton'),
      closeButton: document.querySelector('#closeDbStatusButton'),
      refreshButton: document.querySelector('#refreshDbStatusButton'),
      modal: document.querySelector('#dbStatusModal'),
      summary: document.querySelector('#dbStatusSummary'),
      table: document.querySelector('#dbStatusCollectionsTable'),
      raw: document.querySelector('#dbStatusRaw'),
      title: document.querySelector('#dbStatusModalTitle'),
    };

    async function open() {
      const appState = getState();
      if (!appState.db) throw new Error('Select a database first.');
      els.modal.hidden = false;
      els.closeButton.focus();
      await loadStats();
    }

    function close() {
      els.modal.hidden = true;
      els.openButton.focus();
    }

    async function loadStats() {
      const appState = getState();
      if (!appState.db) throw new Error('Select a database first.');
      els.title.textContent = `${appState.db} storage estimate`;
      els.summary.innerHTML = '<div class="stat-card"><strong>Loading</strong><span>Reading dbStats and collStats</span></div>';
      const data = await api(`/api/${encodeURIComponent(appState.db)}/stats`);
      renderSummary(data);
      renderCollections(data.collections);
      els.raw.textContent = JSON.stringify(data.raw, null, 2);
    }

    function renderSummary(data) {
      const stats = data.stats;
      const items = [
        ['Total storage + indexes', formatBytes(stats.totalSize)],
        ['Data size', formatBytes(stats.dataSize)],
        ['Storage size', formatBytes(stats.storageSize)],
        ['Index size', formatBytes(stats.indexSize)],
        ['File size', formatBytes(stats.fileSize)],
        ['Objects', formatNumber(stats.objects)],
        ['Collections', formatNumber(stats.collections)],
      ];
      els.summary.innerHTML = '';
      items.forEach(([label, value]) => {
        const card = document.createElement('div');
        card.className = 'stat-card';
        card.innerHTML = `<strong>${value}</strong><span>${label}</span>`;
        els.summary.appendChild(card);
      });
    }

    function renderCollections(collections) {
      els.table.innerHTML = '';
      const columns = ['Collection', 'Documents', 'Data', 'Storage', 'Indexes', 'Total', 'Index Count'];
      const thead = document.createElement('thead');
      const headerRow = document.createElement('tr');
      columns.forEach((column) => {
        const th = document.createElement('th');
        th.textContent = column;
        headerRow.appendChild(th);
      });
      thead.appendChild(headerRow);
      els.table.appendChild(thead);

      const tbody = document.createElement('tbody');
      collections.forEach((collection) => {
        const tr = document.createElement('tr');
        const values = collection.error
          ? [collection.name, collection.error, '', '', '', '', '']
          : [
              collection.name,
              formatNumber(collection.count),
              formatBytes(collection.size),
              formatBytes(collection.storageSize),
              formatBytes(collection.totalIndexSize),
              formatBytes(collection.totalSize),
              formatNumber(collection.nindexes),
            ];
        values.forEach((value) => {
          const td = document.createElement('td');
          td.textContent = value;
          td.title = value;
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
      els.table.appendChild(tbody);
    }

    function formatBytes(value) {
      const bytes = Number(value || 0);
      if (bytes < 1024) return `${bytes} B`;
      const units = ['KB', 'MB', 'GB', 'TB'];
      let size = bytes / 1024;
      let unitIndex = 0;
      while (size >= 1024 && unitIndex < units.length - 1) {
        size /= 1024;
        unitIndex += 1;
      }
      return `${size.toFixed(size >= 10 ? 1 : 2)} ${units[unitIndex]}`;
    }

    function formatNumber(value) {
      return Number(value || 0).toLocaleString();
    }

    els.openButton.addEventListener('click', () => {
      open().catch((error) => showToast(error.message, true));
    });
    els.closeButton.addEventListener('click', close);
    els.refreshButton.addEventListener('click', () => {
      loadStats().catch((error) => showToast(error.message, true));
    });
    els.modal.addEventListener('click', (event) => {
      if (event.target === els.modal) close();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !els.modal.hidden) close();
    });
  }

  window.createDbStatusManager = createDbStatusManager;
})();
