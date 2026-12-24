import { useState } from "react";
import { fromBase64Url, toBase64Url } from "../../../shared/bytes.ts";
import { openWithIdentity, type OpenedPackage, type OpenedReply } from "../../../shared/client/receive.ts";
import { cliToken } from "../../../shared/client/token.ts";
import { confirmationNumber, deriveIdentity } from "../../../shared/identity.ts";
import { Alert, Check, Confirm, Copy, CopyBox, Field, Form, Loaded, Page, useAction, useData } from "../components.tsx";
import { useT, type Key } from "../i18n/index.tsx";
import { api, useSession } from "../lib/session.tsx";
import { Opened } from "./receive.tsx";

export function Members() {
  const { t, date } = useT();
  const { me, confirmed } = useSession();
  const list = useData<{ members: { id: string; email: string; name: string; role: "owner" | "member"; status: string }[]; invites: { id: string; email: string; role: "owner" | "member"; expiresAt: number }[] }>("/members");
  const [invite, setInvite] = useState<{ url: string; email: string } | null>(null);
  const { busy, error, run } = useAction();
  return (
    <Page title={t("nav.members")}>
      <Loaded from={list}>{(d) => (
        <>
          <div className="scroll"><table>
            <thead><tr><th scope="col">{t("yourName")}</th><th scope="col">{t("email")}</th><th scope="col">{t("role")}</th><th scope="col"><span className="visually-hidden">{t("remove")}</span></th></tr></thead>
            <tbody>
              {d.members.map((m) => (
                <tr key={m.id}><td>{m.name}</td><td>{m.email}</td><td>{m.status === "active" ? t(`role.${m.role}`) : t("role.disabled")}</td>
                  <td>{m.status === "active" && m.id !== me!.member.id && <Confirm trigger={t("remove")} title={t("members.remove", { name: m.name })} action={t("remove")} onConfirm={async () => { await confirmed(() => api.json("DELETE", `/members/${m.id}`)); await list.reload(); }}><p>{t("members.remove.body")}</p></Confirm>}</td></tr>
              ))}
              {d.invites.map((i) => (
                <tr key={i.id}><td className="muted">{t("members.invited")}</td><td>{i.email}</td><td>{t(`role.${i.role}`)} ({date(i.expiresAt)})</td>
                  <td><button type="button" className="link" onClick={() => run(async () => { await api.json("DELETE", `/members/invites/${i.id}`); await list.reload(); })}>{t("remove")}</button></td></tr>
              ))}
            </tbody>
          </table></div>
          <h2>{t("members.invite")}</h2>
          <p className="hint">{t("members.invite.hint")}</p>
          <Form onSubmit={(f) => run(async () => {
            const email = f("email");
            setInvite({ ...(await confirmed(() => api.json<{ url: string }>("POST", "/members/invites", { email, role: f("role") }))), email });
            await list.reload();
          })}>
            <Field label={t("email")} name="email" type="email" required autoComplete="off" />
            <Field label={t("role")} hint={t("role.hint")}>{(id, hint) => <select id={id} aria-describedby={hint} name="role"><option value="member">{t("role.member")}</option><option value="owner">{t("role.owner")}</option></select>}</Field>
            <Alert error={error} />
            <button disabled={busy}>{t("members.invite")}</button>
          </Form>
          {invite && <section className="card"><CopyBox label={t("members.inviteLink", { email: invite.email })} value={invite.url} /></section>}
        </>
      )}</Loaded>
    </Page>
  );
}

interface MailSettings { enabled: boolean; host: string; port: number; username: string | null; passwordSet: boolean; domain: string; spfInclude: string | null; tested: boolean; dns: { name: string; type: string; value: string }[] }

