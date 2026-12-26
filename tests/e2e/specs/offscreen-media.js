// Synthetic E2E: verifies offscreen muted looping <video> pausing and resuming
// while leaving srcObject call videos, user-paused videos, and unmuted videos untouched.
const t = window.__messaTest;
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

// 16x16 2s VP8 WebM data URL so WebView2 natively decodes and plays real <video> elements.
const SAMPLE_WEBM =
  'data:video/webm;base64,' +
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwH/////////EU2bdKtNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHLTbuMU6uEElTDZ1OsggEY7AEAAAAAAABoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmpSrXsYMPQkBNgIxMYXZmNjMuMS4xMDJXQYxMYXZmNjMuMS4xMDIWVK5ryK4BAAAAAAAAP9eBAXPFiLan9tZzWnqenIEAIrWcg3VuZIiBAIaFVl9WUDiDgQEj44OEC+vCAOCQsIEQuoEQmoECVbCEVbmBARJUw2fWc3OfY8CAZ8iZRaOHRU5DT0RFUkSHjExhdmY2My4xLjEwMnNzsWPAi2PFiLan9tZzWnqeZ8igRaOHRU5DT0RFUkSHk0xhdmM2My4xLjEwMiBsaWJ2cHgfQ7Z1QLTngQCjvIEAAICwAgCdASoQABAAAEcIhYWIhYSIAgICdaoD+AIM/SgA/v9NEv/8WFfxYV/FhX/xYV/8/M7txfzmAKOVgQDIALEBAAEQEAAYABhYL/QACAAAo5WBAZAAsQEAARAQABgAGFgv9AAIAACjlYECWACxAQABEBAAGAAYWC/0AAgAAKOVgQMgALEBAAEQEAAYABhYL/QACAAAo5WBA+gAsQEAARAQABgAGFgv9AAIAAAfQ7Z14OeCBLCjlYEAAACxAQABEBAAGAAYWC/0AAgAAKOVgQDIALEBAAEQEBRgAGFgv9AAIAAAo5WBAZAAsQEAARAQABgAGFgv9AAIAACjlYECWACxAQABEBAAGAAYWC/0AAgAAA==';

const canvas = document.createElement('canvas');
canvas.width = 16;
canvas.height = 16;
const ctx = canvas.getContext('2d');
ctx.fillStyle = '#0084ff';
ctx.fillRect(0, 0, 16, 16);
const stream = canvas.captureStream(5);

// Trigger a real user click so unmuted playback is permitted by autoplay policy.
const host = document.createElement('div');
host.style.cssText = 'position:fixed;inset:0;pointer-events:auto;z-index:2147483600;';
const activateBtn = document.createElement('button');
activateBtn.textContent = 'activate';
activateBtn.style.cssText = 'position:fixed;top:8px;left:8px;width:60px;height:24px;';
host.append(activateBtn);

const makeVideo = (opts) => {
  const v = document.createElement('video');
  v.width = 48;
  v.height = 48;
  v.playsInline = true;
  v.loop = Boolean(opts.loop);
  v.muted = Boolean(opts.muted);
  v.volume = opts.volume ?? 1;
  v.style.cssText = `position:fixed;left:${opts.left}px;top:40px;width:48px;height:48px;background:#000;`;
  if (opts.srcObject) {
    v.srcObject = opts.srcObject;
  } else {
    v.src = SAMPLE_WEBM;
  }
  host.append(v);
  return v;
};

const gifVideo = makeVideo({ muted: true, loop: true, left: 10 });
const userPausedVideo = makeVideo({ muted: true, loop: true, left: 70 });
const callVideo = makeVideo({ muted: true, loop: true, left: 130, srcObject: stream });
const unmutedVideo = makeVideo({ muted: false, loop: true, left: 190, volume: 0.01 });

document.body.append(host);

try {
  await t.click(activateBtn);
  await t.sleep(100);

  await gifVideo.play();
  await userPausedVideo.play();
  await callVideo.play();
  await unmutedVideo.play();

  await t.waitFor(() => !gifVideo.paused && !userPausedVideo.paused && !callVideo.paused && !unmutedVideo.paused, 4000);

  // User explicitly pauses userPausedVideo before scrolling offscreen.
  userPausedVideo.pause();
  assert(userPausedVideo.paused === true, 'userPausedVideo did not pause');

  // Move all four videos far offscreen.
  for (const v of [gifVideo, userPausedVideo, callVideo, unmutedVideo]) {
    v.style.top = '3000px';
  }

  const gifPausedOffscreen = await t.waitFor(() => gifVideo.paused === true, 4000);
  assert(gifPausedOffscreen, 'eligible muted looping video did not pause offscreen');

  await t.sleep(300);
  assert(callVideo.paused === false, 'srcObject call video was paused offscreen');
  assert(unmutedVideo.paused === false, 'unmuted video was paused offscreen');
  assert(userPausedVideo.paused === true, 'user-paused video changed state offscreen');

  // Return all four videos to the viewport.
  for (const v of [gifVideo, userPausedVideo, callVideo, unmutedVideo]) {
    v.style.top = '40px';
  }

  const gifResumedOnscreen = await t.waitFor(() => gifVideo.paused === false, 4000);
  assert(gifResumedOnscreen, 'auto-paused muted looping video did not resume onscreen');

  await t.sleep(300);
  assert(userPausedVideo.paused === true, 'user-paused video was auto-resumed');
  assert(callVideo.paused === false, 'srcObject call video stopped playing');
  assert(unmutedVideo.paused === false, 'unmuted video stopped playing');

  return {
    ok: true,
    gifPausedOffscreen: true,
    gifResumedOnscreen: true,
    userPausedUntouched: true,
    callVideoUntouched: true,
    unmutedVideoUntouched: true,
  };
} finally {
  for (const track of stream.getTracks()) track.stop();
  host.remove();
}
