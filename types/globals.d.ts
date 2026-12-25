export {};

declare global {
  interface Window {
    // Set by the inline theme script in index.html, before any other script runs.
    setTheme: (theme: string | null) => void;
    // Set by the inline launch script in index.html.
    launchSkipped?: boolean;
    launchExit?: (play: (overlay: HTMLElement) => Animation[], aim?: () => void) => void;
    // Loaded on demand from the shared ad loader (https://ihtfy.com/ads/v1.js).
    ihtfyAds?: {
      show(box: HTMLElement, key: string): void;
      adFree(): Promise<boolean>;
      // Full-screen ads. A copy of the loader cached from before them lacks these three.
      prepareBreaks?(options?: { sound?: boolean }): void;
      breakReady?(): boolean;
      adBreak?(options: {
        type: 'next' | 'start' | 'pause' | 'browse';
        name?: string;
        // Returning false refuses the ad.
        beforeAd?: () => boolean | undefined;
        afterAd?: () => void;
      }): Promise<boolean>;
    };
  }
}
