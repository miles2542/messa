#!/usr/bin/env node
// Release-notes formatter and `latest.json` synchronizer for Messa.
//
// Keeps GitHub Releases (human-written bilingual notes + PR/contributor changelog)
// and Tauri's signed `latest.json` updater feed (clean bilingual in-app notes)
// synchronized without manual JSON edits.
//
// Usage:
//   node scripts/release-notes.mjs sync-latest --tag <vX.Y.Z> [--release-id <id>] [--repo <owner/name>] [--body-file <path>] [--dry-run]
//   node scripts/release-notes.mjs publish --tag <vX.Y.Z> --notes-file <path> [--repo <owner/name>] [--prev-tag <vX.Y.Z>] [--publish] [--dry-run]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const PLACEHOLDER_RELEASE_BODY = 'See the assets below to download Messa for Windows.';

export function normalizeLineEndings(text) {
  return String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function splitSectionsOnRule(markdown) {
  const normalized = normalizeLineEndings(markdown);
  const lines = normalized.split('\n');
  const sections = [];
  let current = [];
  for (const line of lines) {
    if (line.trim() === '---') {
      sections.push(current.join('\n').trim());
      current = [];
    } else {
      current.push(line);
    }
  }
  sections.push(current.join('\n').trim());
  return sections;
}

function cleanLanguageSection(section) {
  const lines = normalizeLineEndings(section).split('\n');
  const out = [];
  for (const line of lines) {
    const trimmed = line.trim();
    // Skip redundant banner headings that duplicate the Settings card title.
    if (/^#{1,2}\s+(what's new|có gì mới)\b/i.test(trimmed)) continue;
    // Strip GitHub's trailing full-changelog URL if notes came directly from generate-notes.
    if (/^\*\*Full Changelog\*\*:/i.test(trimmed)) continue;
    out.push(line);
  }
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Extracts clean in-app updater notes for `latest.json` from a GitHub Release body:
 * - Preserves English and Vietnamese sections separated by `---`.
 * - Drops any 3rd+ `---` segment (e.g., GitHub-only `### Changelog` with PR/contributor links).
 * - Strips redundant `## What's new...` / `## Có gì mới...` top banners while keeping `###` headings and nested bullets.
 */
export function extractUpdaterNotes(markdown) {
  const sections = splitSectionsOnRule(markdown);
  const en = cleanLanguageSection(sections[0] ?? '');
  const vi = sections.length >= 2 ? cleanLanguageSection(sections[1] ?? '') : '';
  if (en && vi) return `${en}\n\n---\n\n${vi}`;
  return en || vi;
}

/**
 * Combines curated bilingual release notes with GitHub's auto-generated PR/contributor
 * changelog block without duplicating an existing changelog section.
 */
export function buildGithubReleaseBody(notesMarkdown, generatedChangelog) {
  const base = normalizeLineEndings(notesMarkdown).trim();
  const generated = normalizeLineEndings(generatedChangelog).trim();
  if (!generated) return base;
  if (!base) return generated;

  // Don't append if the author already included a Changelog / Full Changelog section.
  if (/(^|\n)#{2,3}\s+(changelog|what's changed)\b/i.test(base) || /\*\*Full Changelog\*\*:/i.test(base)) {
    return base;
  }

  // Strip GitHub's outer "## What's Changed" header so it sits cleanly under "### Changelog".
  const cleanedGenerated = generated.replace(/^##\s+What's Changed\s*\n+/i, '').trim();
  if (!cleanedGenerated) return base;

  return `${base}\n\n---\n\n### Changelog\n\n${cleanedGenerated}`;
}

/**
 * Patches the `notes` field of a Tauri `latest.json` manifest while verifying
 * the version and signed Windows entry remain intact.
 */
export function patchLatestJson(latestJsonText, updaterNotes, expectedVersion) {
  const parsed = JSON.parse(latestJsonText);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('latest.json root must be a JSON object');
  }
  if (expectedVersion) {
    const cleanExpected = String(expectedVersion).replace(/^v/i, '');
    if (parsed.version !== cleanExpected) {
      throw new Error(`latest.json version mismatch: expected ${cleanExpected}, got ${parsed.version}`);
    }
  }
  const winEntry = parsed.platforms?.['windows-x86_64'];
  if (!winEntry || typeof winEntry.signature !== 'string' || !winEntry.signature.trim() || !winEntry.url) {
    throw new Error('latest.json is missing a signed windows-x86_64 updater entry');
  }
  const cleanNotes = normalizeLineEndings(updaterNotes).trim();
  if (!cleanNotes || cleanNotes === PLACEHOLDER_RELEASE_BODY) {
    throw new Error('Refusing to write empty or placeholder notes into latest.json');
  }
  parsed.notes = cleanNotes;
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {
    command,
    tag: '',
    repo: process.env.GITHUB_REPOSITORY || 'miles2542/messa',
    releaseId: '',
    bodyFile: '',
    notesFile: '',
    prevTag: '',
    publish: false,
    dryRun: false,
  };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--tag') opts.tag = rest[++i] ?? '';
    else if (arg === '--repo') opts.repo = rest[++i] ?? '';
    else if (arg === '--release-id') opts.releaseId = rest[++i] ?? '';
    else if (arg === '--body-file') opts.bodyFile = rest[++i] ?? '';
    else if (arg === '--notes-file') opts.notesFile = rest[++i] ?? '';
    else if (arg === '--prev-tag') opts.prevTag = rest[++i] ?? '';
    else if (arg === '--publish') opts.publish = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '-h' || arg === '--help') opts.command = 'help';
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

function runGh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function fetchRelease(repo, tag, releaseId) {
  if (releaseId) {
    const raw = runGh(['api', `repos/${repo}/releases/${releaseId}`]);
    return JSON.parse(raw);
  }
  const raw = runGh(['api', `repos/${repo}/releases`]);
  const list = JSON.parse(raw);
  const found = list.find((r) => r.tag_name === tag);
  if (!found) throw new Error(`Release not found for tag ${tag} in ${repo}`);
  return found;
}

function downloadLatestJson(repo, release) {
  const asset = (release.assets ?? []).find((a) => a.name === 'latest.json');
  if (!asset) throw new Error(`No latest.json asset found on release ${release.tag_name}`);
  return runGh(['api', '-H', 'Accept: application/octet-stream', `repos/${repo}/releases/assets/${asset.id}`]);
}

function uploadLatestJson(repo, tag, content) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'messa-latest-'));
  const latestPath = path.join(tmpDir, 'latest.json');
  try {
    fs.writeFileSync(latestPath, content, 'utf8');
    runGh(['release', 'upload', tag, latestPath, '--clobber', '--repo', repo]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function generateGithubNotes(repo, tag, prevTag) {
  const args = ['api', `repos/${repo}/releases/generate-notes`, '-f', `tag_name=${tag}`];
  if (prevTag) args.push('-f', `previous_tag_name=${prevTag}`);
  const raw = runGh(args);
  return JSON.parse(raw).body || '';
}

function cmdSyncLatest(opts) {
  if (!opts.tag) throw new Error('--tag is required for sync-latest');
  const release = fetchRelease(opts.repo, opts.tag, opts.releaseId);
  const rawBody = opts.bodyFile ? fs.readFileSync(opts.bodyFile, 'utf8') : release.body || '';
  const updaterNotes = extractUpdaterNotes(rawBody);
  const latestText = downloadLatestJson(opts.repo, release);
  const patched = patchLatestJson(latestText, updaterNotes, opts.tag);
  if (opts.dryRun) {
    process.stdout.write(patched);
    return;
  }
  uploadLatestJson(opts.repo, opts.tag, patched);
  process.stderr.write(`Synced latest.json notes for ${opts.tag} (${updaterNotes.split('\n').length} lines)\n`);
}

function cmdPublish(opts) {
  if (!opts.tag) throw new Error('--tag is required for publish');
  if (!opts.notesFile) throw new Error('--notes-file is required for publish');
  const rawNotes = fs.readFileSync(opts.notesFile, 'utf8');
  const generated = generateGithubNotes(opts.repo, opts.tag, opts.prevTag);
  const githubBody = buildGithubReleaseBody(rawNotes, generated);
  const updaterNotes = extractUpdaterNotes(rawNotes);
  const release = fetchRelease(opts.repo, opts.tag, opts.releaseId);
  const latestText = downloadLatestJson(opts.repo, release);
  const patchedLatest = patchLatestJson(latestText, updaterNotes, opts.tag);

  if (opts.dryRun) {
    process.stdout.write('=== GITHUB BODY ===\n');
    process.stdout.write(`${githubBody}\n`);
    process.stdout.write('=== UPDATER NOTES ===\n');
    process.stdout.write(`${updaterNotes}\n`);
    return;
  }

  uploadLatestJson(opts.repo, opts.tag, patchedLatest);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'messa-notes-'));
  const notesPath = path.join(tmpDir, 'notes.md');
  try {
    fs.writeFileSync(notesPath, `${githubBody}\n`, 'utf8');
    const editArgs = [
      'release',
      'edit',
      opts.tag,
      '--repo',
      opts.repo,
      '--title',
      `Messa ${opts.tag}`,
      '--notes-file',
      notesPath,
    ];
    if (opts.publish) editArgs.push('--draft=false', '--latest');
    runGh(editArgs);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  process.stderr.write(
    `${opts.publish ? 'Published' : 'Updated draft'} Messa ${opts.tag} with PR/contributor changelog and synced latest.json\n`,
  );
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.command || opts.command === 'help') {
    process.stdout.write(
      [
        'Usage:',
        '  node scripts/release-notes.mjs sync-latest --tag <vX.Y.Z> [--release-id <id>] [--repo <owner/name>] [--body-file <path>] [--dry-run]',
        '  node scripts/release-notes.mjs publish --tag <vX.Y.Z> --notes-file <path> [--repo <owner/name>] [--prev-tag <vX.Y.Z>] [--publish] [--dry-run]',
        '',
      ].join('\n'),
    );
    return;
  }
  if (opts.command === 'sync-latest') cmdSyncLatest(opts);
  else if (opts.command === 'publish') cmdPublish(opts);
  else throw new Error(`Unknown command: ${opts.command}`);
}

const isDirectRun = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isDirectRun) {
  try {
    main();
  } catch (err) {
    process.stderr.write(`${err?.message || err}\n`);
    process.exit(1);
  }
}
