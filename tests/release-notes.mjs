// Unit tests for scripts/release-notes.mjs: bilingual extraction,
// nested-bullet preservation, changelog attribution, and latest.json patching.
// `node tests/release-notes.mjs`
import assert from 'node:assert/strict';
import {
  buildGithubReleaseBody,
  extractUpdaterNotes,
  patchLatestJson,
  PLACEHOLDER_RELEASE_BODY,
} from '../scripts/release-notes.mjs';

const bilingualWithNested = [
  "## What's new in Messa v26.12.2",
  '',
  '### Keyboard navigation',
  '- **Shortcuts:** Press `Ctrl+/` anytime.',
  '  - Rebind or reset individual shortcuts.',
  '- **Focus:** Auto-refocus message box.',
  '',
  '---',
  '',
  '## Có gì mới trong Messa v26.12.2',
  '',
  '### Điều hướng bàn phím',
  '- **Phím tắt:** Nhấn `Ctrl+/` bất cứ lúc nào.',
  '  - Đổi hoặc đặt lại từng phím tắt.',
  '- **Ô nhập tin:** Tự động đưa con trỏ vào ô nhập tin.',
].join('\n');

// 1. extractUpdaterNotes strips redundant top banners while preserving headings, nested bullets, and bilingual split
{
  const out = extractUpdaterNotes(bilingualWithNested);
  assert.ok(!out.includes("What's new in Messa"), 'EN banner should be stripped');
  assert.ok(!out.includes('Có gì mới trong Messa'), 'VI banner should be stripped');
  assert.ok(out.includes('### Keyboard navigation'), 'EN subheading should be preserved');
  assert.ok(out.includes('  - Rebind or reset individual shortcuts.'), 'EN nested bullet indentation preserved');
  assert.ok(out.includes('\n\n---\n\n'), 'bilingual separator preserved');
  assert.ok(out.includes('### Điều hướng bàn phím'), 'VI subheading should be preserved');
  assert.ok(out.includes('  - Đổi hoặc đặt lại từng phím tắt.'), 'VI nested bullet indentation preserved');
}

// 2. extractUpdaterNotes drops any 3rd+ `---` GitHub-only changelog section (LF and CRLF)
{
  const withChangelog = `${bilingualWithNested}\r\n\r\n---\r\n\r\n### Changelog\r\n- Fix (#35) — @miles2542\r\n`;
  const out = extractUpdaterNotes(withChangelog);
  assert.ok(!out.includes('### Changelog'), 'trailing changelog must be stripped from updater notes');
  assert.ok(!out.includes('#35'), 'PR attribution must not leak into in-app updater notes');
  assert.equal(out.split('\n---\n').length, 2, 'exactly one bilingual separator should remain');
}

// 3. extractUpdaterNotes handles GitHub auto-generated English-only notes cleanly
{
  const auto = [
    "## What's Changed",
    '### New Features',
    '* Keyboard shortcuts by @miles2542 in https://example.invalid/pull/35',
    '',
    '**Full Changelog**: https://example.invalid/compare/v26.12.1...v26.12.2',
  ].join('\n');
  const out = extractUpdaterNotes(auto);
  assert.ok(out.includes('### New Features'));
  assert.ok(!out.includes('Full Changelog'));
}

// 4. buildGithubReleaseBody appends PR/contributor attribution cleanly and avoids duplicates
{
  const generated = [
    "## What's Changed",
    '* feat(keyboard): shortcuts by @miles2542 in https://example.invalid/pull/35',
    '',
    '**Full Changelog**: https://example.invalid/compare/v26.12.1...v26.12.2',
  ].join('\n');
  const combined = buildGithubReleaseBody(bilingualWithNested, generated);
  assert.ok(combined.includes('\n\n---\n\n### Changelog\n\n* feat(keyboard): shortcuts by @miles2542'));
  assert.ok(combined.includes('**Full Changelog**:'));
  // Calling again should not duplicate the changelog section
  assert.equal(buildGithubReleaseBody(combined, generated), combined);
  // extractUpdaterNotes on the combined GitHub body still recovers clean EN --- VI only
  const roundTripped = extractUpdaterNotes(combined);
  assert.ok(!roundTripped.includes('### Changelog'));
  assert.ok(!roundTripped.includes('@miles2542'));
}

// 5. patchLatestJson updates notes while preserving signatures and validating inputs
{
  const sampleManifest = JSON.stringify({
    version: '26.12.2',
    notes: PLACEHOLDER_RELEASE_BODY,
    pub_date: '2026-12-23T18:12:56.970Z',
    platforms: {
      'windows-x86_64': {
        signature: 'VALID_MINISIGN_SIGNATURE',
        url: 'https://example.invalid/Messa.msi',
      },
      'windows-x86_64-nsis': {
        signature: 'VALID_NSIS_SIGNATURE',
        url: 'https://example.invalid/Messa-setup.exe',
      },
    },
  });

  const updaterNotes = extractUpdaterNotes(bilingualWithNested);
  const patched = JSON.parse(patchLatestJson(sampleManifest, updaterNotes, 'v26.12.2'));
  assert.equal(patched.version, '26.12.2');
  assert.equal(patched.notes, updaterNotes);
  assert.equal(patched.platforms['windows-x86_64'].signature, 'VALID_MINISIGN_SIGNATURE');
  assert.equal(patched.platforms['windows-x86_64-nsis'].signature, 'VALID_NSIS_SIGNATURE');

  assert.throws(() => patchLatestJson(sampleManifest, PLACEHOLDER_RELEASE_BODY, 'v26.12.2'), /placeholder/);
  assert.throws(() => patchLatestJson(sampleManifest, '   ', 'v26.12.2'), /empty/);
  assert.throws(() => patchLatestJson(sampleManifest, updaterNotes, 'v99.0.0'), /version mismatch/);
  assert.throws(
    () => patchLatestJson(JSON.stringify({ version: '26.12.2', platforms: {} }), updaterNotes, 'v26.12.2'),
    /missing a signed/,
  );
}

console.log('PASS release-notes');
