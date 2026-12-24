# How Fumibako works

Fumibako encrypts files in the sender's browser and decrypts them in the recipient's. The server stores ciphertext and never has the keys to open it. This page explains what happens where, what is protected and what is not.

![Files are encrypted in the sender's browser, the server stores only ciphertext, and the recipient's browser decrypts them](images/flow.svg)

## Two ways to deliver

| | Create a link | Deliver to specific people |
| :-- | :-- | :-- |
| Who can open it | Anyone who has the link | Only the owner of the address |
| What the recipient needs | Nothing: no passkey, no sign-in | A passkey, and a code by mail the first time |
| How the key travels | In the link, after `#` | Wrapped for the recipient's public key |
| Limits you can set | Expiry, number of openings, passphrase | Expiry |
| If the link is passed on | It opens there too | From the second delivery on, notices carry no key and do not open elsewhere |
| Mail set up on the server | Not needed | Needed |

Use a link when it should be quick, and specific people when it matters who opens the files. If you add a passphrase and tell it another way, for example by phone, a leaked link alone opens nothing.

The first delivery to a person uses a registration link that does contain a key. Someone who sees both this link and the code before the recipient has registered can take the recipient's place.

After that, the passkey decides who can open files, not the mailbox: reading the recipient's mail is no longer enough. A passkey is registered for one address only, so a second address needs a passkey of its own.

## Why senders need a passkey

- **The sender's keys come from it.** They are used to show a link again or to add a recipient later. They are not stored on the server.
- **The organization knows who sent what, and misuse is harder.** This is not a place where anyone can leave files anonymously.

You do not need the passkey for every delivery. A session lasts until 8 hours without use, and 7 days at most. Important changes, such as those to members, ask for it again if the last check was more than 5 minutes ago. Scripts use an API token instead, which can only send.

## From sending to receiving

1. The browser makes a new **package key** for this delivery: 32 random bytes.
2. It encrypts the files in chunks of 1 MiB and uploads them in parts of 8 MiB. Only a part that fails is sent again.
3. File names and the message are encrypted too. The server sees only encrypted sizes.
4. The package key is **wrapped**, that is encrypted with another key, once for each target, and stored on the server.
5. The recipient proves the right to open it with the link key or a passkey, and gets the wrapped key and a ticket that is valid for 4 hours.
6. The browser unwraps the package key and decrypts the files as they arrive. Only a file that was checked to its end is saved.

## The keys

| Key | How it is made | Where it is |
| :-- | :-- | :-- |
| Package key | Random, for each delivery | Only in the browsers of sender and recipient |
| File and manifest keys | Derived from the package key with HKDF | In the browser while in use |
| Link key | Random, for each link | After `#` in the link. Browsers do not send this part to the server |
| Personal key | Derived from the output of the passkey's PRF extension | In the browser while in use. Stored nowhere |
| Personal public key | Calculated from the personal key | Server |
| Server key | Provided by the operator | Server. It protects things like the relay password and has nothing to do with files |

The **PRF extension** gives a passkey a fixed input and returns a secret value that only this passkey can produce. The same passkey always gives the same key, so no key has to be stored. The price is that a lost passkey means losing access to files received earlier.

## The cryptography

| Purpose | Method | Why |
| :-- | :-- | :-- |
| Encrypting files and manifests | XChaCha20-Poly1305 | Detects changes as well. Its 24-byte nonce can be chosen at random without risk of repeating |
| Wrapping for a public key | X-Wing (ML-KEM-768 combined with X25519) | Prepares for quantum computers. If one of the two is broken, the other still protects |
| Turning a passphrase into a key | Argon2id (64 MiB, 3 passes) | Makes guessing cost time and memory |
| Deriving keys | HKDF-SHA-256 | A separate key for each purpose |
| Proof of registration | HMAC-SHA-256 | Only someone with the link key can make it |

The calculations are done by [noble](https://paulmillr.com/noble/). The byte-level definition is in [File format](FORMAT.md).

## Changed files and swapped keys

- **Changed files.** Each 1 MiB chunk is encrypted together with its position and a mark for the last one. Changing, reordering or cutting off chunks, or swapping files, makes decryption fail.
- **A swapped recipient key.** A server that hands out a public key of its own could read the files. So when a recipient registers, their browser adds a proof to the public key, made with the link key. The server does not know the link key and cannot make this proof. The sender's browser checks it before the next delivery and remembers the fingerprint of the key.

## What the server can see

| Visible | Not visible |
| :-- | :-- |
| Names and addresses of the organization and its members | File contents |
| Addresses of recipients, notes on links | File names and types |
| Times of sending and opening, expiry | Messages |
| Encrypted sizes, number of files | Package keys, link keys, passphrases, passkey secrets |

The mail relay sees addresses, times and the text of notices. Notices contain neither keys nor file names.

## Expiry, revoking, deleting

- Deliveries expire after 1 to 30 days. From the moment one expires or is revoked, it cannot be opened. A cleanup every 10 minutes deletes the ciphertext and the wrapped keys.
- Records of sending and opening are deleted after 365 days.
- Revoking does not delete a file that someone has already saved.

## Audit keys

For organizations that must be able to check contents later, there are audit keys. They are off by default. Once one exists, auditors can open deliveries sent from then on. Senders and recipients are told, and each opening is recorded.

## What is not protected

The most important limit is that **the program arrives from the server**. Someone who controls the server and changes the program could steal keys. This is true of every service that encrypts in the browser. You can reduce the risk by running the server yourself, by comparing the program with the checksums of a release, or by using the command line client.

Fumibako has not been audited by an outside party. See the [threat model](THREAT_MODEL.md).

## Why it is built this way

- **Keys come from passkeys.** Keys from passwords bring back weak and reused passwords. Keys stored in the browser are lost with the device. Keys kept on the server can be used by the server.
- **The sender mails the first link.** If the server sent it, the server and the mail relay would see the key.
- **One process and SQLite.** The less there is to run, the easier it is to install and protect. The server is compiled to machine code, and the container has no shell.

## Limits

| | |
| :-- | :-- |
| One delivery | 1 GB in total, 200 files |
| Recipients at a time | 20 |
| Expiry | 1 to 30 days (7 at first) |
| Failed attempts to open | 10 in 15 minutes for each link |
| Code by mail | Valid for 10 minutes, 5 tries |

## More detail

- [Threat model](THREAT_MODEL.md): who we defend against, and what we cannot
- [File format](FORMAT.md): ciphertext and keys, byte by byte
- [Architecture](ARCHITECTURE.md): the parts, and the rules the code keeps
