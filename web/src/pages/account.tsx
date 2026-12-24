import { useEffect, useState } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router";
import { Alert, Field, Form, Loaded, Page, useAction, useData } from "../components.tsx";
import { useT } from "../i18n/index.tsx";
import { api, lastSlug, useSession } from "../lib/session.tsx";

export interface Status { setupNeeded: boolean; signup: "closed" | "invite" | "open"; abuseContact: string | null }
const token = () => location.hash.slice(1);

function PasskeyNote() {
  const { t } = useT();
  return <p className="hint">{t("passkey.note")}</p>;
}

/** Creates an organization: the first one with the token from the server's log, later ones through sign-up. */
export function NewOrg({ path }: { path: "/auth/setup/options" | "/auth/signup/options" }) {
  const { t } = useT();
  const { register } = useSession();
  const go = useNavigate();
  const { busy, error, run } = useAction();
  const setup = path === "/auth/setup/options";
  return (
    <Page title={t(setup ? "setup.title" : "signup.title")} narrow>
      <p>{t(setup ? "setup.lead" : "signup.lead")}</p>
      <Form onSubmit={(d) => run(async () => {
        await register(path, { token: token() || null, orgName: d("orgName"), slug: d("slug").toLowerCase(), email: d("email"), name: d("name") });
        await go("/send", { replace: true });
      })}>
        <Field label={t("orgName")} name="orgName" required maxLength={80} autoComplete="organization" />
        <Field label={t("slug")} hint={t("slug.hint")} name="slug" required pattern="[a-z0-9][a-z0-9\-]{1,38}[a-z0-9]" autoCapitalize="none" spellCheck={false} />
        <Field label={t("yourName")} name="name" required maxLength={80} autoComplete="name" />
        <Field label={t("email")} name="email" type="email" required autoComplete="email" />
        <PasskeyNote />
        <Alert error={error} />
        <button disabled={busy}>{t("createPasskey")}</button>
      </Form>
    </Page>
  );
}

export function Join() {
  const { t } = useT();
  const { register } = useSession();
  const go = useNavigate();
  const [invite, setInvite] = useState<{ email: string; orgName: string } | null>(null);
  const check = useAction();
  const { busy, error, run } = useAction();
  const { run: runCheck } = check;
  useEffect(() => { void runCheck(async () => setInvite(await api.json("POST", "/auth/invite/check", { token: token() }))); }, [runCheck]);
  return (
    <Page title={t("join.title")} narrow>
      <Alert error={check.error} />
      {invite && (
        <Form onSubmit={(d) => run(async () => {
          await register("/auth/invite/options", { token: token(), name: d("name") });
          await go("/send", { replace: true });
        })}>
          <p>{t("join.lead", { org: invite.orgName, email: invite.email })}</p>
          <Field label={t("yourName")} name="name" required maxLength={80} autoComplete="name" />
          <PasskeyNote />
          <Alert error={error} />
          <button disabled={busy}>{t("createPasskey")}</button>
        </Form>
      )}
    </Page>
  );
}

export function Login() {
  const { t } = useT();
  const { me, signIn, register } = useSession();
  const go = useNavigate();
  const { slug: fromUrl } = useParams();
  const [query] = useSearchParams();
  const [slug, setSlug] = useState(fromUrl ?? lastSlug());
  const status = useData<Status>("/auth/status");
  const { busy, error, run } = useAction();
  const sso = query.get("sso");
  const org = () => slug.trim().toLowerCase();
  // An owner who tried the provider from the settings comes back here signed in.
  if (me) {
    return !sso ? <Navigate to="/send" replace /> : (
      <Page title={t("nav.sso")} narrow>
        {sso === "ok" ? <p role="status" className="ok">{t("sso.works")}</p> : <Alert>{t(sso === "unverified" ? "login.sso.unverified" : "login.sso.failed")}</Alert>}
        <Link to="/sso">{t("back")}</Link>
      </Page>
    );
  }
  return (
    <Page title={t("login.title")} narrow>
      <Loaded from={status}>{(s) => s.setupNeeded ? <p>{t("login.setupNeeded")}</p> : (
        <>
          <p>{t("login.lead")}</p>
          {sso === "ok" && <p role="status" className="ok">{t("login.ssoOk")}</p>}
          {(sso === "failed" || sso === "unverified") && <Alert>{t(`login.sso.${sso}`)}</Alert>}
          <Form onSubmit={() => run(async () => { await signIn(org()); await go("/send"); })}>
            <Field label={t("slug")} value={slug} onChange={(e) => setSlug(e.target.value)} required autoCapitalize="none" spellCheck={false} autoComplete="organization" />
            <Alert error={error} />
            <button disabled={busy}>{t("login.passkey")}</button>
          </Form>
          <div className="actions">
            <button type="button" className="secondary" disabled={busy || !slug} onClick={() => run(async () => { location.href = (await api.json<{ url: string }>("POST", "/sso/start", { slug: org() })).url; })}>{t("login.sso")}</button>
            {sso === "ok" && <button type="button" className="secondary" disabled={busy} onClick={() => run(async () => { await register("/auth/sso/options", { slug: org() }); await go("/send"); })}>{t("login.ssoJoin")}</button>}
          </div>
          <p className="muted">{t("login.lost")}{s.signup === "open" && <> <Link to="/signup">{t("signup.title")}</Link></>}</p>
        </>
      )}</Loaded>
    </Page>
  );
}
