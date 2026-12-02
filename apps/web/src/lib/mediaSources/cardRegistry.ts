import type {MediaImportStarted} from './types';

/** What a card's tray offers the toolbar's media menu (the menu and the tray are siblings in the composer, so they meet here). */
export interface CardMediaApi {
  /** Shows a started import as a pending tile of this card's tray. */
  track: (started: MediaImportStarted) => Promise<void>;
  /** Opens the file picker of this card's tray. */
  pickFiles: () => void;
}

const cards = new Map<string, CardMediaApi>();

export const registerCardMedia = (key: string, api: CardMediaApi): (() => void) => {
  cards.set(key, api);
  return () => {
    if (cards.get(key) === api) cards.delete(key);
  };
};
export const cardMedia = (key: string): CardMediaApi | undefined => cards.get(key);