export function MailForm({ base }: { base: "/mail" | "/operator/mail" }) {
  const { t } = useT();
  const { confirmed } = useSession();
  const data = useData<{ settings: MailSettings | null; fallback: boolean }>(base);
  const save = useAction();
  const test = useAction();
  const [result, setResult] = useState<{ ok: boolean; response: string } | null>(null);
  // The test uses what is saved, not what is typed.
  const [unsaved, setUnsaved] = useState(false);
  return (
    <Loaded from={data}>{({ settings: s, fallback }) => (
      <>
        <p>{t(s?.enabled ? "mail.on" : fallback && !s ? "mail.fallback" : "mail.off")}</p>
        <Form key={JSON.stringify(s)} onChange={() => setUnsaved(true)} onSubmit={(d) => save.run(async () => {
          const password = d("password");
          await confirmed(() => api.json("PUT", base, {
            host: d("host"), port: Number(d("port")), username: d("username") || null, domain: d("domain"), spfInclude: d("spf") || null,
            ...(password ? { password } : d("username") ? {} : { password: null }),
          }));
          setResult(null);
          setUnsaved(false);
          await data.reload();
        })}>
          <Field label={t("mail.host")} name="host" required defaultValue={s?.host} spellCheck={false} />
          <Field label={t("mail.port")}>{(id) => <select id={id} name="port" defaultValue={s?.port ?? 587}><option value={587}>587 (STARTTLS)</option><option value={465}>465 (TLS)</option></select>}</Field>
          <Field label={t("mail.username")} name="username" defaultValue={s?.username ?? ""} autoComplete="off" />
          <Field label={t("mail.password")} hint={s?.passwordSet ? t("mail.password.set") : undefined} name="password" type="password" autoComplete="new-password" />
          <Field label={t("mail.domain")} hint={t("mail.domain.hint")} name="domain" required defaultValue={s?.domain} spellCheck={false} />
          <Field label={t("mail.spf")} hint={t("mail.spf.hint")} name="spf" defaultValue={s?.spfInclude ?? ""} spellCheck={false} />
          <Alert error={save.error} />
          <button disabled={save.busy}>{t("save.settings")}</button>
        </Form>
        {s && (
          <>
            <h2>{t("mail.dns")}</h2>
            <p>{t("mail.dns.lead")}</p>
            {s.dns.map((r) => <section key={r.name + r.value} className="card"><p><code>{r.name}</code> {r.type}</p><CopyBox label={t("mail.dns.value")} value={r.value} /></section>)}
            {!s.enabled ? (
              <>
                <h2>{t("mail.start")}</h2>
                {unsaved && <p role="status">{t("mail.unsaved")}</p>}
                {!s.tested && <><button type="button" className="secondary" disabled={test.busy || unsaved} onClick={() => test.run(async () => setResult(await api.json("POST", `${base}/test`, {})))}>{t("mail.test")}</button>
                  {result && <p role="status">{result.ok ? t("mail.test.sent") : `${t("mail.test.failed")} ${result.response}`}</p>}</>}
                <Form onSubmit={(d) => test.run(async () => { await confirmed(() => api.json("POST", `${base}/enable`, { enabled: true, code: d("code") || null, consent: d("consent") ? "yes" : null })); await data.reload(); })}>
                  {!s.tested && <Field label={t("mail.test.code")} name="code" required pattern="\d{6}" inputMode="numeric" autoComplete="off" />}
                  <Check name="consent" required label={t("mail.consent")} />
                  <Alert error={test.error} />
                  <button disabled={test.busy || unsaved}>{t("mail.start")}</button>
                </Form>
              </>
            ) : <button type="button" className="secondary" disabled={test.busy} onClick={() => test.run(async () => { await confirmed(() => api.json("POST", `${base}/enable`, { enabled: false })); await data.reload(); })}>{t("mail.stop")}</button>}
          </>
        )}
      </>
    )}</Loaded>
  );
}
export function Mail() {
  const { t } = useT();
  return <Page title={t("nav.mail")}><p>{t("mail.lead")}</p><MailForm base="/mail" /></Page>;
}

export function Sso() {
  const { t } = useT();
  const { me, confirmed } = useSession();
  const data = useData<{ redirectUri: string; required: boolean; settings: { issuer: string; clientId: string; allowedDomains: string[] } | null }>("/sso/settings");
  const { busy, error, run } = useAction();
  const change = (f: () => Promise<unknown>) => run(async () => { await confirmed(f); await data.reload(); });
  return (
    <Page title={t("nav.sso")}>
      <p>{t("sso.lead")}</p>
      <Loaded from={data}>{(d) => (
        <>
          <CopyBox label={t("sso.redirect")} value={d.redirectUri} />
          <Form key={JSON.stringify(d.settings)} onSubmit={(f) => change(() => api.json("PUT", "/sso/settings", { issuer: f("issuer"), clientId: f("clientId"), clientSecret: f("clientSecret"), allowedDomains: f("domains").toLowerCase().split(/[\s,]+/).filter(Boolean) }))}>
            <Field label={t("sso.issuer")} hint={t("sso.issuer.hint")} name="issuer" type="url" required defaultValue={d.settings?.issuer} />
            <Field label={t("sso.clientId")} name="clientId" required defaultValue={d.settings?.clientId} autoComplete="off" />
            <Field label={t("sso.clientSecret")} name="clientSecret" type="password" required autoComplete="new-password" />
            <Field label={t("sso.domains")} hint={t("sso.domains.hint")} name="domains" defaultValue={d.settings?.allowedDomains.join(", ")} />
            <Alert error={error} />
            <button disabled={busy}>{t("save.settings")}</button>
          </Form>
          {d.settings && (
            <section>
              <h2>{t("sso.required")}</h2>
              <p>{t(d.required ? "sso.required.on" : "sso.required.off")}</p>
              <div className="actions">
                {!d.required && <button type="button" className="secondary" disabled={busy} onClick={() => run(async () => { location.href = (await api.json<{ url: string }>("POST", "/sso/start", { slug: me!.org.slug })).url; })}>{t("sso.try")}</button>}
                <button type="button" disabled={busy} onClick={() => change(() => api.json("POST", "/sso/required", { required: !d.required }))}>{t(d.required ? "sso.required.stop" : "sso.required.start")}</button>
                <Confirm trigger={t("sso.delete")} title={t("sso.delete")} action={t("sso.delete")} onConfirm={async () => { await confirmed(() => api.json("DELETE", "/sso/settings")); await data.reload(); }}><p>{t("sso.delete.body")}</p></Confirm>
              </div>
            </section>
          )}
        </>
      )}</Loaded>
    </Page>
  );
}

