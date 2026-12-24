import { StrictMode, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Navigate, NavLink, Outlet, useLocation } from "react-router";
import { RouterProvider } from "react-router/dom";
import { Alert, Loading, Page, useAction } from "./components.tsx";
import { LanguageProvider, useT } from "./i18n/index.tsx";
import { removeOldCopies } from "./lib/save.ts";
import { SessionProvider, useSession } from "./lib/session.tsx";
import { Join, Login, NewOrg } from "./pages/account.tsx";
import { Enroll, OpenLink, Receive } from "./pages/receive.tsx";
import { Send } from "./pages/send.tsx";
import { PackageDetail, SentList } from "./pages/sent.tsx";
import { Audit, Mail, Members, Operator, Sso, Tokens } from "./pages/settings.tsx";

function Shell() {
  const { t, lang, setLang } = useT();
  const { me, signOut } = useSession();
  const { pathname } = useLocation();
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);
  const out = useAction();
  // A client-side page change is silent for screen readers unless focus moves.
  useEffect(() => {
    if (first.current) first.current = false;
    else main.current?.focus();
  }, [pathname]);
  // Receivers see no navigation: they came for one delivery.
  const receiving = /^\/(l|e|r)\//.test(pathname);
  return (
    <>
      <a href="#main" className="skip">{t("skip")}</a>
      <header>
        <span className="brand"><img src="/assets/favicon.svg" alt="" width="28" height="28" />Fumibako</span>
        {me && !receiving && (
          <nav aria-label={t("nav")}>
            <NavLink to="/send">{t("nav.send")}</NavLink>
            <NavLink to="/sent">{t("nav.sent")}</NavLink>
            {me.member.role === "owner" && <><NavLink to="/members">{t("nav.members")}</NavLink><NavLink to="/audit">{t("nav.audit")}</NavLink><NavLink to="/mail">{t("nav.mail")}</NavLink><NavLink to="/sso">{t("nav.sso")}</NavLink></>}
            <NavLink to="/tokens">{t("nav.tokens")}</NavLink>
            {me.member.operator && <NavLink to="/operator">{t("nav.operator")}</NavLink>}
          </nav>
        )}
        <div className="who">
          <button type="button" className="link" lang={lang === "ja" ? "en" : "ja"} onClick={() => setLang(lang === "ja" ? "en" : "ja")}>{lang === "ja" ? "English" : "日本語"}</button>
          {me && !receiving && <><span className="muted">{me.member.name} ({me.org.name})</span><button type="button" className="link" onClick={() => out.run(signOut)}>{t("signOut")}</button></>}
        </div>
      </header>
      <main id="main" ref={main} tabIndex={-1}><Alert error={out.error} /><Outlet /></main>
      <footer>{t("footer")} <a href={`/docs/HOW_IT_WORKS${lang === "ja" ? ".ja" : ""}.html`} target="_blank" rel="noreferrer">{t("footer.docs")}</a></footer>
    </>
  );
}

function Private({ role }: { role?: "owner" | "operator" }) {
  const { me } = useSession();
  if (me === undefined) return <Loading />;
  if (me === null) return <Navigate to="/login" replace />;
  if (role === "owner" && me.member.role !== "owner" || role === "operator" && !me.member.operator) return <Missing />;
  return <Outlet />;
}
function Missing() {
  const { t } = useT();
  return <Page title={t("missing.title")} narrow><p>{t("missing.body")}</p></Page>;
}
function Crashed() {
  const { t } = useT();
  return <main><Page title={t("crash.title")} narrow><p>{t("crash.body")}</p><button type="button" onClick={() => location.reload()}>{t("reload")}</button></Page></main>;
}

const router = createBrowserRouter([{
  element: <Shell />, errorElement: <Crashed />, children: [
    { path: "/", element: <Navigate to="/send" replace /> },
    { path: "/setup", element: <NewOrg path="/auth/setup/options" /> },
    { path: "/signup", element: <NewOrg path="/auth/signup/options" /> },
    { path: "/join", element: <Join /> },
    { path: "/login/:slug?", element: <Login /> },
    { path: "/l/:id", element: <OpenLink /> },
    { path: "/e/:id", element: <Enroll /> },
    { path: "/r/:id", element: <Receive /> },
    { element: <Private />, children: [{ path: "/send", element: <Send /> }, { path: "/sent", element: <SentList /> }, { path: "/sent/:id", element: <PackageDetail /> }, { path: "/tokens", element: <Tokens /> }] },
    { element: <Private role="owner" />, children: [{ path: "/members", element: <Members /> }, { path: "/audit", element: <Audit /> }, { path: "/mail", element: <Mail /> }, { path: "/sso", element: <Sso /> }] },
    { element: <Private role="operator" />, children: [{ path: "/operator", element: <Operator /> }] },
    { path: "*", element: <Missing /> },
  ],
}]);

void removeOldCopies();
createRoot(document.getElementById("root")!).render(<StrictMode><LanguageProvider><SessionProvider><RouterProvider router={router} /></SessionProvider></LanguageProvider></StrictMode>);
