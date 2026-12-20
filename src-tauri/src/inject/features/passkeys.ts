import type { Runtime } from '../runtime.ts';
import { ID_PASSKEY_NOTE } from '../theme/contract.ts';

export function installPasskeys(rt: Runtime): void {
  const { win, doc } = rt;

  const passkeyStyle = doc.createElement('style');
  passkeyStyle.textContent = `
    #${ID_PASSKEY_NOTE} {
      position: fixed;
      left: 50%;
      bottom: 24px;
      z-index: 2147483646;
      display: flex;
      align-items: center;
      gap: 12px;
      width: max-content;
      max-width: min(520px, calc(100vw - 32px));
      box-sizing: border-box;
      padding: 12px 12px 12px 16px;
      border-radius: 10px;
      background: rgba(28, 30, 33, 0.96);
      color: #fff;
      font: 13px/18px system-ui, -apple-system, 'Segoe UI', sans-serif;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.3);
      transform: translateX(-50%);
    }
    #${ID_PASSKEY_NOTE} > span { flex: 1 1 auto; }
    #${ID_PASSKEY_NOTE} > button {
      flex: none;
      padding: 4px 12px;
      border: 0;
      border-radius: 6px;
      background: rgba(255, 255, 255, 0.16);
      color: inherit;
      font: inherit;
      font-weight: 600;
      cursor: pointer;
    }
    #${ID_PASSKEY_NOTE} > button:hover { background: rgba(255, 255, 255, 0.26); }
  `;
  rt.withRoot((root) => root.append(passkeyStyle));

  const showPasskeyNote = (): void => {
    if (doc.getElementById(ID_PASSKEY_NOTE) || !doc.body) return;
    const box = doc.createElement('div');
    box.id = ID_PASSKEY_NOTE;
    box.setAttribute('role', 'alert');
    const text = doc.createElement('span');
    text.textContent = rt.say(
      'Passkeys can\'t be used in Messa. Choose “Try another way” and sign in with a code from your authenticator app or a text message.',
      'Messa không dùng được passkey. Hãy chọn “Thử cách khác” và đăng nhập bằng mã từ ứng dụng xác thực hoặc tin nhắn SMS.',
    );
    const ok = doc.createElement('button');
    ok.type = 'button';
    ok.textContent = 'OK';
    ok.addEventListener('click', () => box.remove());
    box.append(text, ok);
    doc.body.append(box);
  };

  const credentials = (win as unknown as { CredentialsContainer?: { prototype?: { get?: (...args: unknown[]) => Promise<unknown> } } })
    .CredentialsContainer?.prototype;
  const nativeGet = credentials?.get;
  if (credentials && nativeGet) {
    credentials.get = function (this: unknown, ...args: unknown[]) {
      const options = args[0] as { publicKey?: unknown; mediation?: string } | undefined;
      const result = nativeGet.apply(this, args);
      if (options?.publicKey && options.mediation !== 'conditional') {
        result.catch((error: { name?: string } | undefined) => {
          if (error?.name === 'NotAllowedError') showPasskeyNote();
        });
      }
      return result;
    };
  }
}
