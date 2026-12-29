# Family data: rationale

## Keys

The first draft keyed everything by text: random IDs for families, profiles and devices, and a domain or a URL's hash for sites and pages. Every row of history repeated several of them, and an empty string stood for "all" in the keys of totals and limits, where no foreign key could check it.

Random IDs earn their size when two computers create rows that later meet. Here only the server creates a family, a profile or a device: a computer that has joined never makes a profile, and one that has not joined is alone. What computers do create offline is events, so an event carries random bytes, and each copy numbers the sites and pages it finds there for itself.

## Profiles and devices

`player.id` used to need the family's ID, so a new family had to take the ID its first computer had made for itself, and a computer joining an existing family changed all its players' IDs and moved its `shared` entries. A random `player_key` on the profile and on the app gives the same promises to a page, and joining moves nothing.

A QR code carries the token's hash and not the pairing's number, because approving a pairing adds that computer to the approver's family: anyone counting through numbers could take a stranger's computer. The hash is safe to photograph: only the computer has the token behind it, so no secret is ever sent back and a repeated request makes no second device. The short code depends on a secret of the server's, so nobody can search offline for a token whose code matches another screen's.

A profile's `browsing` row outlives it so that browsing data still on disk, after a crash or while a pane has it open, is not forgotten.
