import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { fromBase64Url, toBase64Url } from "../../../shared/bytes.ts";
import { Api, ApiError } from "../../../shared/client/api.ts";
import type { PasskeyResult } from "../../../shared/client/enroll.ts";
import { deriveIdentity } from "../../../shared/identity.ts";
import { browserPasskeys } from "./passkey.ts";

export const api = new Api(location.origin);

export interface Me {
  member: { id: string; email: string; name: string; role: "owner" | "member"; operator: boolean };
  org: { id: string; slug: string; name: string; auditEnabled: boolean; ssoRequired: boolean };
}
interface Options { challengeId: string; tenantId: string; options: unknown }
interface Session {
  /** undefined while loading, null when signed out. */
  me: Me | null | undefined;
  signIn(slug: string): Promise<Uint8Array>;
  register(path: string, input: unknown): Promise<void>;
  signOut(): Promise<void>;
  reload(): Promise<Me>;
  /** The passkey's secret. Kept only in this page's memory, so after a reload the prompt appears again when it is needed. */
  secret(): Promise<Uint8Array>;
  /** The public key that came from the member's own passkey, not from the server. Remembered, so sending needs no prompt. */
  publicKey(): Promise<Uint8Array>;
  /** Runs something that needs a passkey prompt first, because it is a lasting change or because the session has ended. */
  confirmed<T>(run: () => Promise<T>): Promise<T>;
}
const Context = createContext<Session | null>(null);
export const useSession = (): Session => use(Context)!;
const SLUG = "fumibako.org";
const KEY = (m: Me) => `fumibako.key.${m.member.id}`;
export const lastSlug = (): string => localStorage.getItem(SLUG) ?? "";

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>();
  const [prf, setPrf] = useState<Uint8Array | null>(null);
  const reload = useCallback(async () => {
    try {
      const m = await api.json<Me>("GET", "/auth/me");
      localStorage.setItem(SLUG, m.org.slug);
      setMe(m);
      return m;
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 0)) setMe(null);
      throw e;
    }
  }, []);
  useEffect(() => { reload().catch(() => setMe(null)); }, [reload]);

  const value = useMemo((): Session => {
    const finish = async (r: PasskeyResult, path: string, body: object) => {
      await api.json("POST", path, { ...body, response: r.response });
      setPrf(r.prf);
      const m = await reload();
      localStorage.setItem(KEY(m), toBase64Url(deriveIdentity(r.prf, "member", m.org.id).publicKey));
      return r.prf;
    };
    const signIn = async (slug: string) => {
      const o = await api.json<Options>("POST", "/auth/login/options", { slug });
      return finish(await browserPasskeys.get(o.options), "/auth/login/verify", { challengeId: o.challengeId });
    };
    const again = () => signIn(me!.org.slug);
    return {
      me, signIn, reload,
      async register(path, input) {
        const o = await api.json<Options>("POST", path, input);
        const r = await browserPasskeys.create(o.options);
        await finish(r, "/auth/register/verify", { challengeId: o.challengeId, publicKey: toBase64Url(deriveIdentity(r.prf, "member", o.tenantId).publicKey) });
      },
      async signOut() {
        // Already signed out on the server, for example after a long break: forget it here too.
        await api.json("POST", "/auth/logout", {}).catch((e: unknown) => { if (!(e instanceof ApiError && e.status === 401)) throw e; });
        setPrf(null);
        setMe(null);
      },
      secret: async () => prf ?? again(),
      async publicKey() {
        const known = localStorage.getItem(KEY(me!));
        return known ? fromBase64Url(known) : deriveIdentity(prf ?? (await again()), "member", me!.org.id).publicKey;
      },
      async confirmed(run) {
        try {
          return await run();
        } catch (e) {
          if (!(e instanceof ApiError && (e.code === "REAUTH_REQUIRED" || e.code === "LOGIN_REQUIRED"))) throw e;
          await again();
          return run();
        }
      },
    };
  }, [me, prf, reload]);
  return <Context value={value}>{children}</Context>;
}
