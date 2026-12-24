import { useCallback, useId, useRef, useState } from "react";
import { confirmationNumber } from "../../../shared/identity.ts";
import { fromBase64Url } from "../../../shared/bytes.ts";
import type { SendContext, SentTargets, Targets } from "../../../shared/client/send.ts";
import { acceptAuditKeys, judgeRecipients, unknownAuditKeys, type LookupReply } from "../../../shared/client/trust.ts";
import { deriveIdentity } from "../../../shared/identity.ts";
import { Alert, Check, Copy, CopyBox, Field } from "../components.tsx";
import { useT } from "../i18n/index.tsx";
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

export interface Wanted { mode: "link" | "people"; emails: string; label: string; passphrase: string; maxOpens: string; renew: boolean }
export const nothingWanted: Wanted = { mode: "link", emails: "", label: "", passphrase: "", maxOpens: "", renew: false };

export function TargetFields({ value: v, onChange, mailEnabled }: { value: Wanted; onChange: (v: Wanted) => void; mailEnabled: boolean }) {
  const { t } = useT();
  const set = (x: Partial<Wanted>) => onChange({ ...v, ...x });
  const name = useId();
  return (
    <>
      <fieldset>
        <legend>{t("how")}</legend>
        <Check type="radio" name={name} checked={v.mode === "link"} onChange={() => set({ mode: "link" })} label={t("how.link")} hint={t("how.link.hint")} />
        <Check type="radio" name={name} checked={v.mode === "people"} disabled={!mailEnabled} onChange={() => set({ mode: "people" })} label={t("how.people")} hint={t(mailEnabled ? "how.people.hint" : "how.people.off")} />
      </fieldset>
      {v.mode === "people" ? (
        <>
          <Field label={t("emails")} hint={t("emails.hint")}>
            {(id, hint) => <textarea id={id} aria-describedby={hint} rows={3} required inputMode="email" autoCapitalize="none" spellCheck={false} value={v.emails} onChange={(e) => set({ emails: e.target.value })} />}
          </Field>
          <Check checked={v.renew} onChange={(e) => set({ renew: e.target.checked })} label={t("renew")} hint={t("renew.hint")} />
        </>
      ) : (
        <details>
          <summary>{t("link.options")}</summary>
          <Field label={t("link.label")} hint={t("link.label.hint")} maxLength={80} value={v.label} onChange={(e) => set({ label: e.target.value })} />
          <Field label={t("link.passphrase")} hint={t("link.passphrase.hint")} maxLength={200} autoComplete="off" value={v.passphrase} onChange={(e) => set({ passphrase: e.target.value })} />
          <Field label={t("link.maxOpens")} type="number" min={1} max={1000} value={v.maxOpens} onChange={(e) => set({ maxOpens: e.target.value })} />
        </details>
      )}
    </>
  );
}

/** Turns the form into keys to send to, asking the sender when a key is new or different. Returns null when they stop. */
export function useTargets() {
  const { t } = useT();
  const { me, secret } = useSession();
  const { ask, dialog } = useQuestion();
  const prepare = async (v: Wanted, ctx: Context | null): Promise<Targets | null> => {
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
    if (v.renew) return { links: [], enrolls: emails, recipients: [] };
    const reply = await api.json<LookupReply>("POST", "/recipients/lookup", { emails });
    const trust = await withPins(prf, tenantId, (pins) => judgeRecipients(emails, reply, deriveIdentity(prf, "member", tenantId), tenantId, pins));
    const changed = trust.filter((x) => x.state === "changed").map((x) => x.email);
    if (changed.length && !(await ask({ title: t("key.changed.title"), body: t("key.changed.body"), lines: changed, action: t("key.changed.accept") }))) return null;
    return {
      links: [],
      enrolls: trust.filter((x) => x.state !== "trusted").map((x) => x.email),
      recipients: trust.filter((x) => x.state === "trusted").map(({ id, publicKey }) => ({ id, publicKey })),
    };
  };
  return { prepare, dialog };
}
const linkOf = (v: Wanted) => ({ label: v.label.trim() || null, passphrase: v.passphrase || null, maxOpens: v.maxOpens ? Number(v.maxOpens) : null });

/** The links of one delivery. Each carries the key, so the sender passes it on; the server never sees it. */
export function SentLinks({ sent, passphrase, direct }: { sent: SentTargets; passphrase: boolean; direct: number }) {
  const { t } = useT();
  const { me } = useSession();
  return (
    <>
      {direct > 0 && <p className="ok">{t("sent.direct", { n: direct })}</p>}
      {sent.links.map((l) => (
        <section key={l.url} className="card">
          <CopyBox label={l.label ? t("sent.linkFor", { label: l.label }) : t("sent.link")} value={l.url} />
          <p className="hint">{t(passphrase ? "sent.link.passphrase" : "sent.link.hint")}</p>
        </section>
      ))}
      {sent.enrolls.length > 0 && <Alert>{t("sent.enroll.lead")}</Alert>}
      {sent.enrolls.map((e) => {
        const subject = t("mail.subject", { org: me!.org.name });
        const body = t("mail.body", { url: e.url, name: me!.member.name, org: me!.org.name });
        return (
          <section key={e.url} className="card">
            <CopyBox label={t("sent.enrollFor", { email: e.email })} value={e.url} />
            <div className="actions">
              <a className="button" href={`mailto:${encodeURIComponent(e.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`}>{t("mail.open")}</a>
              <Copy text={body} label={t("mail.copy")} />
            </div>
          </section>
        );
      })}
    </>
  );
}
