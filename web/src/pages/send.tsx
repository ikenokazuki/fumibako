import { useId, useRef, useState, type DragEvent } from "react";
import { Link } from "react-router";
import { ApiError } from "../../../shared/client/api.ts";
import type { SentTargets } from "../../../shared/client/send.ts";
import { Alert, Check, Field, Form, Loaded, Page, Progress, useAction, useData } from "../components.tsx";
import { useT } from "../i18n/index.tsx";
import { api, useSession } from "../lib/session.tsx";
import { run as work } from "../lib/work.ts";
import { nothingWanted, SentLinks, TargetFields, useTargets, type Context, type Wanted } from "./targets.tsx";

/** Dropping a folder gives an entry that cannot be read; it is recognised here instead of failing in the middle. */
function dropped(e: DragEvent): { files: File[]; folder: boolean } {
  const files: File[] = [];
  let folder = false;
  for (const item of e.dataTransfer.items) {
    if (item.kind !== "file") continue;
    if (item.webkitGetAsEntry?.()?.isDirectory) folder = true;
    else {
      const f = item.getAsFile();
      if (f) files.push(f);
    }
  }
  return { files, folder };
}

export function Send() {
  const { t, size } = useT();
  const ctx = useData<Context>("/packages/context");
  const [files, setFiles] = useState<File[]>([]);
  const [folder, setFolder] = useState(false);
  const [over, setOver] = useState(false);
  const [wanted, setWanted] = useState<Wanted>(nothingWanted);
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [sent, setSent] = useState<(SentTargets & { packageId: string; passphrase: boolean; direct: number }) | null>(null);
  const stop = useRef<AbortController>(null);
  const { busy, error, run } = useAction();
  const { prepare, dialog } = useTargets();
  const { publicKey } = useSession();
  const inputId = useId();
  const total = files.reduce((n, f) => n + f.size, 0);
  const add = (more: File[]) => setFiles((old) => [...old, ...more]);

  if (sent) {
    return (
      <Page title={t("sent.title")}>
        <SentLinks sent={sent} passphrase={sent.passphrase} direct={sent.direct} />
        <div className="actions">
          <button type="button" onClick={() => { setSent(null); setFiles([]); setWanted(nothingWanted); }}>{t("sendMore")}</button>
          <Link to={`/sent/${sent.packageId}`}>{t("sent.details")}</Link>
        </div>
      </Page>
    );
  }
  return (
    <Page title={t("send.title")}>
      <p>{t("send.lead")}</p>
      <Loaded from={ctx}>{(c) => (
        <Form onSubmit={(d) => run(async () => {
          if (files.length === 0) throw new ApiError(0, "INVALID_FILES");
          // Asked again here: an audit key may have been added since this page was opened.
          const now = await api.json<Context>("GET", "/packages/context");
          const fresh = await prepare(wanted, now);
          if (!fresh) return;
          const senderPublicKey = await publicKey();
          stop.current = new AbortController();
          setProgress([0, total]);
          try {
            const r = await work("send", { ctx: now, request: { files, message: d("message"), expiresInDays: Number(d("days")), notify: d("notify") === "on", senderPublicKey, ...fresh } }, { onProgress: (a, b) => setProgress([a, b]), signal: stop.current.signal });
            setSent({ ...r, passphrase: wanted.mode === "link" && wanted.passphrase !== "", direct: fresh.recipients.length });
          } finally {
            setProgress(null);
          }
        })}>
          <fieldset disabled={busy} className="plain">
            <div className={over ? "drop over" : "drop"} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              const x = dropped(e);
              setFolder(x.folder);
              add(x.files);
            }}>
              <label htmlFor={inputId}>{t("files.choose")}</label>
              <input id={inputId} type="file" multiple onChange={(e) => { add([...(e.target.files ?? [])]); e.target.value = ""; }} />
              <p className="hint">{t("files.hint")}</p>
            </div>
            {folder && <Alert>{t("files.folder")}</Alert>}
            {files.length > 0 && (
              <ul className="files" aria-label={t("files.chosen")}>
                {files.map((f, i) => (
                  <li key={`${i}-${f.name}`}><span>{f.name}</span><span className="muted">{size(f.size)}</span>
                    <button type="button" className="link" aria-label={t("files.remove", { name: f.name })} onClick={() => setFiles(files.filter((_, j) => j !== i))}>{t("remove")}</button></li>
                ))}
              </ul>
            )}
            <Field label={t("message")} hint={t("message.hint")}>{(id, hint) => <textarea id={id} aria-describedby={hint} name="message" rows={3} maxLength={5000} />}</Field>
            <TargetFields value={wanted} onChange={setWanted} mailEnabled={c.mailEnabled} />
            <Field label={t("expires")}>{(id) => <select id={id} name="days" defaultValue="7">{[1, 3, 7, 14, 30].map((n) => <option key={n} value={n}>{t("days", { n })}</option>)}</select>}</Field>
            {c.mailEnabled && <Check name="notify" label={t("notify")} />}
            {c.auditKeys.length > 0 && <p className="hint">{t("send.audited")}</p>}
          </fieldset>
          {progress && <Progress label={t("sending")} done={progress[0]} total={progress[1]} />}
          <Alert error={error} />
          <div className="actions">
            <button disabled={busy}>{t("send.action")}</button>
            {progress && <button type="button" className="secondary" onClick={() => stop.current?.abort()}>{t("cancel")}</button>}
          </div>
        </Form>
      )}</Loaded>
      {dialog}
    </Page>
  );
}