export function Tokens() {
  const { t, date } = useT();
  const { confirmed, publicKey } = useSession();
  const data = useData<{ tokens: { id: string; name: string; createdAt: number; lastUsedAt: number | null }[] }>("/tokens");
  const [token, setToken] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  return (
    <Page title={t("nav.tokens")}>
      <p>{t("tokens.lead")}</p>
      <Form onSubmit={(d) => run(async () => { 
        const { token } = await confirmed(() => api.json<{ token: string }>("POST", "/tokens", { name: d("name") }));
        setToken(cliToken(token, await publicKey()));
        await data.reload(); })}>
        <Field label={t("tokens.name")} name="name" required maxLength={80} />
        <Alert error={error} />
        <button disabled={busy}>{t("tokens.create")}</button>
      </Form>
      {token && <section className="card"><CopyBox label={t("tokens.once")} value={token} /></section>}
      <Loaded from={data}>{({ tokens }) => (
        <ul>{tokens.map((k) => <li key={k.id}>{k.name} <span className="muted">{k.lastUsedAt ? t("tokens.used", { at: date(k.lastUsedAt) }) : t("tokens.unused")}</span> <button type="button" className="link" aria-label={t("files.remove", { name: k.name })} onClick={() => run(async () => { await api.json("DELETE", `/tokens/${k.id}`); await data.reload(); })}>{t("remove")}</button></li>)}</ul>
      )}</Loaded>
    </Page>
  );
}

export function Audit() {
  const { t, has, date } = useT();
  const { me, secret, confirmed, reload } = useSession();
  const data = useData<{ keys: { id: string; owner: string; mine: boolean; publicKey: string; createdAt: number }[]; events: { kind: string; actor: string; packageId: string | null; at: number }[] }>("/audit");
  const [pkg, setPkg] = useState<OpenedPackage | null>(null);
  const { busy, error, run } = useAction();
  const identity = async () => deriveIdentity(await secret(), "audit", me!.org.id);
  const change = async (f: () => Promise<unknown>) => { await confirmed(f); await Promise.all([data.reload(), reload()]); };
  if (pkg) return <Page title={t("audit.opened")}><Opened pkg={pkg} canReport={false} /><button type="button" className="secondary" onClick={() => setPkg(null)}>{t("back")}</button></Page>;
  return (
    <Page title={t("nav.audit")}>
      <Loaded from={data}>{(d) => (
        <>
          <h2>{t("audit.keys")}</h2>
          <p>{t("audit.lead")}</p>
          <ul>{d.keys.map((k) => (
            <li key={k.id} className="card">
              <p><strong>{k.owner}</strong> {t("audit.number")}: <code>{confirmationNumber(fromBase64Url(k.publicKey))}</code> <Copy text={confirmationNumber(fromBase64Url(k.publicKey))} /></p>
              <Confirm trigger={t("remove")} title={t("audit.remove")} action={t("remove")} onConfirm={() => change(() => api.json("DELETE", `/audit/keys/${k.id}`))}><p>{t("audit.remove.body")}</p></Confirm>
            </li>
          ))}</ul>
          {!d.keys.some((k) => k.mine) && (
            <Confirm danger={false} trigger={t("audit.add")} title={t("audit.add")} action={t("audit.add")} onConfirm={async () => { const me = await identity(); await change(() => api.json("POST", "/audit/keys", { publicKey: toBase64Url(me.publicKey) })); }}><p>{t("audit.add.body")}</p></Confirm>
          )}
          <Alert error={error} />
          <h2>{t("audit.events")}</h2>
          <div className="scroll"><table>
            <thead><tr><th scope="col">{t("audit.at")}</th><th scope="col">{t("audit.actor")}</th><th scope="col">{t("audit.what")}</th><th scope="col"><span className="visually-hidden">{t("open")}</span></th></tr></thead>
            <tbody>{d.events.map((e, i) => (
              <tr key={i}><td>{date(e.at)}</td><td>{e.actor === "link" ? t("aLink") : e.actor}</td><td>{has(`event.${e.kind}`) ? t(`event.${e.kind}` as Key) : e.kind}</td>
                <td>{e.kind === "package_sent" && d.keys.some((k) => k.mine) && <button type="button" className="link" disabled={busy} onClick={() => run(async () => { const r = await confirmed(() => api.json<OpenedReply>("POST", `/audit/packages/${e.packageId}/open`, {})); setPkg(openWithIdentity(r, await identity(), "audit")); })}>{t("audit.open")}</button>}</td></tr>
            ))}</tbody>
          </table></div>
        </>
      )}</Loaded>
    </Page>
  );
}

