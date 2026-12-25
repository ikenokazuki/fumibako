import { useEffect, useId, useRef, useState } from "react";
import { Link, useBlocker } from "react-router";
import type { SentTargets } from "../../../shared/client/send.ts";
import { Alert, Check, Field, Form, Loaded, Page, Progress, useAction, useData } from "../components.tsx";
import { useT } from "../i18n/index.tsx";
import { api, useSession } from "../lib/session.tsx";
import { run as work } from "../lib/work.ts";
import { nothingWanted, SentLinks, TargetFields, useTargets, type Context, type Wanted } from "./targets.tsx";

/** Dropping a folder gives an entry that cannot be read; it is recognised here instead of failing in the middle. */
function dropped(data: DataTransfer): { files: File[]; folder: boolean } {
  const files: File[] = [];
  let folder = false;
  for (const item of data.items) {
    if (item.kind !== "file") continue;
    if (item.webkitGetAsEntry?.()?.isDirectory) folder = true;
    else {
      const f = item.getAsFile();
      if (f) files.push(f);
    }
  }
  return { files, folder };
}

const LIMIT = 1024 ** 3;

/** Files dropped or pasted anywhere in the window. A drop is always taken: otherwise the browser would leave the page and open the file. */
function useIncoming(accept: boolean, onFiles: (x: { files: File[]; folder: boolean }) => void): boolean {
  const [over, setOver] = useState(false);
  const latest = useRef({ accept, onFiles });
  latest.current = { accept, onFiles };
  useEffect(() => {
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;
    const drag = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = latest.current.accept ? "copy" : "none";
      setOver(latest.current.accept);
    };
    // Leaving the window has no related element; moving between elements inside it does.
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setOver(false); };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setOver(false);
      if (latest.current.accept) latest.current.onFiles(dropped(e.dataTransfer!));
    };
    const paste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])];
      if (!files.length || !latest.current.accept) return;
      e.preventDefault();
      latest.current.onFiles({ files, folder: false });
    };
    addEventListener("dragenter", drag);
    addEventListener("dragover", drag);
    addEventListener("dragleave", leave);
    addEventListener("drop", drop);
    addEventListener("paste", paste);
    return () => {
      removeEventListener("dragenter", drag);
      removeEventListener("dragover", drag);
      removeEventListener("dragleave", leave);
      removeEventListener("drop", drop);
      removeEventListener("paste", paste);
    };
  }, []);
  return over;
}

/** Asks before leaving in the middle of sending: the link would never be shown. */
function useStay(active: boolean, question: string): void {
  useBlocker(() => active && !confirm(question));
  useEffect(() => {
    if (!active) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", ask);
    return () => removeEventListener("beforeunload", ask);
  }, [active]);
}

