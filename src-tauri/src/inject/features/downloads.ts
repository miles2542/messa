import type { FMessDownloadReport } from '../globals.ts';
import type { Runtime } from '../runtime.ts';
import { ATTR_MEDIA, ID_DOWNLOADED } from '../theme/contract.ts';

export function installDownloads(rt: Runtime): void {
  const { win, doc } = rt;

  const downloadedStyle = doc.createElement('style');
  downloadedStyle.textContent = `
    #${ID_DOWNLOADED} {
      position: fixed;
      left: 50%;
      bottom: 24px;
      z-index: 2147483646;
      display: flex;
      align-items: center;
      gap: 12px;
      max-width: min(480px, calc(100vw - 32px));
      box-sizing: border-box;
      padding: 10px 10px 10px 16px;
      border-radius: 10px;
      background: rgba(28, 30, 33, 0.94);
      color: #fff;
      font: 13px/18px system-ui, -apple-system, 'Segoe UI', sans-serif;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.3);
      transform: translate(-50%, 8px);
      opacity: 0;
      transition: opacity 0.15s, transform 0.15s;
      pointer-events: none;
    }
    /* Above the photo viewer's strip of thumbnails. */
    html[${ATTR_MEDIA}] #${ID_DOWNLOADED} { bottom: 100px; }
    #${ID_DOWNLOADED}.shown { opacity: 1; transform: translate(-50%, 0); pointer-events: auto; }
    #${ID_DOWNLOADED} > span { flex: 1 1 auto; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    #${ID_DOWNLOADED} > button {
      flex: none;
      padding: 4px 10px;
      border: 0;
      border-radius: 6px;
      background: rgba(255, 255, 255, 0.16);
      color: inherit;
      font: inherit;
      font-weight: 600;
      cursor: pointer;
    }
    #${ID_DOWNLOADED} > button:hover { background: rgba(255, 255, 255, 0.26); }
  `;
  rt.withRoot((root) => root.append(downloadedStyle));

  let downloadedHide: ReturnType<typeof rt.setTimeout> | 0 = 0;
  let downloadedStays = false;

  const hideDownloadedSoon = (ms: number): void => {
    rt.clearTimeout(downloadedHide);
    downloadedHide = rt.setTimeout(() => doc.getElementById(ID_DOWNLOADED)?.classList.remove('shown'), ms);
  };

  const showDownloadBox = (message: string, id: unknown, stays = false): void => {
    let box = doc.getElementById(ID_DOWNLOADED);
    if (!box) {
      box = doc.createElement('div');
      box.id = ID_DOWNLOADED;
      box.setAttribute('role', 'status');
      box.addEventListener('mouseenter', () => rt.clearTimeout(downloadedHide));
      box.addEventListener('mouseleave', () => {
        if (!downloadedStays) hideDownloadedSoon(2000);
      });
      doc.body.append(box);
    }
    const text = doc.createElement('span');
    text.textContent = message;
    text.title = message;
    box.replaceChildren(text);
    if (id != null) {
      const show = doc.createElement('button');
      show.type = 'button';
      show.textContent = rt.say('Show in folder', 'Mở thư mục');
      show.addEventListener('click', () => {
        rt.invoke('show_download', { id }).catch(() => {});
        hideDownloadedSoon(0);
      });
      box.append(show);
    }
    box.getBoundingClientRect();
    box.classList.add('shown');
    downloadedStays = stays;
    if (stays) rt.clearTimeout(downloadedHide);
    else hideDownloadedSoon(6000);
  };

  win.__fmessDownloaded = ({ ok, name, id }: FMessDownloadReport) => {
    const file = name || rt.say('the file', 'tệp');
    showDownloadBox(
      ok ? rt.say(`Downloaded ${file}`, `Đã tải về ${file}`) : rt.say(`Couldn't download ${file}`, `Không tải được ${file}`),
      ok ? id : null,
    );
  };

  const downloadFromCdn = async (href: string): Promise<void> => {
    const name = decodeURIComponent(new URL(href).pathname.split('/').pop() || '');
    showDownloadBox(rt.say(`Downloading ${name}…`, `Đang tải ${name}…`), null, true);
    try {
      const response = await fetch(href, { credentials: 'omit' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const url = URL.createObjectURL(await response.blob());
      const link = doc.createElement('a');
      link.href = url;
      link.download = name;
      doc.body.append(link);
      link.click();
      link.remove();
      rt.setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch {
      win.__fmessDownloaded?.({ ok: false, name });
    }
  };

  win.addEventListener(
    'click',
    (event) => {
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[download][href]') : null;
      if (!link || event.defaultPrevented) return;
      if (link.protocol === 'https:' && link.hostname.endsWith('.fbcdn.net')) {
        event.preventDefault();
        downloadFromCdn(link.href);
      } else if (link.protocol === 'blob:' && !link.getAttribute('download')) {
        link.setAttribute('download', link.href.split('/').pop() ?? '');
      }
    },
    true,
  );
}
