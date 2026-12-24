# ADR-0001: Encryption keys come from passkeys

**Status:** accepted

People outside an organization should receive files without a password and without installing anything, and the server must not be able to open the files.

**Decision.** Each person's X-Wing key pair is derived from the output of the WebAuthn PRF extension. Nothing secret is stored, not even in encrypted form.

**Considered**

- *A password-derived key.* This is the problem we want to remove.
- *A key stored in the browser.* Clearing site data or changing devices would lose it, and script running on the page could copy it at any time.
- *A key held by the server and released after a mail code.* Then the server, or someone who has its database, can open everything.

**Consequences.** Passkey providers without PRF do not work; the client asks the browser first where it can, and otherwise finds out after the passkey was made, then stops and tells the browser that the passkey is unused. A lost passkey means lost access to earlier files. The host name cannot change. Each person has one passkey per organization for now; several passkeys need the package key wrapped for each of them.
