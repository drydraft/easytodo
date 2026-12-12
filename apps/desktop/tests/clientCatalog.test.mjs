import assert from 'node:assert/strict';
import test from 'node:test';
import { clientCatalog } from '../src/views/clientCatalog.ts';
import { clientGuide } from '../src/views/clientGuides.ts';

const product = (name, category, detected = true) => ({ name, category, detected });
const codex = {
  id: 'codex', name: 'Codex', installed: true, status: 'pending', connected: false,
  products: [product('Codex 桌面版', 'desktop'), product('Codex CLI', 'cli')],
};
const antigravity = {
  id: 'antigravity', name: 'Antigravity', installed: true, status: 'connected', connected: true,
  products: [product('Antigravity 桌面版', 'desktop'), product('Antigravity IDE', 'ide', false)],
};
const t3 = {
  id: 't3code', name: 'T3 Code', installed: true, status: 'manual', connected: false,
  products: [product('T3 Code', 'orchestrator')],
};

test('shared products have one switch, distinct category names and guide steps', () => {
  const catalog = (category) => clientCatalog([codex, antigravity, t3], category, '');
  const all = catalog('all');
  assert.deepEqual(all.counts, { all: 3, desktop: 2, cli: 1, ide: 0, extension: 0, orchestrator: 1 });
  assert.deepEqual(all.batch.map((c) => c.id), ['codex']);
  assert.equal(catalog('desktop').ready[0].name, 'Codex 桌面版');
  assert.equal(catalog('cli').ready[0].guideKey, 'codex:cli');
  assert.match(clientGuide(codex, 'cli').verify, /codex mcp list/);
  assert.match(clientGuide(codex, 'desktop').verify, /桌面版/);
  assert.equal(catalog('desktop').manual.length, 0);
  assert.equal(catalog('orchestrator').manual[0].id, 't3code');
  assert.equal(catalog('orchestrator').batch.length, 0);
});

test('search and category both apply to missing products and never imply an IDE install', () => {
  const ide = clientCatalog([antigravity, codex], 'ide', 'Antigravity');
  assert.equal(ide.connected.length, 0);
  assert.equal(ide.missing[0].name, 'Antigravity IDE');
  assert.equal(ide.missing[0].guideKey, 'antigravity:ide');
  assert.equal(clientCatalog([antigravity], 'desktop', 'Antigravity IDE').missing.length, 0);
  assert.equal(clientCatalog([t3], 'all', 't3 code').manual.length, 1);
});

test('shared directory alone stays unclassified', () => {
  const profile = { ...codex, products: codex.products.map((p) => ({ ...p, detected: false })) };
  const all = clientCatalog([profile], 'all', 'codex');
  assert.equal(all.ready[0].name, 'Codex');
  assert.equal(all.counts.cli + all.counts.desktop, 0);
  assert.equal(clientCatalog([profile], 'all', 'codex cli').batch.length, 0);
  assert.equal(clientCatalog([profile], 'desktop', '').ready.length, 0);
});

test('batch excludes hidden, manual, connected and invalid configurations', () => {
  const claude = { ...codex, id: 'claude', name: 'Claude Code', products: [product('Claude Code', 'cli')] };
  const invalid = { ...claude, id: 'broken', status: 'error' };
  const clients = [codex, claude, invalid, antigravity, t3];
  const batch = (category, query) => clientCatalog(clients, category, query).batch.map((c) => c.id);
  assert.deepEqual(batch('all', ''), ['codex', 'claude']);
  assert.deepEqual(batch('desktop', ''), ['codex']);
  assert.deepEqual(batch('cli', 'Claude'), ['claude']);
  assert.deepEqual(batch('cli', 'codex desktop'), []);
});
