// @ts-nocheck -- existing strict-lint exception, tracked in #54
// Registers the service worker and offers updates without interrupting play.
const UPDATE_CHECK_MS = 60 * 60 * 1000;

let reloading = false;
let updateRequested = false;

function reloadOnce() {
  if (reloading) return;
  reloading = true;
  location.reload();
}

/** @param {() => void} onUpdate */
function promptForUpdate(onUpdate) {
  document.querySelector('.toast')?.remove();
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.setAttribute('role', 'status');
  toast.innerHTML = '<span>New version available</span><button class="toast-action" type="button">Update</button>';
  toast.querySelector('button').addEventListener('click', onUpdate, { once: true });
  document.body.append(toast);
}

function promptForWaiting(worker) {
  promptForUpdate(() => {
    if (worker.state === 'redundant') return;
    updateRequested = true;
    if (worker.state === 'activated' || navigator.serviceWorker.controller === worker) {
      reloadOnce();
      return;
    }
    worker.postMessage({ type: 'SKIP_WAITING' });
  });
}

function watchWorker(worker) {
  worker?.addEventListener('statechange', () => {
    if (worker.state === 'installed' && navigator.serviceWorker.controller) promptForWaiting(worker);
  });
}

async function init() {
  if (!('serviceWorker' in navigator)) return;
  let controlled = Boolean(navigator.serviceWorker.controller);

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // The first claim on a fresh install needs no reload; only an update does.
    if (!controlled) {
      controlled = true;
      return;
    }
    if (updateRequested) {
      reloadOnce();
      return;
    }
    // Another tab activated the update; keep this tab's board until the player chooses Update.
    promptForUpdate(reloadOnce);
  });

  const reg = await navigator.serviceWorker.register('./service-worker.js', { updateViaCache: 'none' });

  if (reg.waiting && navigator.serviceWorker.controller) promptForWaiting(reg.waiting);
  watchWorker(reg.installing);
  reg.addEventListener('updatefound', () => watchWorker(reg.installing));

  const check = () => reg.update().catch(() => {});
  setInterval(check, UPDATE_CHECK_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') check();
  });
}

init().catch(err => console.error('Service worker not registered.', err));
