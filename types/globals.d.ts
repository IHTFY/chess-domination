import type { ChessBoardElement } from 'chessboard-element';

declare global {
  interface Window {
    // Set by the inline launch script in index.html.
    launchSkipped?: boolean;
    launchExit?: (play: (overlay: HTMLElement) => Animation[], aim?: () => void) => void;
    // Loaded on demand from the shared ad loader (https://ihtfy.com/ads/v1.js).
    ihtfyAds?: {
      show(box: HTMLElement, key: string): void;
      adFree(): Promise<boolean>;
    };
  }

  interface HTMLElementTagNameMap {
    'chess-board': ChessBoardElement;
  }
}
