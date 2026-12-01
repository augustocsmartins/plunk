import {useEffect, useState} from 'react';

/** The value after it has stopped changing for `delay` ms (the lists search 300 ms after the last keystroke, like TryPost). */
export function useDebouncedValue<T>(value: T, delay = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}
