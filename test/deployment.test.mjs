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
      source: '/api/:path*',
      destination: 'https://dmch-feedback-app-api.onrender.com/api/:path*'
    },
    {
      source: '/webhooks/:path*',
      destination: 'https://dmch-feedback-app-api.onrender.com/webhooks/:path*'
    }
  ]);
  assert.deepEqual(frontendConfig.rewrites, config.rewrites);
  const headers = config.headers[0].headers;
  assert.match(headers.find(({ key }) => key === 'Content-Security-Policy').value, /connect-src 'self'/);
  assert.equal(headers.find(({ key }) => key === 'X-Frame-Options').value, 'DENY');
});

test('Render blueprint configures the Node API, health check, and required runtime secrets', () => {
  const config = fs.readFileSync(path.join(root, 'render.yaml'), 'utf8');

  assert.match(config, /name: dmch-feedback-app-api/);
  assert.match(config, /startCommand: npm start/);
  assert.match(config, /healthCheckPath: \/api\/health/);
  assert.match(config, /dmch-feedback-app-api\.onrender\.com/);
  assert.match(config, /key: FRONTEND_ORIGIN\s+value: https:\/\/dmch-feedbackform\.vercel\.app/);
  assert.match(config, /key: NEON_DATABASE_URL\s+sync: false/);
  assert.match(config, /key: BETTER_AUTH_SECRET\s+sync: false/);
  assert.match(config, /key: DMC_DEVICE_HASH_SECRET\s+sync: false/);
  assert.match(config, /key: ALERTS_DRY_RUN\s+value: "true"/);
});

test('previous deployment entrypoints are removed', () => {
  const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(packageJson.scripts.deploy, undefined);
  assert.equal(packageJson.scripts['cf:dry-run'], undefined);
  assert.equal(fs.existsSync(path.join(root, 'wrangler.jsonc')), false);
  assert.equal(fs.existsSync(path.join(root, 'worker', 'index.mjs')), false);
  assert.equal(fs.existsSync(path.join(root, '.github', 'workflows', 'deploy-worker.yml')), false);
});
