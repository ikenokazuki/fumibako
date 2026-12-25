import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { fromBase64Url, toBase64Url } from "../../../shared/bytes.ts";
import type { SentTargets } from "../../../shared/client/send.ts";
import { deriveEnrollBoxKey, deriveIdentity } from "../../../shared/identity.ts";
import { openEnrollKey } from "../../../shared/link.ts";
import { openManifest, type Manifest } from "../../../shared/manifest.ts";
import { unwrapWith } from "../../../shared/wrap.ts";
import { Alert, Check, Confirm, CopyBox, Form, Loaded, Page, useAction, useData } from "../components.tsx";
import { useT, type Key } from "../i18n/index.tsx";
import { useHanded, waitingFor } from "../lib/handed.ts";
import { api, useSession } from "../lib/session.tsx";
import { run as work } from "../lib/work.ts";
import { EnrollLink, LinkMail, nothingWanted, OwnNotice, SentLinks, TargetFields, useTargets, type Context, type Wanted } from "./targets.tsx";

interface Row { id: string; sender: string; size: number; files: number; state: "ready" | "revoked" | "expired"; opens: number; targets: string | null; createdAt: number; expiresAt: number; audited: number; mine: number; /** Unused first-time links, one id on each line. */ waiting: string | null }

/** First-time links that are not used yet. They are easy to forget: the server cannot send them. */
function Waiting({ row }: { row: Row }) {
  const { t } = useT();
  const { unsent, waiting } = waitingFor(row, useHanded());
  return (
    <>
      {unsent > 0 && <><br /><Link className="unsent" to={`/sent/${row.id}`}>{t("list.unsent", { n: unsent })}</Link></>}
      {waiting > 0 && <><br /><span className="muted">{t("list.waiting", { n: waiting })}</span></>}
    </>
  );
}

