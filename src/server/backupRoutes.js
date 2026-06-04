const express = require('express');

function createBackupRouter(backupService) {
  const router = express.Router();

  router.get('/tools', async (req, res, next) => {
    try {
      res.json(await backupService.toolStatus());
    } catch (error) {
      next(error);
    }
  });

  router.get('/jobs', (req, res) => {
    res.json({ jobs: backupService.listJobs() });
  });

  router.get('/jobs/:id', (req, res) => {
    const job = backupService.getJob(req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    res.json({ job });
  });

  router.get('/files', (req, res) => {
    res.json({ files: backupService.listBackupFiles() });
  });

  router.post('/dump', (req, res, next) => {
    try {
      res.json({ job: backupService.startDump(req.body) });
    } catch (error) {
      next(error);
    }
  });

  router.post('/restore', (req, res, next) => {
    try {
      res.json({ job: backupService.startRestore(req.body) });
    } catch (error) {
      next(error);
    }
  });

  return router;
}

module.exports = { createBackupRouter };
