/** White text keeps a contrast of at least 3:1 on a color up to this relative luminance: (1 + 0.05) / (0.3 + 0.05). */
const WHITE_TEXT_UP_TO_LUMINANCE = 0.3;

/** A label's color as every entry point stores it. */
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

const DARK_TEXT = '#0a0a0a';
const LIGHT_TEXT = '#ffffff';

/** One sRGB channel (0-255) as linear light, as WCAG measures it. */
const linear = (channel: number): number => {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};

/**
 * The text color of a label's chip on its color (`#RRGGBB`): white whenever it still reads, near black only on a light color
 * where white would fade. Anything else is no color to read, so it gets none (TryPost `resources/js/lib/labelColor.ts`).
 */
export const labelTextColor = (hex: string): string | undefined => {
  if (!HEX_COLOR.test(hex)) return undefined;
  const [red, green, blue] = [1, 3, 5].map(start => linear(Number.parseInt(hex.slice(start, start + 2), 16)));
  const luminance = 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
  return luminance <= WHITE_TEXT_UP_TO_LUMINANCE ? LIGHT_TEXT : DARK_TEXT;
};
