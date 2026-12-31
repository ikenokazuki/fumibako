import { describe } from "kanshiki/messages";
import { useEffect, useState } from "react";
import { Navigate, useParams } from "react-router";
import { ApiError } from "../../../shared/client/api.ts";
import { enroll, receive, receiveOptions, requestCode, type PasskeyChoice, type ReceiveInfo } from "../../../shared/client/enroll.ts";
import { parseLinkKey, type LinkInfo, type OpenedPackage } from "../../../shared/client/receive.ts";
import { safeNames } from "../../../shared/filenames.ts";
import { Alert, Confirm, Field, Form, Loaded, Loading, Page, Progress, useAction, useArrival, useData } from "../components.tsx";
import { useT } from "../i18n/index.tsx";
import { browserPasskeys } from "../lib/passkey.ts";
import { removeOldCopies, saveBlob } from "../lib/save.ts";
import { scan } from "../lib/scan.ts";
import { api } from "../lib/session.tsx";
import { run as work } from "../lib/work.ts";

function From({ info }: { info: { orgName: string; senderName?: string; audited: boolean; expiresAt: number } }) {
  const { t, date } = useT();
  return (
    <>
      <p className="from">{info.senderName ? t("receive.from", { name: info.senderName, org: info.orgName }) : t("receive.fromOrg", { org: info.orgName })}</p>
      <p className="hint">{t("receive.until", { at: date(info.expiresAt) })}</p>
      {info.audited && <p className="hint">{t("receive.audited")}</p>}
    </>
  );
}

/** What the scan of one file found. `held`: not saved yet, because it looks dangerous. */
interface Checked { report: Awaited<ReturnType<typeof scan>>; held?: Blob }

