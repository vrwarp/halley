import { useCallback, useEffect, useRef, useState } from 'react';
import { plainError } from './api.js';

/** Loads something when the screen opens (and when `key` changes); `reload` asks again. */
export function useLoad<T>(load: () => Promise<T>, key: string = '') {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const genRef = useRef(0);
  /** A load the person is waiting for is under way: a quiet refresh must not take its place. */
  const loudRef = useRef(false);

  const reload = useCallback(async (opts?: { quiet?: boolean }) => {
    if (opts?.quiet && loudRef.current) return;
    const gen = ++genRef.current;
    if (!opts?.quiet) {
      loudRef.current = true;
      setLoading(true);
    }
    try {
      const next = await loadRef.current();
      if (gen !== genRef.current) return;
      setData(next);
      setError(null);
    } catch (err) {
      if (gen !== genRef.current) return;
      // A quiet refresh that fails keeps what is on screen
      if (!opts?.quiet) setError(plainError(err, 'This could not be loaded. Please try again.'));
    } finally {
      if (gen === genRef.current) {
        loudRef.current = false;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void reload();
    return () => {
      genRef.current++;
      loudRef.current = false;
    };
  }, [key, reload]);

  return { data, setData, loading, error, reload };
}
