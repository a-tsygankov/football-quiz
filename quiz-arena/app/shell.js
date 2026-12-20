// Updates and install for every Quiz Arena page.
import { QUIZ_VERSION, checkUiVersion } from './version.js';
// Follows skills/release-engineering and pwa-reference/UPDATE.md in a-tsygankov/tools.
const banner = document.querySelector('#updateNotice');
const bannerText = document.querySelector('#updateText');
let waitingWorker;
let reloading = false;
let registration;
function showBanner() {
    bannerText.textContent = 'A new version of Quiz Arena is available.';
    document.querySelector('#reload').textContent = 'Reload';
    banner.dataset.confirm = '';
    banner.hidden = false;
}
let busy = () => false;
let busyWarning = '';
function reloadToUpdate() {
    if (busy() && banner.dataset.confirm !== 'yes') {
        bannerText.textContent = busyWarning;
        document.querySelector('#reload').textContent = 'Reload anyway';
        banner.dataset.confirm = 'yes';
        return;
    }
    reloading = true;
    if (waitingWorker && waitingWorker.state === 'installed')
        waitingWorker.postMessage({ type: 'SKIP_WAITING' });
    else
        location.reload();
}
async function checkVersion() {
    if (document.visibilityState !== 'visible')
        return;
    const result = await checkUiVersion({ ui: QUIZ_VERSION }, '/quiz/version.json');
    if (result.status === 'update') {
        showBanner();
        registration?.update().catch(() => { });
    }
}
/**
 * The version check, update banner and install button shared by every Quiz Arena page.
 * `isBusy` says whether reloading now would lose something; the banner then asks first.
 */
export function wireShell(isBusy, warning) {
    busy = isBusy;
    busyWarning = warning;
    document.querySelector('#quizVersion').textContent = QUIZ_VERSION;
    document.querySelector('#reload').onclick = reloadToUpdate;
    document.querySelector('#dismiss').onclick = () => { banner.hidden = true; };
    void checkVersion();
    window.addEventListener('online', () => void checkVersion());
    window.addEventListener('pageshow', () => void checkVersion());
    document.addEventListener('visibilitychange', () => void checkVersion());
    if ('serviceWorker' in navigator) {
        const sw = navigator.serviceWorker;
        // The first install claims an uncontrolled page; that is not an update.
        let controlled = !!sw.controller;
        sw.addEventListener('controllerchange', () => {
            if (reloading)
                location.reload();
            else if (controlled)
                showBanner(); // another tab activated the release; let this player choose
            controlled = true;
        });
        const offer = (worker) => { waitingWorker = worker; showBanner(); };
        sw.register('/quiz/quiz-worker.js', { scope: '/quiz/', updateViaCache: 'none' }).then(reg => {
            registration = reg;
            const watch = (worker) => worker?.addEventListener('statechange', () => {
                if (worker.state === 'installed' && sw.controller)
                    offer(worker);
            });
            if (reg.waiting && sw.controller)
                offer(reg.waiting);
            watch(reg.installing);
            reg.addEventListener('updatefound', () => watch(reg.installing));
            const check = () => {
                if (document.visibilityState === 'visible' && navigator.onLine)
                    reg.update().catch(() => { });
            };
            check();
            document.addEventListener('visibilitychange', check);
            window.addEventListener('online', check);
            window.addEventListener('pageshow', check);
            setInterval(check, 15 * 60 * 1000);
        }).catch(error => console.warn('Service worker unavailable', error));
    }
    let pending = null;
    const install = document.querySelector('#install');
    window.addEventListener('beforeinstallprompt', event => {
        event.preventDefault();
        pending = event;
        install.hidden = false;
    });
    install.onclick = async () => {
        const prompt = pending;
        pending = null;
        install.hidden = true;
        await prompt?.prompt();
    };
    window.addEventListener('appinstalled', () => { pending = null; install.hidden = true; });
}