interface Org { id: string; slug: string; name: string; status: "active" | "suspended"; members: number; storageBytes: number; transferBytes: number; mails: number; maxStorageBytes: number | null; maxMonthlyTransferBytes: number | null; maxMonthlyMails: number | null; maxMembers: number | null }
const GB = 1024 ** 3;

export function Operator() {
  const { t, size, date } = useT();
  const { me, confirmed } = useSession();
  const orgs = useData<{ month: string; orgs: Org[] }>("/operator/orgs");
  const reports = useData<{ reports: { id: string; reason: "malware" | "illegal" | "harassment" | "other"; detail: string; state: "open" | "closed"; createdAt: number; orgName: string; packageId: string }[] }>("/operator/reports");
  const [invite, setInvite] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const limit = (s: string, unit = 1) => (s === "" ? null : Math.round(Number(s) * unit));
  return (
    <Page title={t("nav.operator")}>
      <Alert error={error} />
      <h2>{t("op.reports")}</h2>
      <Loaded from={reports}>{({ reports: rs }) => rs.length === 0 ? <p>{t("op.noReports")}</p> : <ul>{rs.map((r) => (
        <li key={r.id} className="card">
          <p><strong>{r.orgName}</strong> {t(`reason.${r.reason}`)} <span className="muted">{date(r.createdAt)} · {t(`op.report.${r.state}`)}</span></p>
          {r.detail && <p className="message">{r.detail}</p>}
          {r.state === "open" && <div className="actions">{(["close", "revoke", "suspend"] as const).map((action) => <Confirm key={action} danger={action !== "close"} trigger={t(`op.${action}`)} title={t(`op.${action}`)} action={t(`op.${action}`)} onConfirm={async () => { await confirmed(() => api.json("POST", `/operator/reports/${r.id}`, { action })); await Promise.all([reports.reload(), orgs.reload()]); }}><p>{t(`op.${action}.body`)}</p></Confirm>)}</div>}
        </li>
      ))}</ul>}</Loaded>
      <h2>{t("op.orgs")}</h2>
      <Loaded from={orgs}>{(d) => <>{d.orgs.map((o) => (
        <details key={o.id} className="card">
          <summary>{o.name} ({o.slug}) — {t(`op.${o.status}`)}</summary>
          <p>{t("op.use", { members: o.members, storage: size(o.storageBytes), transfer: size(o.transferBytes), mails: o.mails, month: d.month })}</p>
          <Form onSubmit={(f) => run(async () => {
            await confirmed(() => api.json("PUT", `/operator/orgs/${o.id}`, { status: f("suspended") ? "suspended" : "active", maxStorageBytes: limit(f("storage"), GB), maxMonthlyTransferBytes: limit(f("transfer"), GB), maxMonthlyMails: limit(f("mails")), maxMembers: limit(f("members")) }));
            await orgs.reload();
          })}>
            <p className="hint">{t("op.limits.hint")}</p>
            <Field label={t("op.maxStorage")} name="storage" type="number" min={0} step="any" defaultValue={o.maxStorageBytes === null ? "" : o.maxStorageBytes / GB} />
            <Field label={t("op.maxTransfer")} name="transfer" type="number" min={0} step="any" defaultValue={o.maxMonthlyTransferBytes === null ? "" : o.maxMonthlyTransferBytes / GB} />
            <Field label={t("op.maxMails")} name="mails" type="number" min={0} defaultValue={o.maxMonthlyMails ?? ""} />
            <Field label={t("op.maxMembers")} name="members" type="number" min={1} defaultValue={o.maxMembers ?? ""} />
            {o.id !== me!.org.id && <Check name="suspended" label={t("op.suspended")} defaultChecked={o.status === "suspended"} />}
            <button disabled={busy}>{t("save.settings")}</button>
          </Form>
        </details>
      ))}</>}</Loaded>
      <button type="button" className="secondary" disabled={busy} onClick={() => run(async () => setInvite((await confirmed(() => api.json<{ url: string }>("POST", "/operator/invites", {}))).url))}>{t("op.invite")}</button>
      {invite && <section className="card"><CopyBox label={t("op.inviteLink")} value={invite} /></section>}
      <h2>{t("op.mail")}</h2>
      <p>{t("op.mail.lead")}</p>
      <MailForm base="/operator/mail" />
    </Page>
  );
}
