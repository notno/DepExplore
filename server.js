#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const express = require('express');

const PORT = process.env.PORT || 4173;
const DATA_DIR = path.join(__dirname, 'data');
const MODULES_FILE = path.join(DATA_DIR, 'modules.json');

const app = express();

app.use(express.static(path.join(__dirname, 'public'), {
  extensions: ['html'],
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
  },
}));

app.get('/api/modules', (_req, res) => {
  if (!fs.existsSync(MODULES_FILE)) {
    return res.status(503).json({
      error: 'modules.json missing — run `npm run build` first.',
    });
  }
  res.type('application/json').send(fs.readFileSync(MODULES_FILE));
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, hasModules: fs.existsSync(MODULES_FILE) });
});

app.listen(PORT, () => {
  console.log(`DepExplore listening at http://localhost:${PORT}`);
  if (!fs.existsSync(MODULES_FILE)) {
    console.log('  (data/modules.json not found — run `npm run build`)');
  }
});
