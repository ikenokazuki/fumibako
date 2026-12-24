CREATE TABLE tenants (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  audit_enabled INTEGER NOT NULL DEFAULT 0,
  sso_required INTEGER NOT NULL DEFAULT 0,
  max_storage_bytes INTEGER,
  max_monthly_transfer_bytes INTEGER,
  max_monthly_mails INTEGER,
  max_members INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE members (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
  is_operator INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  public_key BLOB NOT NULL,
  pins BLOB,
  pins_version INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE (tenant_id, email)
);
CREATE TABLE recipients (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  email TEXT NOT NULL,
  public_key BLOB NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (tenant_id, email)
);
CREATE TABLE passkeys (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  member_id TEXT UNIQUE REFERENCES members(id) ON DELETE CASCADE,
  recipient_id TEXT UNIQUE REFERENCES recipients(id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL,
  public_key BLOB NOT NULL,
  counter INTEGER NOT NULL,
  transports TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK ((member_id IS NULL) <> (recipient_id IS NULL))
);
CREATE UNIQUE INDEX passkeys_member_credential ON passkeys (tenant_id, credential_id) WHERE member_id IS NOT NULL;
CREATE UNIQUE INDEX passkeys_recipient_credential ON passkeys (tenant_id, credential_id) WHERE recipient_id IS NOT NULL;
CREATE INDEX passkeys_credential ON passkeys (credential_id);
-- tenant_id has no foreign key: a new organization is stored only when its first passkey is verified.
CREATE TABLE challenges (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  flow TEXT NOT NULL,
  challenge TEXT NOT NULL,
  data TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  verified_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE packages (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  member_id TEXT NOT NULL REFERENCES members(id),
  state TEXT NOT NULL CHECK (state IN ('uploading', 'ready', 'revoked', 'expired')),
  manifest BLOB,
  audited INTEGER NOT NULL DEFAULT 0,
  notify INTEGER NOT NULL DEFAULT 0,
  size INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  blobs_deleted_at INTEGER
);
CREATE INDEX packages_member ON packages (tenant_id, member_id, created_at);
CREATE INDEX packages_expiry ON packages (state, expires_at);
CREATE TABLE package_files (
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  package_id TEXT NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  size INTEGER NOT NULL,
  PRIMARY KEY (package_id, idx)
);
CREATE TABLE package_parts (
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  package_id TEXT NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  part INTEGER NOT NULL,
  PRIMARY KEY (package_id, idx, part)
);
CREATE TABLE audit_keys (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  member_id TEXT NOT NULL REFERENCES members(id),
  public_key BLOB NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE TABLE grants (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  package_id TEXT NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('sender', 'link', 'enroll', 'recipient', 'audit')),
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'used')),
  recipient_id TEXT REFERENCES recipients(id) ON DELETE CASCADE,
  audit_key_id TEXT REFERENCES audit_keys(id),
  email TEXT,
  label TEXT,
  auth_hash TEXT,
  salt BLOB,
  wrapped BLOB,
  -- The link key, wrapped for the sender: to show a link again and to check enrollments.
  sender_wrapped BLOB,
  enrollment_tag BLOB,
  max_opens INTEGER,
  opens INTEGER NOT NULL DEFAULT 0,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX grants_package ON grants (package_id, kind);
CREATE TABLE tickets (
  token_hash TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  package_id TEXT NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  grant_id TEXT NOT NULL REFERENCES grants(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE codes (
  grant_id TEXT PRIMARY KEY REFERENCES grants(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  package_id TEXT,
  actor TEXT NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX events_tenant ON events (tenant_id, at);
CREATE INDEX events_package ON events (package_id, at);
-- tenant_id is 'server' for the settings every organization falls back to.
CREATE TABLE mail_settings (
  tenant_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  host TEXT NOT NULL,
  port INTEGER NOT NULL CHECK (port IN (465, 587)),
  username TEXT,
  password_enc TEXT,
  domain TEXT NOT NULL,
  dkim_selector TEXT NOT NULL,
  dkim_private_enc TEXT NOT NULL,
  dkim_public TEXT NOT NULL,
  spf_include TEXT,
  test_code_hash TEXT,
  test_expires_at INTEGER,
  test_attempts INTEGER NOT NULL DEFAULT 0,
  tested_at INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE TABLE mail_deliveries (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  member_id TEXT,
  package_id TEXT,
  kind TEXT NOT NULL,
  to_address TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sending', 'sent', 'failed', 'unknown')),
  response TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX mail_deliveries_member ON mail_deliveries (tenant_id, member_id, created_at);
CREATE TABLE oidc_settings (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
  issuer TEXT NOT NULL,
  client_id TEXT NOT NULL,
  client_secret_enc TEXT NOT NULL,
  allowed_domains TEXT NOT NULL
);
CREATE TABLE oidc_logins (
  state_hash TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  browser_hash TEXT NOT NULL,
  nonce TEXT NOT NULL,
  verifier TEXT NOT NULL,
  email TEXT,
  name TEXT,
  completed_at INTEGER,
  expires_at INTEGER NOT NULL
);
CREATE TABLE api_tokens (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  last_used_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE usage_monthly (
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  month TEXT NOT NULL,
  transfer_bytes INTEGER NOT NULL DEFAULT 0,
  mails INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, month)
);
CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  package_id TEXT NOT NULL REFERENCES packages(id),
  grant_id TEXT NOT NULL REFERENCES grants(id) UNIQUE,
  reason TEXT NOT NULL CHECK (reason IN ('malware', 'illegal', 'harassment', 'other')),
  detail TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed')),
  created_at INTEGER NOT NULL
);
CREATE TABLE org_invites (
  token_hash TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  used_at INTEGER,
  expires_at INTEGER NOT NULL
);
