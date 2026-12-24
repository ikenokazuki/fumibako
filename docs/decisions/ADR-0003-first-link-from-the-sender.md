# ADR-0003: The sender mails the first link

**Status:** accepted

The first delivery to a person needs a secret that the server does not know; otherwise the server could register its own key for that person.

**Decision.** The secret is in the link, and the sender's client shows it to the sender, who mails it from their own account. The server mails only a code. The client proves with the link's secret that the new key belongs to the person who had the link; the sender's client checks this before the next delivery.

**Considered**

- *The server mails the link.* Simpler, but then the server and the relay see the key, and "end-to-end" would not be true.
- *Showing only a fingerprint to compare.* Hardly anyone compares fingerprints.

**Consequences.** One extra step for the sender, once for each new person. Someone who controls the recipient's mailbox at that moment can take their place, as with most mail-based registration.
