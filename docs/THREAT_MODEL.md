# Threat model

## What is protected

File contents, file names and messages, and the keys to them; the binding between an address and its owner's key; and the separation of organizations on one server.

## Who we defend against

| Attacker | What they get | What stops them |
| :-- | :-- | :-- |
| Someone with a copy of the disk, database or a backup | Addresses, times, sizes, ciphertext | Keys are wrapped for passkey-derived keys or for link keys the server never had |
| A curious operator | The same, live | The same |
| Someone who reads the network or the mail relay's logs | Notices without keys or file names | TLS; links with keys are never mailed by the server |
| Someone who records traffic now to decrypt it with a quantum computer later | Ciphertext | X-Wing stays safe while either ML-KEM-768 or X25519 holds. TLS itself depends on your proxy |
| Someone who changes stored files | A failed download | Every chunk is authenticated, numbered and marked first to last; keys are bound to the delivery and the file number |
| A server that answers with its own key instead of the recipient's | Nothing | The sender's client accepts a key only with the enrollment tag or a remembered fingerprint |
| A server that adds an audit key of its own | Nothing, if the sender refuses | New audit keys are shown with a number and must be accepted before anything is sent |
| Someone who guesses a passphrase online | 10 tries per 15 minutes and link | The link key is needed as well, so guessing without the link is hopeless |
| Another organization on the same server | Nothing | Every query names the organization; a test calls every route with foreign ids |
| Someone who steals a session cookie | Can send, revoke deliveries, and see records | Cannot open anything: that needs the passkey. Changes to members, keys, mail and the server need a passkey prompt within 5 minutes |
| Mail scanners that open links | Nothing changes | Opening a page never counts, sends a code or registers anyone |

## What is not protected

- **An operator who changes the web client.** The program arrives from the server on each visit. A changed one can send keys away. This is true of every web application that encrypts in the browser. Host it yourself, compare the delivered files with a release (`fumibako verify-assets`), or use the command line client, whose program does not come from the server. A server could still give different files to different visitors.
- **A recipient's mailbox.** Whoever reads the first link and the code before the recipient can take the first delivery and register in their place. The sender then sees a registration that the recipient does not know about. Send the first link another way when it matters.
- **Browser history.** An opened link stays in the recipient's history with its key, and some browsers copy the history to other devices. Set an expiry date, a passphrase or a limit on openings. “Open in Gmail” and “Open in Outlook” put a link that carries a key into the sender's history and into the address sent to that service. Copy the message instead to avoid this.
- **Devices.** Malware on the sender's or recipient's device sees what they see. A saved file can be passed on, and revoking does not delete it.
- **Temporary copies.** While saving, decrypted files are kept in the browser's private storage for this site and removed on a later visit, after an hour. In a private window without that storage they stay in memory.
- **Who sent it.** Recipients see a name the server reports. Fumibako shows that a file is unchanged since it was encrypted, not a signature of the person.
- **Metadata.** The server sees the organization, member, recipient addresses, notes on links, times, sizes, the number of files, and who opened what and when. The mail relay sees addresses, times and notices.
- **Malware.** The server cannot scan what it cannot read. The recipient's browser checks each file before saving it, without sending anything about it, and asks first if it looks like malware. It misses much: about half of new Windows malware. The scanner's model is requested for every file, so that the request does not tell the server which ones are programs. The command line client does not check.
- **Lost passkeys.** The keys come from the passkey. Without it, earlier files are gone.
- **Older fingerprints.** A server can return an old copy of a sender's remembered fingerprints. The sender then falls back to checking the tag again or sending a new link.

## Audit keys

Audit keys weaken end-to-end encryption on purpose, for organizations that must be able to look later. They are off by default. An owner creates one with a passkey; up to three may exist. They open only deliveries sent after they were created, both senders and recipients are told, and each opening is recorded. Removing a key makes it useless, including for older deliveries, because the server deletes the keys that were wrapped for it (older backups of the server still have them).

## Secrets the server does have

The relay password, the DKIM private key and the OpenID Connect client secret are encrypted with the key in `MASTER_KEY_FILE`. Keep that file out of the backups of `/data`. Sessions, tokens, invitations and codes are stored as SHA-256 hashes.

## Libraries

The cryptography comes from [noble](https://paulmillr.com/noble/). Its ciphers, hashes and curves have been audited in the past; `@noble/post-quantum` has not. Fumibako itself has not been audited. JavaScript cannot promise constant-time execution or erase keys from memory reliably.
