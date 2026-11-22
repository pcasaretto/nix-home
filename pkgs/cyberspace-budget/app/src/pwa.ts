export type PwaEnvironment = {
  production: boolean;
  secure: boolean;
  serviceWorker?: { register(url: string): Promise<unknown> };
};

export async function registerPwa(env: PwaEnvironment): Promise<string | null> {
  if (!env.production) return null;
  if (!env.secure) return 'Offline installation requires a secure context (HTTPS or localhost).';
  if (!env.serviceWorker) return 'This browser does not support service workers; offline installation is unavailable.';
  try {
    await env.serviceWorker.register('/sw.js');
    return null;
  } catch (error) {
    return `Offline installation could not be enabled: ${error instanceof Error ? error.message : 'registration failed'}`;
  }
}