export function SentList() {
  const { t, date, size } = useT();
  const { me } = useSession();
  const [all, setAll] = useState(false);
  const list = useData<{ packages: Row[] }>(`/packages${all ? "?all=1" : ""}`);
  return (
    <Page title={t("list.title")}>
      {me!.member.role === "owner" && <Check label={t("list.all")} checked={all} onChange={(e) => setAll(e.target.checked)} />}
      <Loaded from={list}>{({ packages }) => packages.length === 0 ? <p>{t("list.empty")} <Link to="/send">{t("send.title")}</Link></p> : (
        <div className="scroll">
          <table>
            <thead><tr><th scope="col">{t("list.sentAt")}</th>{all && <th scope="col">{t("list.sender")}</th>}<th scope="col">{t("list.to")}</th><th scope="col">{t("list.files")}</th><th scope="col">{t("list.opens")}</th><th scope="col">{t("list.state")}</th></tr></thead>
            <tbody>{packages.map((p) => (
              <tr key={p.id}>
                <td><Link to={`/sent/${p.id}`}>{date(p.createdAt)}</Link></td>
                {all && <td>{p.sender}</td>}
                <td>{(p.targets ?? "").split("\n").map((x) => x || t("aLink")).join(", ")}</td>
                <td>{p.files} ({size(p.size)})</td>
                <td>{p.opens}</td>
                <td>{t(`state.${p.state}`)}<Waiting row={p} /></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}</Loaded>
    </Page>
  );
}

interface Detail {
  id: string; state: Row["state"]; size: number; audited: boolean; createdAt: number; expiresAt: number; mine: boolean; manifest: string | null; senderWrapped: string | null;
  grants: { id: string; kind: "link" | "enroll" | "recipient"; state: "active" | "used"; email: string | null; label: string | null; passphrase: boolean; opens: number; maxOpens: number | null; senderWrapped: string | null }[];
  mails: { kind: string; address: string; status: string; at: number }[];
  events: { actor: string; kind: string; at: number }[];
}
interface Unlocked { packageKey: Uint8Array; publicKey: Uint8Array; manifest: Manifest; links: Record<string, string> }

export function PackageDetail() {
  const { t, has, date, size } = useT();
  const { id } = useParams() as { id: string };
  const { me, secret } = useSession();
  const go = useNavigate();
  const detail = useData<Detail>(`/packages/${id}`);
  const ctx = useData<Context>("/packages/context");
  const [open, setOpen] = useState<Unlocked | null>(null);
  const [wanted, setWanted] = useState<Wanted>(nothingWanted);
  const [added, setAdded] = useState<(SentTargets & { passphrase: boolean; direct: string[] }) | null>(null);
  const unlock = useAction();
  const more = useAction();
  const { prepare, dialog } = useTargets();
  const handed = useHanded();

  const unlockWith = (d: Detail) => unlock.run(async () => {
    const prf = await secret();
    const mine = deriveIdentity(prf, "member", me!.org.id);
    const boxKey = deriveEnrollBoxKey(prf, me!.org.id);
    const packageId = fromBase64Url(d.id);
    const own = (wrapped: string) => unwrapWith(mine.secretKey, mine.publicKey, fromBase64Url(wrapped), { purpose: "sender", packageId });
    const packageKey = own(d.senderWrapped!);
    setOpen({
      packageKey, publicKey: mine.publicKey, manifest: openManifest(packageKey, packageId, fromBase64Url(d.manifest!)),
      links: Object.fromEntries(d.grants.filter((g) => g.senderWrapped).map((g) => [g.id, g.kind === "enroll"
        ? `${location.origin}/e/${g.id}#${toBase64Url(openEnrollKey(boxKey, fromBase64Url(g.senderWrapped!), packageId, g.email!))}`
        : `${location.origin}/l/${g.id}#${toBase64Url(own(g.senderWrapped!))}`])),
    });
  });

  return (
    <Page title={t("detail.title")}>
      <Loaded from={detail}>{(d) => (
        <>
          <dl>
            <dt>{t("list.state")}</dt><dd>{t(`state.${d.state}`)}</dd>
            <dt>{t("list.sentAt")}</dt><dd>{date(d.createdAt)}</dd>
            <dt>{t("expires")}</dt><dd>{date(d.expiresAt)}</dd>
            <dt>{t("list.files")}</dt><dd>{size(d.size)}</dd>
          </dl>
          {d.audited && <p className="hint">{t("detail.audited")}</p>}
          {open ? (
            <section className="card">
              <ul className="files">{open.manifest.files.map((f, i) => <li key={i}><span>{f.name}</span><span className="muted">{size(f.size)}</span></li>)}</ul>
              {open.manifest.message && <p className="message">{open.manifest.message}</p>}
            </section>
          ) : d.manifest && (
            <section>
              <button type="button" className="secondary" disabled={unlock.busy} onClick={() => unlockWith(d)}>{t("detail.unlock")}</button>
              <Alert error={unlock.error} />
            </section>
          )}
          <h2>{t("list.to")}</h2>
          <ul className="grants">{d.grants.map((g) => {
            const unsent = d.mine && d.state === "ready" && g.kind === "enroll" && g.state === "active" && !handed.has(g.id);
            const url = d.state === "ready" && g.state === "active" ? open?.links[g.id] : undefined;
            return (
            <li key={g.id} className="card">
              <p><strong>{g.email ?? g.label ?? t("aLink")}</strong> <span className="muted">{t(g.kind === "recipient" && g.state === "used" ? "grant.replaced" : `grant.${g.kind}`)} · {g.kind === "enroll" ? (unsent ? <strong className="unsent">{t("grant.unsent")}</strong> : t(g.state === "used" ? "grant.enrolled" : "grant.waiting")) : t("grant.opens", { n: g.opens, max: g.maxOpens ? ` / ${g.maxOpens}` : "" })}</span></p>
              {url && (g.kind === "enroll" ? <EnrollLink id={g.id} email={g.email!} url={url} /> : <><CopyBox label={t("sent.link")} value={url} /><LinkMail url={url} passphrase={g.passphrase} /></>)}
              {d.mine && d.state === "ready" && g.kind === "recipient" && g.state === "active" && <OwnNotice packageId={d.id} emails={[g.email!]} />}
              {unsent && !open && <p className="hint">{t("grant.unsent.hint")}</p>}
              {d.state === "ready" && g.state === "active" && <Confirm trigger={t("grant.remove")} title={t("grant.remove")} action={t("grant.remove")} onConfirm={async () => { await api.json("DELETE", `/packages/${d.id}/grants/${g.id}`); await detail.reload(); }}><p>{t("grant.remove.body")}</p></Confirm>}
            </li>
            );
          })}</ul>
          {added && <SentLinks sent={added} packageId={d.id} passphrase={added.passphrase} direct={added.direct} />}
          {d.mine && d.state === "ready" && open && ctx.data && (
            <details>
              <summary>{t("detail.add")}</summary>
              <Form onSubmit={() => more.run(async () => {
                const targets = await prepare(wanted, null);
                if (!targets) return;
                const sent = await work("addTargets", { packageId: d.id, packageKey: open.packageKey, senderPublicKey: open.publicKey, targets });
                setAdded({ ...sent, passphrase: wanted.passphrase !== "", direct: targets.recipients.map((x) => x.email) });
                setWanted(nothingWanted);
                await detail.reload();
              })}>
                <TargetFields value={wanted} onChange={setWanted} mailEnabled={ctx.data.mailEnabled} />
                <Alert error={more.error} />
                <button disabled={more.busy}>{t("detail.add")}</button>
              </Form>
            </details>
          )}
          {dialog}
          {d.mails.length > 0 && <><h2>{t("detail.mails")}</h2><ul>{d.mails.map((m, i) => <li key={i}>{date(m.at)} {m.address} — {has(`mailKind.${m.kind}`) ? t(`mailKind.${m.kind}` as Key) : m.kind}: {has(`mailStatus.${m.status}`) ? t(`mailStatus.${m.status}` as Key) : m.status}</li>)}</ul></>}
          <h2>{t("detail.events")}</h2>
          <ul>{d.events.map((e, i) => <li key={i}>{date(e.at)} {e.actor === "link" ? t("aLink") : e.actor} — {has(`event.${e.kind}`) ? t(`event.${e.kind}` as Key) : e.kind}</li>)}</ul>
          {d.state === "ready" && <Confirm trigger={t("revoke")} title={t("revoke")} action={t("revoke")} onConfirm={async () => { await api.json("DELETE", `/packages/${d.id}`); await go("/sent"); }}><p>{t("revoke.body")}</p></Confirm>}
        </>
      )}</Loaded>
    </Page>
  );
}
