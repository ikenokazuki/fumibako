import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from "react";
import { ApiError } from "../../shared/client/api.ts";
import { useT, type Key } from "./i18n/index.tsx";
import { api } from "./lib/session.tsx";

export function useErrorText(): (e: unknown) => string {
  const { t, has } = useT();
  return useCallback((e) => {
    const code = e instanceof ApiError ? e.code : e instanceof Error && /^[A-Z_]+$/.test(e.message) ? e.message : "UNEXPECTED";
    if (has(`err.${code}`)) return t(`err.${code}` as Key);
    return code.startsWith("INVALID_") ? t("err.INVALID") : `${t("err.UNEXPECTED")} (${code})`;
  }, [t, has]);
}

/** Runs one action at a time and keeps its error for display. */
export function useAction(): { busy: boolean; error: unknown; run: (f: () => Promise<unknown>) => Promise<void>; clear: () => void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const running = useRef(false);
  const run = useCallback(async (f: () => Promise<unknown>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(e);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);
  return { busy, error, run, clear: () => setError(null) };
}

export function useData<T>(path: string | null): { data: T | undefined; error: unknown; reload: () => Promise<void> } {
  const [state, set] = useState<{ path: string | null; data?: T; error?: unknown }>({ path });
  const latest = useRef(path);
  latest.current = path;
  const reload = useCallback(async () => {
    if (!path) return;
    const next = await api.json<T>("GET", path).then((data) => ({ path, data }), (error: unknown) => ({ path, error }));
    if (latest.current === path) set(next);
  }, [path]);
  useEffect(() => { void reload(); }, [reload]);
  const current = state.path === path ? state : { path };
  return { data: current.data, error: "error" in current ? current.error : null, reload };
}

export function Alert({ error, children }: { error?: unknown; children?: ReactNode }) {
  const text = useErrorText();
  // Always in the page, so screen readers notice when text appears in it.
  return <div role="alert" className={error || children ? "alert" : undefined}>{error ? text(error) : children}</div>;
}

export function Loading() {
  const { t } = useT();
  return <p role="status" className="muted">{t("loading")}</p>;
}

/** Shows the data, the error, or that it is loading. */
export function Loaded<T>({ from, children }: { from: { data: T | undefined; error: unknown }; children: (d: T) => ReactNode }) {
  if (from.data !== undefined) return children(from.data);
  return from.error ? <Alert error={from.error} /> : <Loading />;
}

export function Field({ label, hint, children, ...input }: { label: string; hint?: ReactNode; children?: (id: string, hintId: string | undefined) => ReactNode } & Omit<InputHTMLAttributes<HTMLInputElement>, "children">) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint && <p id={hintId} className="hint">{hint}</p>}
      {children ? children(id, hintId) : <input id={id} aria-describedby={hintId} {...input} />}
    </div>
  );
}

export function Check({ label, hint, ...input }: { label: ReactNode; hint?: ReactNode } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className="check">
      <input type="checkbox" id={id} aria-describedby={hint ? `${id}-hint` : undefined} {...input} />
      <div><label htmlFor={id}>{label}</label>{hint && <p id={`${id}-hint`} className="hint">{hint}</p>}</div>
    </div>
  );
}

export function Form({ onSubmit, onChange, children }: { onSubmit: (data: (name: string) => string) => unknown; onChange?: () => void; children: ReactNode }) {
  return (
    <form onChange={onChange} onSubmit={(e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      const d = new FormData(e.currentTarget);
      void onSubmit((name) => String(d.get(name) ?? "").trim());
    }}>{children}</form>
  );
}

/** Copies text and says so in a live region next to the button. */
export function Copy({ text, label, primary, onCopied }: { text: string; label?: string; primary?: boolean; onCopied?: (() => void) | undefined }) {
  const { t } = useT();
  const [state, set] = useState<"" | "copied" | "copyFailed">("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <span className="copy">
      <button type="button" className={primary ? undefined : "secondary"} onClick={async () => {
        clearTimeout(timer.current);
        set("");
        const next = await navigator.clipboard.writeText(text).then(() => "copied" as const, () => "copyFailed" as const);
        set(next);
        if (next === "copied") onCopied?.();
        timer.current = setTimeout(() => set(""), 2500);
      }}>{label ?? t("copy")}</button>
      <span role="status" className="tip">{state && t(state)}</span>
    </span>
  );
}

/** A secret or link that is shown for copying. */
export function CopyBox({ label, value, onCopied }: { label: string; value: string; onCopied?: () => void }) {
  return (
    <div className="copybox">
      <Field label={label} readOnly value={value} onFocus={(e) => e.currentTarget.select()} />
      <Copy text={value} onCopied={onCopied} />
    </div>
  );
}

export function Progress({ label, done, total }: { label: string; done: number; total: number }) {
  const id = useId();
  const percent = total ? Math.floor((done / total) * 100) : 100;
  return (
    <div className="progress">
      <label htmlFor={id}>{label}</label>
      <progress id={id} value={done} max={total || 1} />
      <span aria-hidden="true">{percent}%</span>
    </div>
  );
}

/** Asks before something that cannot be undone. The native dialog handles focus and Escape. */
export function Confirm({ trigger, title, children, action, onConfirm, danger = true }: { trigger: string; title: string; children: ReactNode; action: string; onConfirm: () => Promise<unknown>; danger?: boolean }) {
  const { t } = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const { busy, error, run, clear } = useAction();
  return (
    <>
      <button type="button" className={danger ? "danger" : "secondary"} onClick={() => { clear(); ref.current!.showModal(); }}>{trigger}</button>
      <dialog ref={ref} aria-labelledby={titleId}>
        <h2 id={titleId}>{title}</h2>
        <div>{children}</div>
        <Alert error={error} />
        <div className="actions">
          <button type="button" className="secondary" autoFocus onClick={() => ref.current!.close()}>{t("cancel")}</button>
          <button type="button" className={danger ? "danger" : ""} disabled={busy} onClick={() => run(async () => { await onConfirm(); ref.current?.close(); })}>{action}</button>
        </div>
      </dialog>
    </>
  );
}

export function useTitle(title: string): void {
  useEffect(() => { document.title = `${title} | Fumibako`; }, [title]);
}
/** `arrived`: the page replaced another one without a change of address, so focus moves to its heading. */
export function Page({ title, children, narrow, arrived }: { title: string; children: ReactNode; narrow?: boolean; arrived?: boolean }) {
  useTitle(title);
  const heading = useArrival<HTMLHeadingElement>(arrived);
  return <div className={narrow ? "page narrow" : "page"}><h1 ref={heading} tabIndex={-1}>{title}</h1>{children}</div>;
}
/** Focuses the element when it appears; screen readers then read it. */
export function useArrival<T extends HTMLElement>(active = true) {
  const ref = useRef<T>(null);
  useEffect(() => { if (active) ref.current?.focus(); }, [active]);
  return ref;
}
