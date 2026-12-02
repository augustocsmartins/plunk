import {Input, Popover, PopoverContent, PopoverTrigger} from '@plunk/ui';
import {useEffect, useRef, useState} from 'react';

const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

const PRESETS = [
  '#000000', '#737373', '#ffffff', '#ef4444', '#f97316', '#f59e0b', '#eab308', '#84cc16', '#22c55e',
  '#10b981', '#14b8a6', '#06b6d4', '#0ea5e9', '#3b82f6', '#6366f1', '#8b5cf6', '#d946ef', '#ec4899',
];

type Rgb = [number, number, number];

const hexToRgb = (hex: string): Rgb | null => {
  const clean = hex.replace('#', '');
  if (clean.length === 3) return [parseInt(clean[0]! + clean[0], 16), parseInt(clean[1]! + clean[1], 16), parseInt(clean[2]! + clean[2], 16)];
  if (clean.length === 6 || clean.length === 8) return [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)];
  return null;
};

const rgbToHex = ([r, g, b]: Rgb): string => {
  const part = (n: number) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
};

const rgbToHsv = ([r, g, b]: Rgb): Rgb => {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255] as const;
  const max = Math.max(rn, gn, bn);
  const d = max - Math.min(rn, gn, bn);
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, max === 0 ? 0 : d / max, max];
};

const hsvToRgb = ([h, s, v]: Rgb): Rgb => {
  const c = v * s;
  const hh = h / 60;
  const x = c * (1 - Math.abs((hh % 2) - 1));
  const [r, g, b] = hh < 1 ? [c, x, 0] : hh < 2 ? [x, c, 0] : hh < 3 ? [0, c, x] : hh < 4 ? [0, x, c] : hh < 5 ? [x, 0, c] : [c, 0, x];
  const m = v - c;
  return [(r! + m) * 255, (g! + m) * 255, (b! + m) * 255];
};

/** A color field: a swatch that opens a picker (saturation, hue, hex text, presets) next to the hex input (TryPost `HexColorInput`). */
/** The hue, saturation and value of a hex colour; a grey keeps the hue it had. */
function hsvOf(hex: string | null | undefined, previous: Rgb): Rgb {
  const rgb = hex && HEX_RE.test(hex) ? hexToRgb(hex) : null;
  if (!rgb) return previous;
  const next = rgbToHsv(rgb);
  return [next[1] > 0 ? next[0] : previous[0], next[1], next[2]];
}

export function HexColorInput({value, onChange, name, placeholder = '#000000', disabled = false}: {
  value: string | null | undefined; onChange: (value: string | null) => void; name?: string; placeholder?: string; disabled?: boolean;
}) {
  const [text, setText] = useState(value ?? '');
  const [hsv, setHsv] = useState<Rgb>(() => hsvOf(value, [0, 1, 1]));
  const svRef = useRef<HTMLDivElement>(null);
  const hueRef = useRef<HTMLDivElement>(null);
  const valid = text === '' || HEX_RE.test(text);

  const syncFrom = (hex: string) => setHsv(previous => hsvOf(hex, previous));

  // A new value from outside refreshes the text and the picker (state adjusted while rendering, not in an effect).
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setText(value ?? '');
    if (value) syncFrom(value);
  }

  const emit = (next: Rgb) => {
    setHsv(next);
    const hex = rgbToHex(hsvToRgb(next));
    setText(hex);
    onChange(hex);
  };

  const fromPointer = (event: React.PointerEvent, el: HTMLElement | null, apply: (x: number, y: number) => Rgb) => {
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = Math.min(Math.max(event.clientX - rect.left, 0), rect.width);
    const y = Math.min(Math.max(event.clientY - rect.top, 0), rect.height);
    emit(apply(rect.width === 0 ? 0 : x / rect.width, rect.height === 0 ? 0 : y / rect.height));
  };

  const onText = (event: React.ChangeEvent<HTMLInputElement>) => {
    let next = event.target.value;
    if (next !== '' && !next.startsWith('#')) next = `#${next}`;
    next = next.slice(0, 9);
    setText(next);
    if (next === '') onChange(null);
    else if (HEX_RE.test(next)) {
      onChange(next.toLowerCase());
      syncFrom(next);
    }
  };

  const hueColor = rgbToHex(hsvToRgb([hsv[0], 1, 1]));
  return (
    <div className="flex items-center gap-2">
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            aria-label={placeholder}
            data-testid="hex-color-swatch"
            className="size-9 shrink-0 cursor-pointer rounded-md border border-neutral-300 bg-white transition hover:ring-2 hover:ring-neutral-300 disabled:cursor-not-allowed disabled:opacity-50"
            style={valid && text !== '' ? {backgroundColor: text} : undefined}
          />
        </PopoverTrigger>
        <PopoverContent className="w-64 space-y-3 p-3" align="start">
          <div
            ref={svRef}
            className="relative h-40 w-full cursor-crosshair touch-none overflow-hidden rounded-md"
            style={{backgroundColor: hueColor, backgroundImage: 'linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, transparent)'}}
            onPointerDown={event => {
              (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
              fromPointer(event, svRef.current, (x, y) => [hsv[0], x, 1 - y]);
            }}
            onPointerMove={event => event.buttons !== 0 && fromPointer(event, svRef.current, (x, y) => [hsv[0], x, 1 - y])}
          >
            <div className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow ring-1 ring-black/40" style={{left: `${hsv[1] * 100}%`, top: `${(1 - hsv[2]) * 100}%`}} />
          </div>
          <div
            ref={hueRef}
            className="relative h-3 w-full cursor-pointer touch-none rounded-full"
            style={{background: 'linear-gradient(to right, #f00 0%, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00 100%)'}}
            onPointerDown={event => {
              (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
              fromPointer(event, hueRef.current, x => [x * 360, hsv[1], hsv[2]]);
            }}
            onPointerMove={event => event.buttons !== 0 && fromPointer(event, hueRef.current, x => [x * 360, hsv[1], hsv[2]])}
          >
            <div className="pointer-events-none absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-transparent shadow ring-1 ring-black/40" style={{left: `${(hsv[0] / 360) * 100}%`}} />
          </div>
          <Input value={text} placeholder={placeholder} className={`font-mono ${valid ? '' : 'border-red-500'}`} spellCheck={false} aria-label={placeholder} onChange={onText} />
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map(hex => (
              <button key={hex} type="button" aria-label={hex} className="size-5 cursor-pointer rounded-full border border-neutral-200 transition-transform hover:scale-110" style={{backgroundColor: hex}} onClick={() => {
                setText(hex);
                syncFrom(hex);
                onChange(hex);
              }} />
            ))}
          </div>
        </PopoverContent>
      </Popover>
      <Input value={text} name={name} placeholder={placeholder} disabled={disabled} className={`min-w-0 flex-1 font-mono ${valid ? '' : 'border-red-500'}`} spellCheck={false} aria-label={placeholder} onChange={onText} />
    </div>
  );
}
