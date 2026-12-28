#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFixtureServer } from '../fixture/server.mjs';
import { rmDirWithRetry, runCmd } from '../lib/proc.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const RUN_PROBE = path.join(REPO_ROOT, 'tests', 'app', 'run-probe.mjs');
const SPECS_DIR = path.join(__dirname, 'specs');

function parseArgs(argv) {
  const opts = {
    concurrency: 3,
    filter: null,
    list: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--concurrency' && argv[i + 1]) {
      const n = Number(argv[i + 1]);
      if (Number.isInteger(n) && n >= 1 && n <= 6) opts.concurrency = n;
      i += 1;
    } else if (arg === '--filter') {
      if (!argv[i + 1]) {
        console.error('[e2e] missing value for --filter');
        process.exit(1);
      }
      opts.filter = argv[i + 1];
      i += 1;
    } else if (arg === '--list') {
      opts.list = true;
    }
  }
  return opts;
}

function spawnRunProbe(args) {
  return runCmd(process.execPath, [RUN_PROBE, ...args], { cwd: REPO_ROOT });
}

function buildSpecs(tempRoot) {
  return [
    {
      name: 'lightbox-shift-wheel',
      args: [
        '--probe', path.join(SPECS_DIR, 'lightbox-shift-wheel.js'),
        '--ready', 'chats',
        '--delay', '0.5',
        '--wait', '45',
        '--window-size', '1200x800',
      ],
      verify(report) {
        const r = report.result;
        if (!r || !(r.scale > 1.05)) throw new Error(`invalid scale: ${JSON.stringify(r)}`);
        if (r.tx1 === r.tx0 || r.ty1 !== r.ty0) throw new Error(`invalid pan: ${JSON.stringify(r)}`);
        if (!r.viewerClosed) throw new Error('viewer did not close');
        return `scale=${r.scale.toFixed(2)}, tx:${r.tx0.toFixed(1)}->${r.tx1.toFixed(1)}, ty:${r.ty0.toFixed(1)}->${r.ty1.toFixed(1)}`;
      },
    },
    {
      name: 'pinned-settings-reload',
      setup(profileDir) {
        const seed = JSON.stringify(
          {
            showPinnedChats: false,
            pinnedChats: {
              '10001': {
                pinned: ['200002', '200003'],
                hidden: [],
                order: ['200003', '200002', '200001'],
              },
            },
          },
          null,
          2,
        );
        // Seed root settings.json (Tauri AppDirectoriesOverride::Root).
        fs.writeFileSync(path.join(profileDir, 'settings.json'), seed, 'utf8');
        const stepsPath = path.join(tempRoot, 'pinned-settings-reload.steps.json');
        const steps = [
          {
            window: 'settings',
            script: path.join(SPECS_DIR, 'pinned-step-enable.js'),
            ready: 'settings',
            waitReload: true,
          },
          {
            window: 'main',
            script: path.join(SPECS_DIR, 'pinned-step-verify.js'),
            ready: 'chats',
          },
          {
            window: 'main',
            script: path.join(SPECS_DIR, 'pinned-step-reload.js'),
            ready: 'chats',
            waitReload: true,
          },
          {
            window: 'main',
            script: path.join(SPECS_DIR, 'pinned-step-verify.js'),
            ready: 'chats',
          },
        ];
        fs.writeFileSync(stepsPath, JSON.stringify(steps, null, 2), 'utf8');
        return stepsPath;
      },
      argsFor(stepsPath) {
        return [
          '--steps', stepsPath,
          '--ready', 'chats',
          '--observe-paint',
          '--delay', '0.5',
          '--wait', '60',
          '--window-size', '1200x800',
        ];
      },
      verify(report) {
        const steps = report.result?.steps;
        if (!Array.isArray(steps) || steps.length !== 4) {
          throw new Error(`expected 4 step results, got ${steps?.length}`);
        }
        const s0 = steps[0].result;
        const s1 = steps[1].result;
        const s3 = steps[3].result;
        if (s0?.checkedBefore !== false || s0?.checkedAfter !== true) {
          throw new Error(`settings toggle failed: ${JSON.stringify(s0)}`);
        }
        if (s1?.timeOrigin === s3?.timeOrigin) {
          throw new Error(`second reload did not produce new timeOrigin (${s1?.timeOrigin})`);
        }
        if (JSON.stringify(s1?.pinnedOrder) !== JSON.stringify(s3?.pinnedOrder)) {
          throw new Error(`order mismatch across reload: ${JSON.stringify(s1?.pinnedOrder)} vs ${JSON.stringify(s3?.pinnedOrder)}`);
        }
        const pt1 = s1.paintTrace;
        const pt3 = s3.paintTrace;
        return `order=[${s1.pinnedOrder.join(',')}] paint1=${Math.round(pt1.firstPinnedRow)}<=${Math.round(pt1.splashDone)}ms paint2=${Math.round(pt3.firstPinnedRow)}<=${Math.round(pt3.splashDone)}ms`;
      },
    },
    {
      name: 'composer-esc-picker',
      args: [
        '--probe', path.join(SPECS_DIR, 'composer-esc-picker.js'),
        '--ready', 'chats',
        '--delay', '0.5',
        '--wait', '45',
        '--window-size', '1200x800',
      ],
      verify(report) {
        const r = report.result;
        if (!r?.replyDismissed || !r?.replyKeptFocus || !r?.pickerClosed || !r?.focusSurvivedBounce) {
          throw new Error(`composer escape guard failed: ${JSON.stringify(r)}`);
        }
        return `reply=dismissed+focused, picker=closed+bounceGuarded (${r.activeRole})`;
      },
    },
    {
      name: 'redact-coverage',
      args: [
        '--probe', path.join(SPECS_DIR, 'redact-coverage.js'),
        '--ready', 'chats',
        '--delay', '0.8',
        '--wait', '45',
        '--window-size', '1200x800',
      ],
      verify(report) {
        const r = report.result;
        if (!(r?.redactItemCount > 0) || r?.redactedAccordions !== 0 || r?.leftoverRedactItems !== 0) {
          throw new Error(`redact coverage failed: ${JSON.stringify(r)}`);
        }
        return `items=${r.redactItemCount}, accordionsRedacted=${r.redactedAccordions}, searchOpts=${r.searchOptionCount}, nameRestored=${r.nameRestored}`;
      },
    },
    {
      name: 'search-sidebar-height',
      args: [
        '--probe', path.join(SPECS_DIR, 'search-sidebar-height.js'),
        '--ready', 'chats',
        '--delay', '0.5',
        '--wait', '45',
        '--window-size', '1200x800',
      ],
      verify(report) {
        const r = report.result;
        if (typeof r?.bottomGapPx !== 'number' || Math.abs(r.bottomGapPx) > 2 || !r?.cleanedUp) {
          throw new Error(`search height failed: ${JSON.stringify(r)}`);
        }
        return `bottomGapPx=${r.bottomGapPx}, top=${r.searchTop}, innerH=${r.innerHeight}`;
      },
    },
    {
      name: 'theme-contract',
      setup() {
        const shotDir = process.env.MESSA_SAVE_SHOTS_DIR
          ? path.resolve(process.env.MESSA_SAVE_SHOTS_DIR)
          : path.join(tempRoot, 'theme-contract-shots');
        fs.mkdirSync(shotDir, { recursive: true });
        const wrapperPath = path.join(tempRoot, 'theme-contract.probe.js');
        const body = fs.readFileSync(path.join(SPECS_DIR, 'theme-contract.js'), 'utf8');
        fs.writeFileSync(
          wrapperPath,
          `globalThis.__THEME_CONTRACT_SHOT_DIR__ = ${JSON.stringify(shotDir)};\n${body}`,
          'utf8',
        );
        return wrapperPath;
      },
      argsFor(wrapperPath) {
        return [
          '--probe', wrapperPath,
          '--ready', 'chats',
          '--delay', '0.5',
          '--wait', '60',
          '--window-size', '1280x800',
        ];
      },
      verify(report) {
        const r = report.result;
        if (!r || !r.sendSwapOk || !r.replyLifecycleOk || !r.recordingLifecycleOk || !r.editLifecycleOk || !r.reactionsLifecycleOk || !r.searchPortalOk) {
          throw new Error(`theme contract lifecycle failed: ${JSON.stringify(r)}`);
        }
        if (JSON.stringify(r.appliedThemes) !== JSON.stringify(['teams', 'whatsapp', 'zalo'])) {
          throw new Error(`unexpected appliedThemes: ${JSON.stringify(r?.appliedThemes)}`);
        }
        if (!r.teamsSearchBoxSeen || !r.sidebarCollapseToggled) {
          throw new Error(`teams hook check failed: ${JSON.stringify(r)}`);
        }
        return `baseline=${r.baselineMarks}, themes=[${r.appliedThemes.join(',')}], shots=${r.screenshots?.length ?? 0}, csp=${r.cspViolationCount}`;
      },
    },
    {
      name: 'mutations-and-isolation',
      args: [
        '--probe', path.join(SPECS_DIR, 'mutations-and-isolation.js'),
        '--ready', 'chats',
        '--perf-metrics',
        '--delay', '0.5',
        '--wait', '45',
        '--window-size', '1200x800',
      ],
      verify(report, logText, fixtureOrigin) {
        const r = report.result;
        if (!r?.sentId || r?.deletedCount < 1) throw new Error(`send/delete failed: ${JSON.stringify(r)}`);
        if (!report.perfMetrics || !(report.perfMetrics.Nodes > 0)) {
          throw new Error(`report.perfMetrics missing/invalid: ${JSON.stringify(report.perfMetrics)}`);
        }
        if (!(r?.cpuProfileSamples > 0) || !(r?.cpuProfileMessaNodes > 0)) {
          throw new Error(`CPU profile missing messa-inject.js frames: ${JSON.stringify(r)}`);
        }
        if (!logText.includes('[notify-captured]') || !logText.includes(r.notificationTitle)) {
          throw new Error(`missing [notify-captured] for "${r.notificationTitle}" in Rust log`);
        }
        const navLines = logText.split(/\r?\n/).filter((l) => l.startsWith('[nav]'));
        for (const line of navLines) {
          if (line.includes('http://') || line.includes('https://')) {
            // probe.rs loggable() elides port/path for non-Facebook hosts (prints http://127.0.0.1/…).
            if (!line.includes(fixtureOrigin) && !line.includes('http://127.0.0.1/') && !line.includes('about:blank')) {
              throw new Error(`unexpected non-loopback nav line: ${line}`);
            }
          }
        }
        return `sent+deleted=${r.sentId}, notifyCaptured=yes, nodes=${report.perfMetrics.Nodes}, cpuSamples=${r.cpuProfileSamples}, messaFrames=${r.cpuProfileMessaNodes}, cspViolations=${r.cspViolationCount}`;
      },
    },
    {
      name: 'ctrl-tab-mru',
      args: [
        '--probe', path.join(SPECS_DIR, 'ctrl-tab-mru.js'),
        '--ready', 'chats',
        '--delay', '0.5',
        '--wait', '45',
        '--window-size', '1200x800',
      ],
      verify(report) {
        const r = report.result;
        if (
          !r?.quickTapNoFlicker ||
          !r?.escapeCancelled ||
          !r?.redactChecked ||
          !r?.hideAvatarsChecked ||
          !r?.linearPreserved
        ) {
          throw new Error(`ctrl-tab-mru failed: ${JSON.stringify(r)}`);
        }
        return `quickTap=noFlicker, hudItems=${r.hudItemCount}, esc=ok, privacy=ok, linear=ok`;
      },
    },
    {
      name: 'ui-redesign',
      setup(profileDir) {
        this._profileDir = profileDir;
        return profileDir;
      },
      args: [
        '--probe', path.join(SPECS_DIR, 'ui-redesign.js'),
        '--ready', 'chats',
        '--delay', '0.5',
        '--wait', '45',
        '--window-size', '1200x800',
      ],
      verify(report) {
        const r = report.result;
        if (!r || !r.splashGone || r.customIcon !== false || r.quickToggleCount !== 4 || !r.threeDotInjectedAndTornDown) {
          throw new Error(`ui-redesign check failed: ${JSON.stringify(r)}`);
        }
        const saved = JSON.parse(fs.readFileSync(path.join(this._profileDir, 'settings.json'), 'utf8'));
        if (!Array.isArray(saved.quickToggles) || !saved.quickToggles.includes('notifications')) {
          throw new Error(`expected quickToggles with notifications in settings.json, got ${JSON.stringify(saved.quickToggles)}`);
        }
        return `splashGone=true, quickToggles=${r.quickToggleCount}+dndTimer+persisted, threeDotTeardown=ok`;
      },
    },
    {
      name: 'settings-ux',
      setup() {
        const stepsPath = path.join(tempRoot, 'settings-ux.steps.json');
        const steps = [
          {
            window: 'settings',
            script: path.join(SPECS_DIR, 'settings-ux-step-settings.js'),
            ready: 'settings',
          },
          {
            window: 'main',
            script: path.join(SPECS_DIR, 'settings-ux-step-main.js'),
            ready: 'chats',
          },
        ];
        fs.writeFileSync(stepsPath, JSON.stringify(steps, null, 2), 'utf8');
        return stepsPath;
      },
      argsFor(stepsPath) {
        return [
          '--steps', stepsPath,
          '--ready', 'chats',
          '--delay', '0.5',
          '--wait', '45',
          '--window-size', '1200x800',
        ];
      },
      verify(report) {
        const steps = report.result?.steps;
        if (!Array.isArray(steps) || steps.length !== 2) {
          throw new Error(`expected 2 step results, got ${steps?.length}`);
        }
        const s0 = steps[0].result;
        const s1 = steps[1].result;
        if (
          !Array.isArray(s0?.checkedStates) ||
          s0.checkedStates.length !== 7 ||
          !s0?.imeIgnored ||
          !s0?.searchCleared ||
          !s0?.dropdownClosed ||
          !s0?.escapeCloseScheduled ||
          !s1?.mainAlive
        ) {
          throw new Error(`settings-ux check failed: ${JSON.stringify({ s0, s1 })}`);
        }
        return `bannerStates=${s0.checkedStates.length}, esc=ime+search+dd+close, mainAlive=true`;
      },
    },
    {
      name: 'settings-lazy-dropdowns',
      args: [
        '--window', 'settings',
        '--probe', path.join(SPECS_DIR, 'settings-lazy-dropdowns.js'),
        '--ready', 'settings',
        '--delay', '0',
        '--wait', '45',
        '--window-size', '900x700',
      ],
      verify(report) {
        const r = report.result;
        if (!r?.ok || r.closedOptCountAfterLoad !== 0 || !(r.nativeFontCount > 5)) {
          throw new Error(`settings-lazy-dropdowns failed: ${JSON.stringify(r)}`);
        }
        return `closedOpts=0, fonts=${r.nativeFontCount}, open1=${r.firstOpenMs}ms, open2=${r.secondOpenMs}ms, i18n="${r.enAutoLabel}"->"${r.viAutoLabel}"`;
      },
    },
    {
      name: 'scroll-lock-and-titlebar',
      args: [
        '--probe', path.join(SPECS_DIR, 'scroll-lock-and-titlebar.js'),
        '--ready', 'chats',
        '--delay', '0.5',
        '--wait', '45',
        '--window-size', '1200x800',
      ],
      verify(report) {
        const r = report.result;
        if (!r || !r.rootLocked || r.rootScrolled || !r.loggedOutUnlocked || !r.chromeIpcOk) {
          throw new Error(`scroll-lock-and-titlebar failed: ${JSON.stringify(r)}`);
        }
        return `rootLocked=true, rootScrolled=false, innerScrolled=${r.innerScrolled}, chromeIpc=ok`;
      },
    },
    {
      name: 'sidebar-collapse',
      setup(profileDir) {
        this._profileDir = profileDir;
        const stepsPath = path.join(tempRoot, 'sidebar-collapse.steps.json');
        const steps = [
          {
            window: 'main',
            script: path.join(SPECS_DIR, 'sidebar-collapse.js'),
            ready: 'chats',
            waitReload: true,
          },
          {
            window: 'main',
            script: path.join(SPECS_DIR, 'sidebar-collapse-after-reload.js'),
            ready: 'chats',
          },
          {
            window: 'settings',
            script: path.join(SPECS_DIR, 'sidebar-collapse-settings.js'),
            ready: 'settings',
          },
          {
            window: 'main',
            script: path.join(SPECS_DIR, 'sidebar-collapse-verify-mode.js'),
            ready: 'chats',
          },
        ];
        fs.writeFileSync(stepsPath, JSON.stringify(steps, null, 2), 'utf8');
        return stepsPath;
      },
      argsFor(stepsPath) {
        return [
          '--steps', stepsPath,
          '--ready', 'chats',
          '--delay', '0.5',
          '--wait', '60',
          '--window-size', '1200x800',
        ];
      },
      verify(report) {
        const steps = report.result?.steps;
        if (!Array.isArray(steps) || steps.length !== 4) {
          throw new Error(`sidebar-collapse expected 4 steps, got ${steps?.length}`);
        }
        const s0 = steps[0].result;
        const s1 = steps[1].result;
        const s2 = steps[2].result;
        const s3 = steps[3].result;
        if (!s0?.ok || !s1?.ok || !s2?.ok || !s3?.ok) {
          throw new Error(`sidebar-collapse step failed: ${JSON.stringify({ s0, s1, s2, s3 })}`);
        }
        if (s0.origin === s1.timeOrigin) {
          throw new Error(`sidebar-collapse reload did not produce new timeOrigin (${s0.origin})`);
        }
        const settingsJsonPath = path.join(this._profileDir, 'settings.json');
        const saved = JSON.parse(fs.readFileSync(settingsJsonPath, 'utf8'));
        if (saved.sidebarCollapseMode !== 'peek' || saved.sidebarCollapsed !== true) {
          throw new Error(`unexpected persisted settings.json: ${JSON.stringify(saved)}`);
        }
        return `custom=${s0.customWidth}px, rail=${s0.railWidth}px, restored=${s0.restoredWidth}px, reload=collapsed, settings=peek`;
      },
    },
    {
      name: 'keyboard-ergonomics',
      setup(profileDir) {
        this._profileDir = profileDir;
        const stepsPath = path.join(tempRoot, 'keyboard-ergonomics.steps.json');
        const steps = [
          {
            window: 'main',
            script: path.join(SPECS_DIR, 'keyboard-ergonomics.js'),
            ready: 'chats',
            waitReload: true,
          },
          {
            window: 'main',
            script: path.join(SPECS_DIR, 'keyboard-ergonomics-after-reload.js'),
            ready: 'chats',
          },
        ];
        fs.writeFileSync(stepsPath, JSON.stringify(steps, null, 2), 'utf8');
        return stepsPath;
      },
      argsFor(stepsPath) {
        return [
          '--steps', stepsPath,
          '--ready', 'chats',
          '--delay', '0.5',
          '--wait', '60',
          '--window-size', '1200x800',
        ];
      },
      verify(report) {
        const steps = report.result?.steps;
        if (!Array.isArray(steps) || steps.length !== 2) {
          throw new Error(`keyboard-ergonomics expected 2 steps, got ${steps?.length}`);
        }
        const s0 = steps[0].result;
        const s1 = steps[1].result;
        if (!s0?.ok || !s1?.ok || !(s0.shortcutRows >= 19) || !(s0.badgesShown >= 2)) {
          throw new Error(`keyboard-ergonomics check failed: ${JSON.stringify({ s0, s1 })}`);
        }
        if (s0.origin === s1.timeOrigin) {
          throw new Error(`keyboard-ergonomics reload did not produce new timeOrigin (${s0.origin})`);
        }
        const settingsJsonPath = path.join(this._profileDir, 'settings.json');
        const saved = JSON.parse(fs.readFileSync(settingsJsonPath, 'utf8'));
        if (saved.redactMode !== false) {
          throw new Error(`expected redactMode=false persisted after toggle-off, got ${JSON.stringify(saved.redactMode)}`);
        }
        return `rows=${s0.shortcutRows}, badges=${s0.badgesShown}, closedMenuEsc+redactReload=ok`;
      },
    },
    {
      name: 'link-previews',
      args: [
        '--probe', path.join(SPECS_DIR, 'link-previews.js'),
        '--ready', 'chats',
        '--delay', '0.5',
        '--wait', '45',
        '--window-size', '1200x800',
      ],
      verify(report) {
        const r = report.result;
        if (!r || r.pngMime !== 'image/png' || r.webpTranscodedMime !== 'image/jpeg') {
          throw new Error(`unexpected link-previews result: ${JSON.stringify(r)}`);
        }
        if (!r.ssrfBlocked || !r.e2eeEnterHeldAndReplayed) {
          throw new Error(`security/enter-hold check failed: ${JSON.stringify(r)}`);
        }
        return `png=${r.pngSize}B webp->jpeg=${r.webpTranscodedSize}B ssrf=blocked enterHold=ok`;
      },
    },
    {
      name: 'kb-polish-and-feedback',
      setup(profileDir) {
        this._profileDir = profileDir;
        const stepsPath = path.join(tempRoot, 'kb-polish-and-feedback.steps.json');
        const steps = [
          {
            window: 'main',
            script: path.join(SPECS_DIR, 'kb-polish-main.js'),
            ready: 'chats',
          },
          {
            window: 'settings',
            script: path.join(SPECS_DIR, 'kb-polish-settings.js'),
            ready: 'settings',
          },
          {
            window: 'main',
            script: path.join(SPECS_DIR, 'kb-polish-verify.js'),
            ready: 'chats',
          },
        ];
        fs.writeFileSync(stepsPath, JSON.stringify(steps, null, 2), 'utf8');
        return stepsPath;
      },
      argsFor(stepsPath) {
        return [
          '--steps', stepsPath,
          '--ready', 'chats',
          '--delay', '0.5',
          '--wait', '60',
          '--window-size', '1200x800',
        ];
      },
      verify(report) {
        const steps = report.result?.steps;
        if (!Array.isArray(steps) || steps.length !== 3) {
          throw new Error(`kb-polish-and-feedback expected 3 steps, got ${steps?.length}`);
        }
        const s0 = steps[0].result;
        const s1 = steps[1].result;
        const s2 = steps[2].result;
        if (!s0?.ok || !s1?.ok || !s2?.ok) {
          throw new Error(`kb-polish-and-feedback step failed: ${JSON.stringify({ s0, s1, s2 })}`);
        }
        const saved = JSON.parse(fs.readFileSync(path.join(this._profileDir, 'settings.json'), 'utf8'));
        if (saved.shortcutHintDelayMs !== 0 || saved.hideSidebarToggle !== true) {
          throw new Error(`unexpected persisted settings.json: ${JSON.stringify(saved)}`);
        }
        return `searchBadges=${s0.searchBadgeCount}, toast=ok/fail-silent, delayOff=0, hideToggle=true`;
      },
    },
    {
      name: 'composer-formatting',
      setup(profileDir) {
        this._profileDir = profileDir;
        const stepsPath = path.join(tempRoot, 'composer-formatting.steps.json');
        const steps = [
          {
            window: 'main',
            script: path.join(SPECS_DIR, 'composer-formatting.js'),
            ready: 'chats',
          },
          {
            window: 'settings',
            script: path.join(SPECS_DIR, 'composer-formatting-settings.js'),
            ready: 'settings',
          },
          {
            window: 'main',
            script: path.join(SPECS_DIR, 'composer-formatting-after-disable.js'),
            ready: 'chats',
          },
        ];
        fs.writeFileSync(stepsPath, JSON.stringify(steps, null, 2), 'utf8');
        return stepsPath;
      },
      argsFor(stepsPath) {
        return [
          '--steps', stepsPath,
          '--ready', 'chats',
          '--delay', '0.5',
          '--wait', '60',
          '--window-size', '1200x800',
        ];
      },
      verify(report) {
        const steps = report.result?.steps;
        if (!Array.isArray(steps) || steps.length !== 3) {
          throw new Error(`composer-formatting expected 3 steps, got ${steps?.length}`);
        }
        const [s0, s1, s2] = steps.map((s) => s.result);
        if (!s0?.ok || !s1?.ok || !s2?.ok) {
          throw new Error(`composer-formatting step failed: ${JSON.stringify({ s0, s1, s2 })}`);
        }
        const settingsJsonPath = path.join(this._profileDir, 'settings.json');
        const saved = JSON.parse(fs.readFileSync(settingsJsonPath, 'utf8'));
        if (saved.composerFormatting !== false) {
          throw new Error(`expected composerFormatting=false persisted, got ${JSON.stringify(saved.composerFormatting)}`);
        }
        const syms = saved.composerAutoWrapSymbols;
        if (!Array.isArray(syms) || syms.includes('*') || !syms.includes('`') || !syms.includes('_') || !syms.includes('~')) {
          throw new Error(`unexpected persisted composerAutoWrapSymbols: ${JSON.stringify(syms)}`);
        }
        return `formats=6, modalHiddenOnDisable=ok, chipsPersisted=${JSON.stringify(syms)}`;
      },
    },
    {
      name: 'telemetry-observers',
      args: [
        '--probe', path.join(SPECS_DIR, 'telemetry-observers.js'),
        '--ready', 'chats',
        '--delay', '0.5',
        '--wait', '45',
        '--window-size', '1200x800',
      ],
      verify(report) {
        const r = report.result;
        if (
          !r?.ok ||
          !(r.maxSeenAfterRaise <= 50) ||
          !(r.countAfterRaise <= 50) ||
          !(r.maxSeenAfterNeg <= 50) ||
          !(r.countAfterNeg <= 50)
        ) {
          throw new Error(`telemetry-observers check failed: ${JSON.stringify(r)}`);
        }
        return `peakRaise=${r.maxSeenAfterRaise}, afterRaise=${r.countAfterRaise}, peakNeg=${r.maxSeenAfterNeg}, afterNeg=${r.countAfterNeg}`;
      },
    },
    {
      name: 'chrome-and-wasm',
      args: [
        '--probe', path.join(SPECS_DIR, 'chrome-and-wasm.js'),
        '--ready', 'chats',
        '--delay', '0.5',
        '--wait', '45',
        '--window-size', '1200x800',
      ],
      verify(report) {
        const r = report.result;
        if (
          !r?.ok ||
          !r.navStubbed ||
          !r.upsellStubbed ||
          !r.qpQueryPreserved ||
          !r.prewarmDeferred ||
          !(r.mediaWokeCount >= 1)
        ) {
          throw new Error(`chrome-and-wasm check failed: ${JSON.stringify(r)}`);
        }
        return `stubs=ok, qpQuery=kept, prewarm=deferred, mediaWoke=${r.mediaWokeCount}, ftsWoke=${r.ftsLoopCount}`;
      },
    },
    {
      name: 'offscreen-media',
      args: [
        '--probe', path.join(SPECS_DIR, 'offscreen-media.js'),
        '--ready', 'chats',
        '--delay', '0.5',
        '--wait', '45',
        '--window-size', '1200x800',
      ],
      verify(report) {
        const r = report.result;
        if (
          !r?.ok ||
          !r.gifPausedOffscreen ||
          !r.gifResumedOnscreen ||
          !r.userPausedUntouched ||
          !r.callVideoUntouched ||
          !r.unmutedVideoUntouched
        ) {
          throw new Error(`offscreen-media failed: ${JSON.stringify(r)}`);
        }
        return 'gif=pause+resume, userPaused/call/unmuted=untouched';
      },
    },
    {
      name: 'settings-suspend-reopen',
      setup() {
        const stepsPath = path.join(tempRoot, 'settings-suspend-reopen.steps.json');
        const steps = [
          {
            window: 'settings',
            script: path.join(SPECS_DIR, 'settings-suspend-open.js'),
            ready: 'settings',
          },
          {
            window: 'main',
            script: path.join(SPECS_DIR, 'settings-suspend-reopen-main.js'),
            ready: 'chats',
          },
          {
            window: 'settings',
            script: path.join(SPECS_DIR, 'settings-suspend-verify.js'),
            ready: 'settings',
          },
        ];
        fs.writeFileSync(stepsPath, JSON.stringify(steps, null, 2), 'utf8');
        return stepsPath;
      },
      argsFor(stepsPath) {
        return [
          '--steps', stepsPath,
          '--ready', 'chats',
          '--delay', '0.5',
          '--wait', '60',
          '--window-size', '1200x800',
        ];
      },
      verify(report) {
        const steps = report.result?.steps;
        if (!Array.isArray(steps) || steps.length !== 3) {
          throw new Error(`settings-suspend-reopen expected 3 steps, got ${steps?.length}`);
        }
        const [s0, s1, s2] = steps.map((s) => s.result);
        if (!s0?.ok || !s1?.ok || !s2?.ok) {
          throw new Error(`settings-suspend-reopen step failed: ${JSON.stringify({ s0, s1, s2 })}`);
        }
        if (s0.fontCount !== s2.fontCount) {
          throw new Error(`font count drifted across reopen: ${s0.fontCount} vs ${s2.fontCount}`);
        }
        return `fonts=${s0.fontCount} (${s0.firstMs}ms->${s0.secondMs}ms, reopen=${s2.listFontsMs}ms), controls=${s2.controlCount}`;
      },
    },
    {
      name: 'about-in-settings',
      setup() {
        const stepsPath = path.join(tempRoot, 'about-in-settings.steps.json');
        const steps = [
          {
            window: 'main',
            script: path.join(SPECS_DIR, 'about-settings-open-main.js'),
            ready: 'chats',
          },
          {
            window: 'settings',
            script: path.join(SPECS_DIR, 'about-settings-verify.js'),
            ready: 'settings',
          },
          {
            window: 'main',
            script: path.join(SPECS_DIR, 'about-settings-open-main.js'),
            ready: 'chats',
          },
          {
            window: 'settings',
            script: path.join(SPECS_DIR, 'about-settings-verify-open.js'),
            ready: 'settings',
          },
          {
            window: 'main',
            script: path.join(SPECS_DIR, 'about-settings-reopen-main.js'),
            ready: 'chats',
          },
          {
            window: 'settings',
            script: path.join(SPECS_DIR, 'about-settings-verify-resume.js'),
            ready: 'settings',
          },
        ];
        fs.writeFileSync(stepsPath, JSON.stringify(steps, null, 2), 'utf8');
        return stepsPath;
      },
      argsFor(stepsPath) {
        return [
          '--steps', stepsPath,
          '--ready', 'chats',
          '--delay', '0.5',
          '--wait', '60',
          '--window-size', '1200x800',
        ];
      },
      verify(report) {
        const steps = report.result?.steps;
        if (!Array.isArray(steps) || steps.length !== 6) {
          throw new Error(`about-in-settings expected 6 steps, got ${steps?.length}`);
        }
        const results = steps.map((s) => s.result);
        if (results.some((r) => !r?.ok)) {
          throw new Error(`about-in-settings step failed: ${JSON.stringify(results)}`);
        }
        return `version=${results[1].version}, links=${results[1].linkCount}, openJump=${results[3].jumpedWhileOpen}, resumed=${results[5].activeTarget}`;
      },
    },
    {
      name: 'narrow-compact-mode',
      argsFor() {
        return [
          '--probe', path.join(SPECS_DIR, 'narrow-compact.js'),
          '--ready', 'chats',
          '--delay', '0.5',
          '--wait', '30',
          '--window-size', '640x800',
        ];
      },
      verify(report) {
        const r = report.result;
        if (!r?.ok) {
          throw new Error(`narrow-compact-mode failed: ${JSON.stringify(r)}`);
        }
        return `main=${r.mainWidth}px, list=${r.listWidth}px, back=${r.backVisible}, ctrlK=${r.ctrlKRouted}, esc=${r.escapeRouted}`;
      },
    },
    {
      name: 'badge-mode-settings',
      setup() {
        const stepsPath = path.join(tempRoot, 'badge-mode-settings.steps.json');
        const steps = [
          {
            window: 'settings',
            script: path.join(SPECS_DIR, 'badge-mode-step-change.js'),
            ready: 'settings',
          },
          {
            window: 'settings',
            script: path.join(SPECS_DIR, 'badge-mode-step-verify.js'),
            ready: 'settings',
          },
        ];
        fs.writeFileSync(stepsPath, JSON.stringify(steps, null, 2), 'utf8');
        return stepsPath;
      },
      argsFor(stepsPath) {
        return [
          '--steps', stepsPath,
          '--ready', 'chats',
          '--delay', '0.5',
          '--wait', '45',
          '--window-size', '1200x800',
        ];
      },
      verify(report) {
        const steps = report.result?.steps;
        if (!Array.isArray(steps) || steps.length !== 2) {
          throw new Error(`badge-mode-settings expected 2 steps, got ${steps?.length}`);
        }
        const [s0, s1] = steps.map((s) => s.result);
        if (!s0?.ok || !s1?.ok) {
          throw new Error(`badge-mode-settings failed: ${JSON.stringify({ s0, s1 })}`);
        }
        return `default=${s0.initial.badgeStyle}, reload=${s1.afterReload.badgeStyle}, restored=${s1.restored.badgeStyle}`;
      },
    },
    {
      name: 'stock-accent',
      setup() {
        const stepsPath = path.join(tempRoot, 'stock-accent.steps.json');
        const steps = [
          {
            window: 'settings',
            script: path.join(SPECS_DIR, 'stock-accent-step-settings.js'),
            ready: 'settings',
          },
          {
            window: 'main',
            script: path.join(SPECS_DIR, 'stock-accent-step-main.js'),
            ready: 'chats',
          },
          {
            window: 'settings',
            script: path.join(SPECS_DIR, 'stock-accent-step-theme-switch.js'),
            ready: 'settings',
          },
        ];
        fs.writeFileSync(stepsPath, JSON.stringify(steps, null, 2), 'utf8');
        return stepsPath;
      },
      argsFor(stepsPath) {
        return [
          '--steps', stepsPath,
          '--ready', 'chats',
          '--delay', '0.5',
          '--wait', '60',
          '--window-size', '1200x800',
        ];
      },
      verify(report) {
        const steps = report.result?.steps;
        if (!Array.isArray(steps) || steps.length !== 3) {
          throw new Error(`stock-accent expected 3 steps, got ${steps?.length}`);
        }
        const [s0, s1, s2] = steps.map((s) => s.result);
        if (!s0?.drawerExpanded || !s1?.hasStyle || !s2?.preservedAfterReturn) {
          throw new Error(`stock-accent failed: ${JSON.stringify({ s0, s1, s2 })}`);
        }
        return `hex=${s0.selectedHex}, hosts=${s1.defaultKind}/${s1.customKind}, preserved=${s2.preservedAfterReturn}`;
      },
    },
    {
      name: 'chat-news',
      setup() {
        const stepsPath = path.join(tempRoot, 'chat-news.steps.json');
        const steps = [
          {
            window: 'main',
            script: path.join(SPECS_DIR, 'chat-news.js'),
            ready: 'chats',
          },
          {
            window: 'main',
            script: path.join(SPECS_DIR, 'chat-news-reload.js'),
            ready: 'chats',
            waitReload: true,
          },
          {
            window: 'main',
            script: path.join(SPECS_DIR, 'chat-news-after-reload.js'),
            ready: 'chats',
          },
          {
            window: 'settings',
            script: path.join(SPECS_DIR, 'chat-news-disable-notifs.js'),
            ready: 'settings',
          },
          {
            window: 'main',
            script: path.join(SPECS_DIR, 'chat-news-disabled.js'),
            ready: 'chats',
          },
        ];
        fs.writeFileSync(stepsPath, JSON.stringify(steps, null, 2), 'utf8');
        return stepsPath;
      },
      argsFor(stepsPath) {
        return [
          '--steps', stepsPath,
          '--ready', 'chats',
          '--delay', '0.5',
          '--wait', '60',
          '--window-size', '1200x800',
        ];
      },
      verify(report, logText) {
        const steps = report.result?.steps;
        if (!Array.isArray(steps) || steps.length !== 5) {
          throw new Error(`chat-news expected 5 steps, got ${steps?.length}`);
        }
        const [s0, , s2, s3, s4] = steps.map((s) => s.result);
        if (s0.timeOrigin === s2.timeOrigin) {
          throw new Error('page did not reload between step 0 and step 2');
        }
        if (s3.after !== false) {
          throw new Error(`notifications checkbox did not disable: ${JSON.stringify(s3)}`);
        }
        const capturedLines = logText
          .split(/\r?\n/)
          .filter((l) => l.includes('[notify-captured]'));
        const countTag = (tag) => capturedLines.filter((l) => l.includes(`tag=Some("${tag}")`)).length;

        if (countTag(s0.dupId) !== 1) {
          throw new Error(`expected dupId (${s0.dupId}) captured exactly once across reload, got ${countTag(s0.dupId)}`);
        }
        if (countTag(s0.e2ee1) !== 1 || countTag(s0.e2ee2) !== 1) {
          throw new Error(`expected both same-second E2EE messages captured once, got ${countTag(s0.e2ee1)}/${countTag(s0.e2ee2)}`);
        }
        if (countTag(s0.mutedId) !== 0) {
          throw new Error(`muted thread message (${s0.mutedId}) must not be captured`);
        }
        if (countTag(s0.reactionKey) !== 1) {
          throw new Error(`expected vaulted reaction (${s0.reactionKey}) captured once, got ${countTag(s0.reactionKey)}`);
        }
        if (countTag(s0.missedCallKey) !== 1) {
          throw new Error(`expected missed call (${s0.missedCallKey}) captured once, got ${countTag(s0.missedCallKey)}`);
        }
        if (countTag(s0.endedCallKey) !== 0) {
          throw new Error(`ended call (${s0.endedCallKey}) must not be captured`);
        }
        if (countTag(s2.postReloadId) !== 1) {
          throw new Error(`expected post-reload message (${s2.postReloadId}) captured once, got ${countTag(s2.postReloadId)}`);
        }
        if (countTag(s4.disabledId) !== 0) {
          throw new Error(`message while notifications=false (${s4.disabledId}) must not be captured`);
        }
        return `captured=${capturedLines.length}, dup=1, e2ee=2, reaction=1, missed=1, ended=0, muted=0, disabled=0`;
      },
    },
  ];
}

