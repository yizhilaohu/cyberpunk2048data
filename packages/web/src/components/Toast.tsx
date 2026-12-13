/** 轻提示：底部居中浮出一行字，两秒多自动消失；读屏通过 aria-live 读到。 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './Icon.tsx';

type Tone = 'ok' | 'warn';
interface ToastItem {
  id: number;
  text: string;
  tone: Tone;
  leaving: boolean;
}

const ToastContext = createContext<(text: string, tone?: Tone) => void>(() => undefined);

export function useToast(): (text: string, tone?: Tone) => void {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  useEffect(
    () => () => {
      for (const t of timers.current) clearTimeout(t);
    },
    [],
  );

  const later = (fn: () => void, ms: number) => {
    const t = setTimeout(() => {
      timers.current.delete(t);
      fn();
    }, ms);
    timers.current.add(t);
  };

  const show = useCallback((text: string, tone: Tone = 'ok') => {
    const id = ++seq.current;
    setItems((list) => [...list.slice(-2), { id, text, tone, leaving: false }]);
    later(() => setItems((list) => list.map((x) => (x.id === id ? { ...x, leaving: true } : x))), 2400);
    later(() => setItems((list) => list.filter((x) => x.id !== id)), 2600);
  }, []);

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast toast-${t.tone}${t.leaving ? ' is-leaving' : ''}`}>
            <Icon name={t.tone === 'ok' ? 'check' : 'alert'} size={16} />
            <span>{t.text}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
