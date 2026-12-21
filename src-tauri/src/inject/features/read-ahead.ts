import { chatLinks } from '../dom/queries.ts';
import type { FMessSettings } from '../globals.ts';
import { int64, moduleFunction, type Runtime } from '../runtime.ts';

const WARM = {
  chats: 12,
  messages: 40,
  plainRounds: 2,
  plainGapMs: 1200,
  plainPerHour: 60,
  plainAgainMs: 5 * 60 * 1000,
  secureGapMs: 200,
};

const WARM_MODULES = [
  'ReQL',
  'LSDatabaseSingleton',
  'LSFactory',
  'LSIntEnum',
  'LSIssueMessagesRangeQueryStoredProcedure',
  'LSMessagingThreadTypeUtil',
];
const SECURE_MODULES = ['MAWPreloadSecureMessages'];
const AUTHORITATIVE = 80n;
const HIDDEN_ROW = 2n;

export interface ReadAheadDeps {
  onChatsPage: () => boolean;
}

export function installReadAhead(rt: Runtime, settings: FMessSettings, deps: ReadAheadDeps): void {
  const { win, doc, nav, loc } = rt;
  let warmChats = settings.warmChats !== false;
  try {
    const changed = localStorage.getItem('fmess.warmChats');
    if (changed !== null) warmChats = changed !== '0';
  } catch {}

  const askedAt = new Map<string, number>();
  const asks: number[] = [];
  let warming = false;
  let warmTimer: ReturnType<typeof rt.setTimeout> | null = null;
  let lastWarm = 0;

  const recentChats = async (db: { tables: Record<string, unknown> }, ReQL: typeof window.require extends undefined ? never : ReturnType<NonNullable<typeof window.require>>) => {
    const util = win.require?.('LSMessagingThreadTypeUtil');
    const threads = db.tables.threads as { index: (name: string) => unknown };
    const rows = (await ReQL.toArrayAsync(
      ReQL.fromTableDescending(threads.index('lastActivityTimestampMs')).take(WARM.chats * 3),
    )) as Array<Record<string, unknown>>;
    return rows
      .filter((chat) => util.isMessengerOrE2EEInbox(chat.folderName) && util.isOpenOrArmadilloFnFThread(chat))
      .filter((chat) => (!chat.isHidden || util.isArmadilloSecure(chat.threadType)) && !chat.isDisappearingMode)
      .filter((chat) => int64(chat.authorityLevel) === AUTHORITATIVE)
      .slice(0, WARM.chats)
      .map((chat) => ({ chat, secure: Boolean(util.isArmadilloSecure(chat.threadType)) }));
  };

  const newestRange = (db: { tables: Record<string, unknown> }, ReQL: ReturnType<NonNullable<typeof window.require>>, chat: Record<string, unknown>) =>
    ReQL.firstAsync(ReQL.fromTableDescending(db.tables.messages_ranges_v2__generated).getKeyRange(chat.threadKey));

  const rowsInRange = async (
    db: { tables: Record<string, unknown> },
    ReQL: ReturnType<NonNullable<typeof window.require>>,
    chat: Record<string, unknown>,
    range: { minTimestampMs?: unknown },
  ): Promise<number> => {
    const rows = (await ReQL.toArrayAsync(
      ReQL.fromTableDescending(db.tables.messages).getKeyRange(chat.threadKey).take(WARM.messages + 10),
    )) as Array<Record<string, unknown>>;
    const from = int64(range.minTimestampMs);
    return rows.filter(
      (row) => int64(row.timestampMs) >= from && row.isCollapsed !== true && int64(row.messageRenderingType) !== HIDDEN_ROW,
    ).length;
  };

  const warmPlainChat = async (
    db: { tables: Record<string, unknown>; runInTransaction: (fn: (tx: unknown) => unknown, mode: string) => Promise<unknown> },
    ReQL: ReturnType<NonNullable<typeof window.require>>,
    chat: Record<string, unknown>,
  ): Promise<void> => {
    for (let round = 0; round < WARM.plainRounds; round++) {
      const range = (await newestRange(db, ReQL, chat)) as {
        hasMoreBefore?: boolean;
        isLoadingBefore?: boolean;
        minTimestampMs?: unknown;
      } | null;
      if (!range || !range.hasMoreBefore || range.isLoadingBefore) return;
      if ((await rowsInRange(db, ReQL, chat, range)) >= WARM.messages) return;
      while (asks[0] !== undefined && asks[0] < Date.now() - 3600e3) asks.shift();
      if (asks.length >= WARM.plainPerHour) return;
      asks.push(Date.now());
      askedAt.set(String(int64(chat.threadKey)), Date.now());
      const query = moduleFunction(win.require?.('LSIssueMessagesRangeQueryStoredProcedure')) as (
        store: unknown,
        args: unknown,
      ) => unknown;
      const factory = moduleFunction(win.require?.('LSFactory')) as (tx: unknown) => unknown;
      const before = win.require?.('LSIntEnum').ofNumber(0);
      await db.runInTransaction(
        (tx) => query(factory(tx), { direction: before, referenceTimestampMs: range.minTimestampMs, threadKey: chat.threadKey }),
        'readwrite',
      );
      for (
        let wait = 0;
        wait < 20 && ((await newestRange(db, ReQL, chat)) as { isLoadingBefore?: boolean } | null)?.isLoadingBefore;
        wait++
      ) {
        await rt.pause(300);
      }
      await rt.pause(WARM.plainGapMs);
    }
  };

  const warmSecureChat = async (
    db: { tables: Record<string, unknown> },
    ReQL: ReturnType<NonNullable<typeof window.require>>,
    chat: Record<string, unknown>,
  ): Promise<void> => {
    if (!(await ReQL.firstAsync(ReQL.fromTableAscending(db.tables.mi_act_mapping_table).getKeyRange(chat.threadKey)))) return;
    const { preloadSecureMessages } = win.require?.('MAWPreloadSecureMessages');
    await Promise.race([
      preloadSecureMessages(db, chat.threadKey, WARM.messages, chat.authorityLevel),
      rt.pause(15000),
    ]);
    await rt.pause(WARM.secureGapMs);
  };

  const warmRecentChats = async (): Promise<void> => {
    if (warming || !deps.onChatsPage() || nav.onLine === false) return;
    warming = true;
    try {
      await rt.loadModules(WARM_MODULES);
      const ReQL = win.require?.('ReQL');
      const db = await win.require?.('LSDatabaseSingleton').LSDatabaseSingleton;
      const secureReady = await rt.loadModules(SECURE_MODULES).then(
        () => true,
        () => false,
      );
      for (const { chat, secure } of await recentChats(db, ReQL)) {
        const key = String(int64(chat.threadKey));
        if (loc.pathname.match(/\/t\/(\d+)/)?.[1] === key) continue;
        if (secure) {
          if (secureReady) await warmSecureChat(db, ReQL, chat);
        } else if (Date.now() - (askedAt.get(key) ?? 0) > WARM.plainAgainMs) {
          await warmPlainChat(db, ReQL, chat);
        }
      }
    } catch {
    } finally {
      warming = false;
    }
  };

  const scheduleWarm = (delay: number): void => {
    if (!warmChats || warmTimer) return;
    warmTimer = rt.setTimeout(() => {
      warmTimer = null;
      const wait = lastWarm + 20000 - Date.now();
      if (wait > 0) {
        scheduleWarm(wait);
        return;
      }
      lastWarm = Date.now();
      warmRecentChats();
    }, delay);
  };

  if (warmChats && !win.opener) {
    const start = rt.setInterval(async () => {
      if (!chatLinks(doc).length) return;
      rt.clearInterval(start);
      scheduleWarm(8000);
      win.addEventListener('blur', () => scheduleWarm(2000));
      rt.setInterval(() => scheduleWarm(0), 4 * 60 * 1000);
      try {
        await rt.loadModules(['ReQL', 'LSDatabaseSingleton']);
        const db = await win.require?.('LSDatabaseSingleton').LSDatabaseSingleton;
        win.require?.('ReQL').fromTableAscending(db.tables.threads).subscribe(() => scheduleWarm(5000));
      } catch {}
    }, 1000);
  }
}
