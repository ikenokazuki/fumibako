import { useCallback, useId, useRef, useState, type ReactNode } from "react";
import { confirmationNumber, deriveEnrollBoxKey } from "../../../shared/identity.ts";
import { fromBase64Url } from "../../../shared/bytes.ts";
import type { SendContext, SentTargets, Targets } from "../../../shared/client/send.ts";
import { acceptAuditKeys, forgetRecipients, judgeRecipients, unknownAuditKeys, type LookupReply } from "../../../shared/client/trust.ts";
import { Alert, Check, Copy, CopyBox, Field } from "../components.tsx";
import { useT, type Key } from "../i18n/index.tsx";
import { composeUrls } from "../lib/compose.ts";
import { markHanded, useHanded } from "../lib/handed.ts";
import { withPins } from "../lib/pins.ts";
import { api, useSession } from "../lib/session.tsx";

export type Context = SendContext & { mailEnabled: boolean };
export const addresses = (text: string): string[] => [...new Set(text.split(/[\s,;、，]+/).filter(Boolean).map((a) => a.toLowerCase()))];

/** A question the sender answers in a dialog before anything is sent. */
export function useQuestion() {
  const { t } = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [q, setQ] = useState<{ title: string; body: string; lines: string[]; action: string; answer: (yes: boolean) => void } | null>(null);
  const ask = useCallback((x: { title: string; body: string; lines: string[]; action: string }) => new Promise<boolean>((answer) => {
    setQ({ ...x, answer });
    ref.current!.showModal();
  }), []);
  const dialog = (
    <dialog ref={ref} aria-labelledby={titleId} onClose={() => { q?.answer(ref.current!.returnValue === "yes"); ref.current!.returnValue = ""; }}>
      <h2 id={titleId}>{q?.title}</h2>
      <p>{q?.body}</p>
      <ul>{q?.lines.map((l) => <li key={l}>{l}</li>)}</ul>
      <div className="actions">
        <button type="button" className="secondary" autoFocus onClick={() => ref.current!.close("no")}>{t("cancel")}</button>
        <button type="button" onClick={() => ref.current!.close("yes")}>{q?.action}</button>
      </div>
    </dialog>
  );
  return { ask, dialog };
}

export interface Wanted { mode: "link" | "people"; emails: string; label: string; protect: boolean; passphrase: string; maxOpens: string; renew: boolean }
export const nothingWanted: Wanted = { mode: "link", emails: "", label: "", protect: false, passphrase: "", maxOpens: "", renew: false };

const OPENS = [1, 2, 3, 5, 10, 20, 50, 100];

/** Who gets it and under which limits. `expires` sits beside the limit on openings; `children` are further settings. */
export function TargetFields({ value: v, onChange, mailEnabled, expires, children }: { value: Wanted; onChange: (v: Wanted) => void; mailEnabled: boolean; expires?: ReactNode; children?: ReactNode }) {
  const { t } = useT();
  const set = (x: Partial<Wanted>) => onChange({ ...v, ...x });
  const name = useId();
  const link = v.mode === "link";
  return (
    <>
      <fieldset className="choice">
        <legend>{t("how")}</legend>
        <Check type="radio" name={name} checked={link} onChange={() => set({ mode: "link" })} label={t("how.link")} hint={t("how.link.hint")} />
        <Check type="radio" name={name} checked={!link} disabled={!mailEnabled} onChange={() => set({ mode: "people" })} label={t("how.people")} hint={t(mailEnabled ? "how.people.hint" : "how.people.off")} />
      </fieldset>
      {!link && (
        <Field label={t("emails")} hint={t("emails.hint")}>
          {(id, hint) => <textarea id={id} aria-describedby={hint} rows={3} required inputMode="email" autoCapitalize="none" spellCheck={false} value={v.emails} onChange={(e) => set({ emails: e.target.value })} />}
        </Field>
      )}
      <div className="pair">
        {expires}
        {link && (
          <Field label={t("link.maxOpens")}>{(id) => (
            <select id={id} value={v.maxOpens} onChange={(e) => set({ maxOpens: e.target.value })}>
              <option value="">{t("opens.any")}</option>
              {OPENS.map((n) => <option key={n} value={n}>{t("opens.n", { n })}</option>)}
            </select>
          )}</Field>
        )}
      </div>
      {link && (
        <div>
          <Check checked={v.protect} onChange={(e) => set({ protect: e.target.checked, passphrase: "" })} label={t("passphrase.use")} />
          {v.protect && <Field label={t("link.passphrase")} hint={t("link.passphrase.hint")} required maxLength={200} autoComplete="off" autoFocus value={v.passphrase} onChange={(e) => set({ passphrase: e.target.value })} />}
        </div>
      )}
      <details>
        <summary>{t("more")}</summary>
        {children}
        {link ? <Field label={t("link.label")} hint={t("link.label.hint")} maxLength={80} value={v.label} onChange={(e) => set({ label: e.target.value })} />
          : <Check checked={v.renew} onChange={(e) => set({ renew: e.target.checked })} label={t("renew")} hint={t("renew.hint")} />}
      </details>
    </>
  );
}

interface Prepared extends Targets { recipients: (Targets["recipients"][number] & { email: string })[] }

