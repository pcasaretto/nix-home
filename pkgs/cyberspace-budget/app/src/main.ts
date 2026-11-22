import { mount } from 'svelte';
import App from './App.svelte';
import './style.css';
mount(App, { target: document.getElementById('app')! });
if (import.meta.env.PROD) {
  navigator.serviceWorker?.addEventListener('message', event => {
    if (event.data?.type === 'BUDGET_UPDATE_AVAILABLE') window.dispatchEvent(new Event('budget-pwa-update'));
  });
  import('./pwa').then(async ({ registerPwa }) => {
    const error = await registerPwa({ production: true, secure: isSecureContext, serviceWorker: navigator.serviceWorker });
    if (error) window.dispatchEvent(new CustomEvent('budget-pwa-error', { detail: error }));
  }).catch(error => window.dispatchEvent(new CustomEvent('budget-pwa-error', { detail: `Offline installation could not be enabled: ${error instanceof Error ? error.message : 'registration failed'}` })));
}