function Finding({ checked, name, onSave }: { checked: Checked | undefined; name: string; onSave: (blob: Blob) => void }) {
  const { t, lang } = useT();
  const { report, held } = checked ?? {};
  const verdict = report?.verdict ?? "unchecked";
  const { title, lines } = report ? describe(report, lang) : { title: t("scan.failed"), lines: [] };
  // Always in the page, so screen readers notice when text appears in it.
  return (
    <div role={verdict === "threat" ? "alert" : "status"} className={checked && `finding ${verdict === "threat" ? "alert" : verdict === "nothing-found" ? "hint" : "notice"}`}>
      {checked && <>
        <p>{title}</p>
        {lines.length > 0 && <ul>{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>}
        {held && <><p>{t("scan.held")}</p><button type="button" className="danger" aria-label={t("scan.saveAnyway.name", { name })} onClick={() => onSave(held)}>{t("scan.saveAnyway")}</button></>}
      </>}
    </div>
  );
}

/** The opened files. Nothing is shown inside the page: a received file is only ever saved. */
export function Opened({ pkg, canReport = true, limited = false }: { pkg: OpenedPackage; canReport?: boolean; limited?: boolean }) {
  const { t, size } = useT();
  const [now, setNow] = useState<{ i: number; done: number; scanning?: boolean } | null>(null);
  const [checked, setChecked] = useState<ReadonlyMap<number, Checked>>(new Map());
  const [saved, setSaved] = useState<Set<number>>(new Set());
  const { busy, error, run } = useAction();
  const report = useAction();
  const [reported, setReported] = useState(false);
  const arrival = useArrival<HTMLParagraphElement>();
  const names = safeNames(pkg.manifest.files.map((f) => f.name));
  useEffect(() => { void removeOldCopies(); }, []);
  const keep = (i: number, blob: Blob) => {
    saveBlob(blob, names[i]!);
    setSaved((s) => new Set(s).add(i));
  };
  const show = (i: number, c?: Checked) => setChecked((m) => { const n = new Map(m); if (c) n.set(i, c); else n.delete(i); return n; });
  const save = async (i: number) => {
    show(i);
    setNow({ i, done: 0 });
    try {
      const blob = await work("download", { pkg, index: i }, { onProgress: (done) => setNow({ i, done }) });
      setNow({ i, done: blob.size, scanning: true });
      const report = await scan(blob, names[i]!);
      const held = report?.verdict === "threat";
      show(i, held ? { report, held: blob } : { report });
      if (!held) keep(i, blob);
    } finally {
      setNow(null);
    }
  };
  return (
    <>
      <p className="ok" ref={arrival} tabIndex={-1}>{t("receive.opened")}</p>
      {limited && <p>{t("receive.limited")}</p>}
      {pkg.manifest.message && <p className="message">{pkg.manifest.message}</p>}
      <ul className="files">{pkg.manifest.files.map((f, i) => (
        <li key={i}><span>{names[i]}</span><span className="muted">{size(f.size)}</span>
          <button type="button" disabled={busy} aria-label={t("save.name", { name: names[i]! })} onClick={() => run(() => save(i))}>{t(saved.has(i) ? "saveAgain" : "save")}</button>
          <Finding checked={checked.get(i)} name={names[i]!} onSave={(blob) => { keep(i, blob); show(i, { report: checked.get(i)!.report }); }} /></li>
      ))}</ul>
      {now && <Progress label={t(now.scanning ? "scan.running" : "saving", { name: names[now.i]! })} done={now.done} total={pkg.manifest.files[now.i]!.size} />}
      {names.length > 1 && <div className="actions"><button type="button" className="secondary" disabled={busy} onClick={() => run(async () => { for (const i of names.keys()) await save(i); })}>{t("saveAll")}</button></div>}
      <Alert error={error} />
      <p className="hint">{t("receive.caution")}</p>
      {canReport && (reported ? <p role="status">{t("report.done")}</p> : (
        <details>
          <summary>{t("report.title")}</summary>
          <Form onSubmit={(d) => report.run(async () => {
            await api.raw("POST", "/reports", { body: JSON.stringify({ reason: d("reason"), detail: d("detail").replace(/\s+/g, " ") }), headers: { "content-type": "application/json", authorization: `Bearer ${pkg.ticket}` } });
            setReported(true);
          })}>
            <p className="hint">{t("report.hint")}</p>
            <Field label={t("report.reason")}>{(id) => <select id={id} name="reason">{(["malware", "illegal", "harassment", "other"] as const).map((r) => <option key={r} value={r}>{t(`reason.${r}`)}</option>)}</select>}</Field>
            <Field label={t("report.detail")}>{(id) => <textarea id={id} name="detail" rows={3} maxLength={1000} />}</Field>
            <Alert error={report.error} />
            <button className="secondary" disabled={report.busy}>{t("report.send")}</button>
          </Form>
        </details>
      ))}
    </>
  );
}

/** Reads the key from the address once, before any request: a cut link is explained instead of failing later. */
function useLinkKey(): Uint8Array | ApiError {
  const [key] = useState(() => {
    try {
      return parseLinkKey(location.hash);
    } catch (e) {
      return e as ApiError;
    }
  });
  return key;
}

export function OpenLink() {
  const { t } = useT();
  const { id } = useParams() as { id: string };
  const key = useLinkKey();
  const broken = key instanceof ApiError;
  const info = useData<LinkInfo>(broken ? null : `/links/${id}`);
  const [pkg, setPkg] = useState<OpenedPackage | null>(null);
  const { busy, error, run } = useAction();
  return (
    <Page title={t("receive.title")} narrow>
      {broken ? <Alert error={key} /> : pkg ? <Opened pkg={pkg} limited={info.data?.limited ?? false} /> : (
        <Loaded from={info}>{(i) => (
          <>
            <From info={i} />
            <Form onSubmit={(d) => run(async () => setPkg(await work("open", { grantId: id, linkKey: key, info: i, passphrase: i.salt ? d("passphrase") : undefined })))}>
              {i.salt && <Field label={t("link.passphrase")} hint={t("receive.passphrase.hint")} name="passphrase" type="password" required autoComplete="off" />}
              <Alert error={error} />
              <button disabled={busy}>{t(busy ? "opening" : "open")}</button>
            </Form>
          </>
        )}</Loaded>
      )}
    </Page>
  );
}

export function Enroll() {
  const { t } = useT();
  const { id } = useParams() as { id: string };
  const key = useLinkKey();
  const broken = key instanceof ApiError;
  const info = useData<LinkInfo>(broken ? null : `/links/${id}`);
  const [email, setEmail] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [registered, setRegistered] = useState(false);
  const [pkg, setPkg] = useState<OpenedPackage | null>(null);
  const { busy, error, run } = useAction();
  if (broken) return <Page title={t("receive.title")} narrow><Alert error={key} /></Page>;
  const finish = (i: LinkInfo, passkey: PasskeyChoice) => run(async () => {
    try {
      setPkg(await enroll(api, browserPasskeys, { grantId: id, linkKey: key, info: i, code: code.trim(), passkey }));
    } catch (e) {
      if (!(e instanceof ApiError && e.code === "ALREADY_REGISTERED")) throw e;
      // With "existing", the passkey they chose is not the one this address was registered with.
      setRegistered(true);
      if (passkey === "existing") throw e;
    }
  });
  const send = (i: LinkInfo) => run(async () => {
    try {
      setEmail((await requestCode(api, id, key, i)).email);
    } catch (e) {
      // Phones reload a page while the mail app is open; the code that was sent still works.
      if (!(e instanceof ApiError && e.code === "CODE_TOO_SOON")) throw e;
      setEmail("");
    }
  });
  return (
    <Page title={t("receive.title")} narrow>
      {pkg ? <><p>{t("enroll.done")}</p><Opened pkg={pkg} /></> : (
        <Loaded from={info}>{(i) => i.enrolled ? <Navigate to={`/r/${i.packageId}`} replace /> : (
          <>
            <From info={i} />
            {email === null ? (
              <>
                <p>{t("enroll.lead")}</p>
                <Alert error={error} />
                <button type="button" disabled={busy} onClick={() => send(i)}>{t("enroll.sendCode")}</button>
              </>
            ) : (
              <Form onSubmit={() => finish(i, registered ? "existing" : "new")}>
                <p role="status">{email ? t("enroll.codeSent", { email }) : t("enroll.codeEarlier")}</p>
                <Field label={t("enroll.code")} value={code} onChange={(e) => setCode(e.target.value)} required pattern="\s*\d{6}\s*" inputMode="numeric" autoComplete="one-time-code" />
                {registered ? <p role="alert">{t("enroll.registered")}</p> : <p className="hint">{t("passkey.note")}</p>}
                <Alert error={error} />
                <div className="actions">
                  <button disabled={busy}>{t(registered ? "receive.open" : "enroll.create")}</button>
                  {!registered && <button type="button" className="secondary" disabled={busy || !/^\s*\d{6}\s*$/.test(code)} onClick={() => finish(i, "existing")}>{t("enroll.existing")}</button>}
                </div>
                {registered && <Confirm trigger={t("enroll.replace")} title={t("enroll.replace")} action={t("enroll.create")} onConfirm={() => finish(i, "replace")}><p>{t("enroll.replace.body")}</p></Confirm>}
                <button type="button" className="link" disabled={busy} onClick={() => send(i)}>{t("enroll.resend")}</button>
              </Form>
            )}
          </>
        )}</Loaded>
      )}
    </Page>
  );
}

export function Receive() {
  const { t } = useT();
  const { id } = useParams() as { id: string };
  const [info, setInfo] = useState<ReceiveInfo | null>(null);
  const [pkg, setPkg] = useState<OpenedPackage | null>(null);
  const load = useAction();
  const { busy, error, run } = useAction();
  const { run: runLoad } = load;
  useEffect(() => { void runLoad(async () => setInfo(await receiveOptions(api, id))); }, [runLoad, id]);
  return (
    <Page title={t("receive.title")} narrow>
      {pkg ? <Opened pkg={pkg} /> : info ? (
        <>
          <From info={info} />
          <p>{t("receive.passkey")}</p>
          <Alert error={error} />
          {/* The challenge is single-use, so every try starts with a new one. */}
          <button type="button" disabled={busy} onClick={() => run(async () => setPkg(await receive(api, browserPasskeys, await receiveOptions(api, id))))}>{t("receive.open")}</button>
          <p className="hint">{t("receive.lost")}</p>
        </>
      ) : load.error ? <Alert error={load.error} /> : <Loading />}
    </Page>
  );
}