export function Send() {
  const { t, size } = useT();
  const ctx = useData<Context>("/packages/context");
  const [files, setFiles] = useState<File[]>([]);
  const [folder, setFolder] = useState(false);
  const [wanted, setWanted] = useState<Wanted>(nothingWanted);
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [sent, setSent] = useState<(SentTargets & { packageId: string; passphrase: boolean; direct: string[] }) | null>(null);
  const stop = useRef<AbortController>(null);
  const { busy, error, run, clear } = useAction();
  const { prepare, dialog } = useTargets();
  const { publicKey, confirmed } = useSession();
  const inputId = useId();
  const total = files.reduce((n, f) => n + f.size, 0);
  const add = (x: { files: File[]; folder: boolean }) => {
    clear();
    setFolder(x.folder);
    setFiles((old) => [...old, ...x.files]);
  };
  const over = useIncoming(!busy && !sent, add);
  useStay(progress !== null, t("send.leave"));
  useEffect(() => () => stop.current?.abort(), []);
  const picker = <input id={inputId} className="visually-hidden" type="file" multiple aria-label={t("files.choose")} onChange={(e) => { add({ files: [...(e.target.files ?? [])], folder: false }); e.target.value = ""; }} />;

  if (sent) {
    return (
      <Page title={t("sent.title")} narrow arrived>
        <SentLinks sent={sent} packageId={sent.packageId} passphrase={sent.passphrase} direct={sent.direct} />
        <div className="actions">
          <button type="button" className="secondary" onClick={() => { setSent(null); setFiles([]); setWanted(nothingWanted); }}>{t("sendMore")}</button>
          <Link to={`/sent/${sent.packageId}`}>{t("sent.details")}</Link>
        </div>
      </Page>
    );
  }
  return (
    <Page title={t("send.title")} narrow>
      {over && <div className="landing" aria-hidden="true"><p>{t("drop.now")}</p></div>}
      <Loaded from={ctx}>{(c) => files.length === 0 ? (
        <>
          <div className="drop">
            {picker}
            <label htmlFor={inputId}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4m0 0L7.5 8.5M12 4l4.5 4.5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></svg>
              <strong>{t("drop.title")}</strong>
              <span className="button">{t("files.choose")}</span>
              <span className="hint">{t("files.hint")}</span>
            </label>
          </div>
          {folder && <Alert>{t("files.folder")}</Alert>}
          <p className="hint centered">{t("send.lead")}</p>
        </>
      ) : (
        <Form onSubmit={(d) => run(async () => {
          // Asked again here: an audit key may have been added since this page was opened.
          const now = await confirmed(() => api.json<Context>("GET", "/packages/context"));
          const fresh = await prepare(wanted, now);
          if (!fresh) return;
          const senderPublicKey = await publicKey();
          stop.current = new AbortController();
          setProgress([0, total]);
          try {
            const r = await work("send", { ctx: now, request: { files, message: d("message"), expiresInDays: Number(d("days")), notify: d("notify") === "on", senderPublicKey, ...fresh } }, { onProgress: (a, b) => setProgress([a, b]), signal: stop.current.signal });
            setSent({ ...r, passphrase: wanted.mode === "link" && wanted.passphrase !== "", direct: fresh.recipients.map((x) => x.email) });
          } finally {
            setProgress(null);
          }
        })}>
          <section className="card sheet">
            <ul className="files" aria-label={t("files.chosen")}>
              {files.map((f, i) => (
                <li key={`${i}-${f.name}`}><span>{f.name}</span><span className="muted">{size(f.size)}</span>
                  <button type="button" className="link" disabled={busy} aria-label={t("files.remove", { name: f.name })} onClick={() => setFiles(files.filter((_, j) => j !== i))}>{t("remove")}</button></li>
              ))}
            </ul>
            <div className="total">
              {!busy && <span className="more">{picker}<label htmlFor={inputId}>＋ {t("files.add")}</label></span>}
              <span className="muted">{t("files.total", { size: size(total) })}</span>
            </div>
            {folder && <Alert>{t("files.folder")}</Alert>}
            {total > LIMIT && <Alert>{t("err.PACKAGE_TOO_LARGE")}</Alert>}
            {/* Hidden, not removed, while sending: the choices are still there after an error or a stop. */}
            <fieldset disabled={busy} hidden={progress !== null} className="plain">
              <TargetFields value={wanted} onChange={setWanted} mailEnabled={c.mailEnabled}
                expires={<Field label={t("expires")}>{(id) => <select id={id} name="days" defaultValue="7">{[1, 3, 7, 14, 30].map((n) => <option key={n} value={n}>{t("days", { n })}</option>)}</select>}</Field>}>
                <Field label={t("message")} hint={t("message.hint")}>{(id, hint) => <textarea id={id} aria-describedby={hint} name="message" rows={3} maxLength={5000} />}</Field>
                {c.mailEnabled && <Check name="notify" label={t("notify")} />}
              </TargetFields>
              {c.auditKeys.length > 0 && <p className="hint">{t("send.audited")}</p>}
            </fieldset>
            {progress && <Progress label={t("sending")} done={progress[0]} total={progress[1]} />}
            <Alert error={error} />
            {progress ? <button type="button" className="secondary wide" onClick={() => stop.current?.abort()}>{t("cancel")}</button>
              : <button className="wide" disabled={busy || total > LIMIT}>{t("send.action")}</button>}
          </section>
        </Form>
      )}</Loaded>
      {dialog}
    </Page>
  );
}
