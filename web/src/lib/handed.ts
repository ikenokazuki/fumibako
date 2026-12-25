// Which first-time links the sender has opened in a mail program or copied. Kept in this browser, so the server learns nothing new.
// shortcut: another browser shows these links as unsent again; keep this on the server if people send from several devices.
import { useMemo, useSyncExternalStore } from "react";

const KEY = "fumibako.handed";
const read = () => localStorage.getItem(KEY) ?? "[]";
const changes = new EventTarget();
const subscribe = (f: () => void) => {
  changes.addEventListener("change", f);
  addEventListener("storage", f);
  return () => {
    changes.removeEventListener("change", f);
    removeEventListener("storage", f);
  };
};

export function useHanded(): Set<string> {
  const stored = useSyncExternalStore(subscribe, read);
  return useMemo(() => new Set(JSON.parse(stored) as string[]), [stored]);
}
export function markHanded(grantId: string): void {
  const ids = new Set(JSON.parse(read()) as string[]).add(grantId);
  localStorage.setItem(KEY, JSON.stringify([...ids].slice(-1000)));
  changes.dispatchEvent(new Event("change"));
}

/** How many first-time links of a delivery still have to be sent, and how many wait for the recipient. */
export function waitingFor(p: { state: string; mine: number; waiting: string | null }, handed: Set<string>): { unsent: number; waiting: number } {
  const ids = p.state === "ready" ? (p.waiting?.split("\n") ?? []) : [];
  const unsent = p.mine ? ids.filter((id) => !handed.has(id)).length : 0;
  return { unsent, waiting: ids.length - unsent };
}
