import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.join(import.meta.dirname, '..');

test('Vercel publishes the frontend and proxies backend routes to Render', () => {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
  const frontendConfig = JSON.parse(fs.readFileSync(path.join(root, 'frontend', 'vercel.json'), 'utf8'));

  assert.equal(config.outputDirectory, 'frontend');
  assert.equal(config.buildCommand, 'npm test');
  assert.deepEqual(config.rewrites, [
    {
      source: '/admin',
      destination: '/login.html'
    },
    {
      source: '/admin/',
      destination: '/login.html'
    },
    {
      source: '/api/:path*',
      destination: 'https://dmch-feedback-app.onrender.com/api/:path*'
    },
    {
      source: '/webhooks/:path*',
      destination: 'https://dmch-feedback-app.onrender.com/webhooks/:path*'
    }
  ]);
  assert.deepEqual(frontendConfig.rewrites, config.rewrites);
  const headers = config.headers[0].headers;
  assert.match(headers.find(({ key }) => key === 'Content-Security-Policy').value, /connect-src 'self'/);
  assert.equal(headers.find(({ key }) => key === 'X-Frame-Options').value, 'DENY');
});

test('Render blueprint configures the Node API, health check, and required runtime secrets', () => {
  const config = fs.readFileSync(path.join(root, 'render.yaml'), 'utf8');

  assert.match(config, /name: dmch-feedback-app/);
  assert.match(config, /startCommand: npm start/);
  assert.match(config, /healthCheckPath: \/api\/health/);
  assert.match(config, /dmch-feedback-app\.onrender\.com/);
  assert.match(config, /key: FRONTEND_ORIGIN\s+value: https:\/\/dmch-feedbackform\.vercel\.app/);
  assert.match(config, /key: TRUSTED_ORIGINS\s+value: https:\/\/feedback\.dreammedicalcenter\.rw/);
  assert.match(config, /key: NEON_DATABASE_URL\s+sync: false/);
  assert.match(config, /key: BETTER_AUTH_SECRET\s+sync: false/);
  assert.match(config, /key: DMC_DEVICE_HASH_SECRET\s+sync: false/);
  assert.match(config, /key: ALERTS_DRY_RUN\s+value: "true"/);
});
