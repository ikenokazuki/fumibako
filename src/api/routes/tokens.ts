import { Hono } from "hono";
import { recordEvent } from "../../audit/events.ts";
import { AppError, notFound } from "../../errors.ts";
import { hashToken, newId, newToken } from "../../ids.ts";
import { body, requireMember, str, type Deps, type Env } from "../context.ts";

/** Tokens for the command line client. They can send, and nothing else. */
export function tokenRoutes(deps: Deps): Hono<Env> {
  const app = new Hono<Env>();
  app.get("/", requireMember(deps), (c) => c.json({
    tokens: c.get("scope").all("SELECT id, name, created_at AS createdAt, last_used_at AS lastUsedAt FROM api_tokens WHERE tenant_id = $t AND member_id = $me ORDER BY created_at", { me: c.get("session").member.id }),
  }));
  app.post("/", requireMember(deps, { recent: true }), async (c) => {
    const { name } = await body(c, { name: str(80) });
    const s = c.get("scope");
    const m = c.get("session").member;
    if (s.get<{ n: number }>("SELECT count(*) n FROM api_tokens WHERE tenant_id = $t AND member_id = $me", { me: m.id })!.n >= 20) throw new AppError(409, "TOKEN_LIMIT");
    const token = `fbk_${newToken()}`;
    s.run("INSERT INTO api_tokens (id, tenant_id, member_id, name, token_hash, created_at) VALUES ($id, $t, $me, $name, $hash, $now)", { id: newId(), me: m.id, name, hash: hashToken(token), now: deps.now() });
    recordEvent(s, { kind: "api_token_created", actor: m.email, detail: { name } }, deps.now());
    return c.json({ token });
  });
  app.delete("/:id", requireMember(deps), (c) => {
    const s = c.get("scope");
    const m = c.get("session").member;
    if (s.run("DELETE FROM api_tokens WHERE id = $id AND tenant_id = $t AND member_id = $me", { id: c.req.param("id"), me: m.id }) !== 1) throw notFound();
    recordEvent(s, { kind: "api_token_revoked", actor: m.email }, deps.now());
    return c.json({ ok: true });
  });
  return app;
}