/** Turns the form into keys to send to, asking the sender when a key is new or different. Returns null when they stop. */
export function useTargets() {
  const { t } = useT();
  const { me, secret } = useSession();
  const { ask, dialog } = useQuestion();
  const prepare = async (v: Wanted, ctx: Context | null): Promise<Prepared | null> => {
    const tenantId = me!.org.id;
    const unknownAudit = ctx?.auditKeys.length ?? 0;
    if (v.mode === "link" && !unknownAudit) return { links: [linkOf(v)], enrolls: [], recipients: [] };
    const prf = await secret();
    if (ctx && unknownAudit) {
      const fresh = await withPins(prf, tenantId, (pins) => unknownAuditKeys(ctx, pins));
      if (fresh.length) {
        const lines = fresh.map((k) => `${k.owner}: ${confirmationNumber(fromBase64Url(k.publicKey))}`);
        if (!(await ask({ title: t("audit.new.title"), body: t("audit.new.body"), lines, action: t("audit.new.accept") }))) return null;
        await withPins(prf, tenantId, (pins) => acceptAuditKeys(ctx, pins));
      }
    }
    if (v.mode === "link") return { links: [linkOf(v)], enrolls: [], recipients: [] };
    const emails = addresses(v.emails);
    const enrollBoxKey = deriveEnrollBoxKey(prf, tenantId);
    if (v.renew) {
      await withPins(prf, tenantId, (pins) => forgetRecipients(emails, pins));
      return { links: [], enrolls: emails, enrollBoxKey, recipients: [] };
    }
    const reply = await api.json<LookupReply>("POST", "/recipients/lookup", { emails });
    const trust = await withPins(prf, tenantId, (pins) => judgeRecipients(emails, reply, enrollBoxKey, tenantId, pins));
    const changed = trust.filter((x) => x.state === "changed").map((x) => x.email);
    if (changed.length && !(await ask({ title: t("key.changed.title"), body: t("key.changed.body"), lines: changed, action: t("key.changed.accept") }))) return null;
    if (changed.length) await withPins(prf, tenantId, (pins) => forgetRecipients(changed, pins));
    return {
      links: [],
      enrolls: trust.filter((x) => x.state !== "trusted").map((x) => x.email),
      enrollBoxKey,
      recipients: trust.filter((x) => x.state === "trusted").map(({ id, email, publicKey }) => ({ id, email, publicKey })),
    };
  };
  return { prepare, dialog };
}
const linkOf = (v: Wanted) => ({ label: v.label.trim() || null, passphrase: v.passphrase || null, maxOpens: v.maxOpens ? Number(v.maxOpens) : null });

/** Opens the sender's own mail with the text and the link in it. */
function MailButtons({ to, text, url, primary, onUsed }: { to: string; text: Key; url: string; primary?: boolean; onUsed?: () => void }) {
  const { t } = useT();
  const { me } = useSession();
  const body = t(text, { url, name: me!.member.name, org: me!.org.name });
  const compose = composeUrls(to, t("mail.subject", { org: me!.org.name }), body);
  return (
    <div className="actions">
      <a className={primary ? "button" : "button secondary"} href={compose.app} onClick={onUsed}>{t("mail.open")}</a>
      <a className="button secondary" href={compose.gmail} target="_blank" rel="noopener noreferrer" onClick={onUsed}>{t("mail.gmail")}</a>
      <a className="button secondary" href={compose.outlook} target="_blank" rel="noopener noreferrer" onClick={onUsed}>{t("mail.outlook")}</a>
      <Copy text={body} label={t("mail.copy")} onCopied={onUsed} />
    </div>
  );
}
/** For a link that anyone can open. The sender fills in the address. */
export const LinkMail = ({ url, passphrase }: { url: string; passphrase: boolean }) => <MailButtons to="" text={passphrase ? "mail.body.passphrase" : "mail.body.link"} url={url} />;

/** Registered recipients already have the server's notice, so this stays folded. The address of the page carries no key. */
export function OwnNotice({ packageId, emails }: { packageId: string; emails: string[] }) {
  const { t } = useT();
  return (
    <details>
      <summary>{t("sent.own")}</summary>
      {emails.map((email) => <div key={email}><p>{email}</p><MailButtons to={email} text="mail.body.again" url={`${location.origin}/r/${packageId}`} /></div>)}
    </details>
  );
}

/** One first-time link and the ways to mail it. */
export function EnrollLink({ id, email, url }: { id: string; email: string; url: string }) {
  const { t } = useT();
  const handed = useHanded().has(id);
  const mark = () => markHanded(id);
  return (
    <>
      <CopyBox label={t("sent.enrollFor", { email })} value={url} onCopied={mark} />
      <MailButtons to={email} text="mail.body" url={url} primary onUsed={mark} />
      <p role="status" className="muted">{handed && t("sent.handed")}</p>
    </>
  );
}

/** The links of one delivery. Each carries the key, so the sender passes it on; the server never sees it. */
export function SentLinks({ sent, packageId, passphrase, direct }: { sent: SentTargets; packageId: string; passphrase: boolean; direct: string[] }) {
  const { t } = useT();
  const handed = useHanded();
  return (
    <>
      {direct.length > 0 && <><p className="ok">{t("sent.direct", { n: direct.length })}</p><OwnNotice packageId={packageId} emails={direct} /></>}
      {sent.links.map((l) => (
        <section key={l.url} className="card">
          <Field label={l.label ? t("sent.linkFor", { label: l.label }) : t("sent.link")} readOnly value={l.url} onFocus={(e) => e.currentTarget.select()} />
          <div className="actions">
            <Copy text={l.url} label={t("copy.link")} primary />
            {"share" in navigator && <button type="button" className="secondary" onClick={() => void navigator.share({ url: l.url }).catch(() => {})}>{t("share")}</button>}
          </div>
          <LinkMail url={l.url} passphrase={passphrase} />
          <p className="hint">{t(passphrase ? "sent.link.passphrase" : "sent.link.hint")}</p>
        </section>
      ))}
      {sent.enrolls.some((e) => !handed.has(e.id)) && <Alert>{t("sent.enroll.lead")}</Alert>}
      {sent.enrolls.map((e) => <section key={e.id} className="card"><EnrollLink {...e} /></section>)}
    </>
  );
}
