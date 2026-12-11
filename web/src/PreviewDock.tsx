import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

type Entry = { owner: symbol; body: ReactNode; label: string; detached?: boolean; close: () => void };
const Dock = createContext<((entry: Entry) => () => void) | null>(null);

export function PreviewDock({ children }: { children: ReactNode }) {
  const [entry, setEntry] = useState<Entry | null>(null);
  const active = useRef<Entry | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const show = useCallback((next: Entry) => {
    if (active.current?.owner !== next.owner) {
      active.current?.close();
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    active.current = next;
    setEntry(next);
    return () => {
      if (active.current !== next) return;
      const detached = {...next, detached:true, close:()=>{}};
      active.current = detached;
      setEntry(detached);
    };
  }, []);
  function close() {
    active.current?.close();
    active.current = null;
    setEntry(null);
    if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
  }
  return (
    <Dock.Provider value={show}>
      {children}
      {entry &&
        createPortal(
          <aside className="video-preview-dock" role="dialog" aria-label={entry.label} data-detached={entry.detached || undefined}>
            <button
              className="dock-close studio-dialog-close"
              type="button"
              aria-label="关闭预览"
              onClick={close}
            >
              ×
            </button>
            {entry.body}
          </aside>,
          document.body,
        )}
    </Dock.Provider>
  );
}

// Keep the player mounted when its list, filters, or route changes.
export function useDockedPreview(
  id: string,
  body: ReactNode,
  onClose: () => void,
  label: string,
  version?: boolean,
) {
  const show = useContext(Dock),
    owner = useRef(Symbol()),
    latest = useRef({ body, onClose });
  latest.current = { body, onClose };
  useLayoutEffect(() => {
    return show?.({ owner: owner.current, body: latest.current.body, label, close: () => latest.current.onClose() });
  }, [show, id, label, version]);
}
