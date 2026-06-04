(function () {
  function createBackupManager({ getState, showToast, api }) {
    const state = {
      activeTab: 'dump',
      jobs: [],
      selectedJob: null,
      pollTimer: null,
    };

    const els = {
      openButton: document.querySelector('#openBackupButton'),
      closeButton: document.querySelector('#closeBackupButton'),
      modal: document.querySelector('#backupModal'),
      toolStatus: document.querySelector('#backupToolStatus'),
      dumpTab: document.querySelector('#backupDumpTab'),
      restoreTab: document.querySelector('#backupRestoreTab'),
      dumpForm: document.querySelector('#dumpForm'),
      restoreForm: document.querySelector('#restoreForm'),
      dumpDbInput: document.querySelector('#dumpDbInput'),
      dumpCollectionsInput: document.querySelector('#dumpCollectionsInput'),
      restoreDbInput: document.querySelector('#restoreDbInput'),
      restorePathInput: document.querySelector('#restorePathInput'),
      restoreCollectionsInput: document.querySelector('#restoreCollectionsInput'),
      restoreDropInput: document.querySelector('#restoreDropInput'),
      backupFileOptions: document.querySelector('#backupFileOptions'),
      jobsList: document.querySelector('#backupJobsList'),
      jobTitle: document.querySelector('#backupJobTitle'),
      jobLogs: document.querySelector('#backupJobLogs'),
    };

    async function open() {
      const appState = getState();
      els.dumpDbInput.value = appState.db || '';
      els.restoreDbInput.value = appState.db || '';
      if (appState.collection) {
        els.dumpCollectionsInput.placeholder = `blank for all, or ${appState.collection}`;
        els.restoreCollectionsInput.placeholder = `blank for all, or ${appState.collection}`;
      }
      els.modal.hidden = false;
      els.closeButton.focus();
      await Promise.all([loadTools(), loadFiles(), loadJobs()]);
      startPolling();
    }

    function close() {
      els.modal.hidden = true;
      stopPolling();
      els.openButton.focus();
    }

    async function loadTools() {
      const status = await api('/api/backup/tools');
      const dump = status.mongodump.available ? 'mongodump ready' : 'mongodump missing';
      const restore = status.mongorestore.available ? 'mongorestore ready' : 'mongorestore missing';
      els.toolStatus.textContent = `${status.mode} mode · ${dump} · ${restore} · ${status.backupRoot}`;
      els.toolStatus.classList.toggle('error', !status.mongodump.available || !status.mongorestore.available);
    }

    async function loadFiles() {
      const data = await api('/api/backup/files');
      els.backupFileOptions.innerHTML = '';
      data.files.forEach((file) => {
        const option = document.createElement('option');
        option.value = file.path;
        option.label = file.name;
        els.backupFileOptions.appendChild(option);
      });
      if (!els.restorePathInput.value && data.files[0]) els.restorePathInput.value = data.files[0].path;
      if (!data.files.length) {
        els.restorePathInput.placeholder = 'remote path such as /tmp/mongodb-gui-backups/2026-..._dbname';
      }
    }

    async function loadJobs() {
      const data = await api('/api/backup/jobs');
      state.jobs = data.jobs;
      if (state.selectedJob) {
        state.selectedJob = state.jobs.find((job) => job.id === state.selectedJob.id) || state.jobs[0] || null;
      } else {
        state.selectedJob = state.jobs[0] || null;
      }
      renderJobs();
    }

    async function refreshSelectedJob() {
      if (!state.selectedJob) {
        await loadJobs();
        return;
      }
      const data = await api(`/api/backup/jobs/${state.selectedJob.id}`);
      state.selectedJob = data.job;
      const index = state.jobs.findIndex((job) => job.id === data.job.id);
      if (index >= 0) state.jobs[index] = data.job;
      renderJobs();
    }

    function renderJobs() {
      els.jobsList.innerHTML = '';
      if (!state.jobs.length) {
        const empty = document.createElement('button');
        empty.type = 'button';
        empty.disabled = true;
        empty.className = 'history-item';
        empty.innerHTML = '<strong>No jobs yet</strong><span>Dump and restore jobs appear here.</span>';
        els.jobsList.appendChild(empty);
      }

      state.jobs.forEach((job) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `history-item${state.selectedJob && state.selectedJob.id === job.id ? ' active' : ''}`;
        button.innerHTML = `<strong>${job.type} · ${job.status}</strong><span>${job.db || ''} · ${job.collections.length || 'all'} collection(s)</span>`;
        button.addEventListener('click', () => {
          state.selectedJob = job;
          renderJobs();
        });
        els.jobsList.appendChild(button);
      });

      renderSelectedJob();
    }

    function renderSelectedJob() {
      if (!state.selectedJob) {
        els.jobTitle.textContent = 'No job selected';
        els.jobLogs.textContent = 'No backup job logs yet.';
        return;
      }
      const job = state.selectedJob;
      els.jobTitle.textContent = `${job.type} #${job.id} · ${job.status}`;
      els.jobLogs.textContent = job.logs.map((entry) => `[${new Date(entry.at).toLocaleTimeString()}] ${entry.line}`).join('\n') || 'No logs yet.';
      els.jobLogs.scrollTop = els.jobLogs.scrollHeight;
    }

    function setTab(tab) {
      state.activeTab = tab;
      els.dumpForm.hidden = tab !== 'dump';
      els.restoreForm.hidden = tab !== 'restore';
      els.dumpTab.classList.toggle('active', tab === 'dump');
      els.restoreTab.classList.toggle('active', tab === 'restore');
      els.dumpTab.classList.toggle('secondary', tab !== 'dump');
      els.restoreTab.classList.toggle('secondary', tab !== 'restore');
    }

    async function startDump(event) {
      event.preventDefault();
      const job = await api('/api/backup/dump', {
        method: 'POST',
        body: JSON.stringify({
          db: els.dumpDbInput.value.trim(),
          collections: splitCollections(els.dumpCollectionsInput.value),
        }),
      });
      state.selectedJob = job.job;
      await loadJobs();
      startPolling();
      showToast(`Started dump job #${job.job.id}`);
    }

    async function startRestore(event) {
      event.preventDefault();
      if (!window.confirm('Start restore job? This can overwrite data if drop is enabled.')) return;
      const job = await api('/api/backup/restore', {
        method: 'POST',
        body: JSON.stringify({
          db: els.restoreDbInput.value.trim(),
          collections: splitCollections(els.restoreCollectionsInput.value),
          sourcePath: els.restorePathInput.value.trim(),
          drop: els.restoreDropInput.checked,
        }),
      });
      state.selectedJob = job.job;
      await loadJobs();
      startPolling();
      showToast(`Started restore job #${job.job.id}`);
    }

    function splitCollections(value) {
      return String(value || '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
    }

    function startPolling() {
      stopPolling();
      state.pollTimer = window.setInterval(async () => {
        try {
          await refreshSelectedJob();
          const hasRunningJob = state.jobs.some((job) => job.status === 'queued' || job.status === 'running');
          if (!hasRunningJob) stopPolling();
        } catch (error) {
          stopPolling();
          showToast(error.message, true);
        }
      }, 1000);
    }

    function stopPolling() {
      if (state.pollTimer) window.clearInterval(state.pollTimer);
      state.pollTimer = null;
    }

    els.openButton.addEventListener('click', () => {
      open().catch((error) => showToast(error.message, true));
    });
    els.closeButton.addEventListener('click', close);
    els.modal.addEventListener('click', (event) => {
      if (event.target === els.modal) close();
    });
    els.dumpTab.addEventListener('click', () => setTab('dump'));
    els.restoreTab.addEventListener('click', () => setTab('restore'));
    els.dumpForm.addEventListener('submit', (event) => {
      startDump(event).catch((error) => showToast(error.message, true));
    });
    els.restoreForm.addEventListener('submit', (event) => {
      startRestore(event).catch((error) => showToast(error.message, true));
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !els.modal.hidden) close();
    });

    setTab('dump');
  }

  window.createBackupManager = createBackupManager;
})();
