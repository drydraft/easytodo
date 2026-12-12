import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

const dir = new URL('../public/assets/third-party/', import.meta.url);
const manifest = new URL('../src/views/clientIcons.json', import.meta.url);

test('every bundled client logo is the recorded vendor asset', () => {
  const icons = JSON.parse(readFileSync(manifest, 'utf8'));
  assert.deepEqual(Object.values(icons).map(icon => icon.file).sort(), readdirSync(dir).sort());
  for (const [key, icon] of Object.entries(icons)) {
    assert.equal(icon.file.split('.')[0], key);
    assert.match(icon.source, /^(https:\/\/|OpenAI\.Codex_)/);
    const data = readFileSync(new URL(icon.file, dir));
    assert.equal(createHash('sha256').update(data).digest('hex'), icon.sha256, key);
    if (icon.file.endsWith('.svg')) {
      assert.doesNotMatch(data.toString(), /<script\b|<foreignObject\b|href=["']https?:/i, key);
    }
  }
});
