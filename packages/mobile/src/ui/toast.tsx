import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Clipboard from "expo-clipboard";
import { haptic } from "./haptics";
import { ToastView } from "./primitives";

const ToastContext = createContext<(text: string) => void>(() => undefined);

/** Sits outside the overlay root, so it is above every sheet and every sheet can call it. */
export function ToastRoot({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const show = useCallback((text: string) => {
    haptic.confirm();
    clearTimeout(timer.current);
    setToast({ id: Date.now(), text });
    timer.current = setTimeout(() => setToast(null), 1700);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <ToastContext.Provider value={show}>
      {children}
      {toast ? <ToastView key={toast.id} text={toast.text} top={insets.top + 10} /> : null}
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);

const SECRET_MS = 60_000;

/** Copies recovery words or a key, then empties the clipboard after a minute if they are still on it. */
export function useCopySecret() {
  const toast = useToast();
  return useCallback((text: string, said = "Copied. Keep it somewhere safe.") => {
    // Sensitive: Android then hides the words in the preview it shows over the app.
    void Clipboard.setStringAsync(text, { android: { isSensitive: true } }).then(() => {
      toast(said);
      setTimeout(() => {
        void Clipboard.getStringAsync().then((now) => { if (now === text) return Clipboard.setStringAsync(""); }).catch(() => undefined);
      }, SECRET_MS);
    });
  }, [toast]);
}

export function useCopy() {
  const toast = useToast();
  return useMemo(() => (text: string, said = "Copied") => { void Clipboard.setStringAsync(text).then(() => toast(said)); }, [toast]);
}