function maxConcurrencyObserved(results) {
  const events = [];
  for (const r of results) {
    events.push({ t: r.startedAt, delta: 1 });
    events.push({ t: r.endedAt, delta: -1 });
  }
  events.sort((a, b) => a.t - b.t || a.delta - b.delta);
  let cur = 0;
  let peak = 0;
  for (const e of events) {
    cur += e.delta;
    if (cur > peak) peak = cur;
  }
  return peak;
}

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx]);
    }
  });
  await Promise.all(runners);
  return results;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.list) {
    const allSpecs = buildSpecs(os.tmpdir());
    for (const s of allSpecs) console.log(s.name);
    process.exit(0);
  }
  const runId = crypto.randomBytes(4).toString('hex');
  const tempRoot = path.join(os.tmpdir(), `messa-e2e-${runId}`);
  fs.mkdirSync(tempRoot, { recursive: true });

  const fixture = await startFixtureServer({ port: 0, host: '127.0.0.1' });
  const suiteStart = Date.now();
  let results = [];
  let cleanupOk = false;

  try {
    let specs = buildSpecs(tempRoot);
    if (opts.filter !== null) {
      const needle = opts.filter.toLowerCase();
      specs = specs.filter((s) => s.name.toLowerCase().includes(needle));
      if (specs.length === 0) {
        const available = buildSpecs(tempRoot).map((s) => s.name).join(', ');
        console.error(`[e2e] --filter "${opts.filter}" matched 0 specs (available: ${available})`);
        process.exitCode = 1;
        return;
      }
    }
    console.log(`[e2e] fixture=${fixture.url} concurrency=${opts.concurrency} specs=${specs.length} tempRoot=${tempRoot}`);

    results = await runPool(specs, opts.concurrency, async (spec) => {
      const profileDir = path.join(tempRoot, spec.name, 'profile');
      fs.mkdirSync(profileDir, { recursive: true });
      const outPath = path.join(tempRoot, `${spec.name}.report.json`);
      const logPath = `${outPath}.log`;
      const setupVal = spec.setup ? spec.setup(profileDir) : null;
      const specArgs = spec.argsFor ? spec.argsFor(setupVal) : spec.args;
      const args = [
        '--test-url', fixture.url,
        '--test-profile', profileDir,
        '--out', outPath,
        ...specArgs,
      ];

      const proc = await spawnRunProbe(args);
      let ok = false;
      let detail = '';
      let pageErrors = 0;

      try {
        if (!fs.existsSync(outPath)) {
          throw new Error(`missing report (exit ${proc.code}): ${proc.stderr.trim() || proc.stdout.trim()}`);
        }
        const report = JSON.parse(fs.readFileSync(outPath, 'utf8'));
        pageErrors = Array.isArray(report.pageErrors) ? report.pageErrors.length : 0;
        if (proc.code !== 0 || report.status !== 'ok') {
          throw new Error(`status=${report.status} phase=${report.phase} error=${report.error || proc.stderr.trim()}`);
        }
        if (pageErrors > 0) {
          throw new Error(`pageErrors=${pageErrors}: ${report.pageErrors.join(' | ')}`);
        }
        const logText = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
        detail = spec.verify(report, logText, fixture.origin);
        ok = true;
      } catch (err) {
        detail = err.message;
      }

      return {
        name: spec.name,
        ok,
        wallMs: proc.wallMs,
        startedAt: proc.startedAt,
        endedAt: proc.endedAt,
        pageErrors,
        detail,
      };
    });

    const suiteWallMs = Date.now() - suiteStart;
    const peak = maxConcurrencyObserved(results);
    const unexpected = fixture.stats.unexpectedRequests;

    console.log('\n| Spec | Result | Time (ms) | pageErrors | Details |');
    console.log('| --- | --- | ---: | ---: | --- |');
    for (const r of results) {
      console.log(`| ${r.name} | ${r.ok ? 'PASS' : 'FAIL'} | ${r.wallMs} | ${r.pageErrors} | ${r.detail} |`);
    }
    console.log(`\n[e2e] totalWallMs=${suiteWallMs} peakConcurrency=${peak} fixtureRequests=${fixture.stats.requests} unexpectedRequests=${unexpected.length}`);

    if (unexpected.length > 0) {
      console.error(`[e2e] unexpected fixture requests: ${JSON.stringify(unexpected)}`);
    }

    const allPassed = results.every((r) => r.ok) && unexpected.length === 0;
    process.exitCode = allPassed ? 0 : 1;
  } finally {
    await fixture.close();
    cleanupOk = await rmDirWithRetry(tempRoot);
    console.log(`[e2e] tempCleanup=${cleanupOk ? 'ok' : 'FAILED'} (${tempRoot})`);
    if (!cleanupOk) process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`[e2e] fatal: ${err?.stack || err}`);
  process.exit(1);
});
