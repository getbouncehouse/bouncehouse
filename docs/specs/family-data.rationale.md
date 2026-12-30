# Family data: rationale

## Adults and new profiles

Opening an adult's profile takes no digits, and joining a computer does. A request to open comes from a computer already in the family, so a stranger can't make one; a request to join comes from any computer in the world, and approving a stranger's would give it the family.

## Families

The first draft keyed everything by text: random IDs for families, profiles and devices, and a domain or a URL's hash for sites and pages. Every row of history repeated several of them, and an empty string stood for "all" in the keys of totals and limits, where no foreign key could check it.

Random IDs earn their size when two computers create rows that later meet. Here only the server creates a family, a profile or a device: a computer that has joined never makes a profile, and one that has not joined is alone. What computers do create offline is events, so an event carries random bytes, and each copy numbers the sites and pages it finds there for itself. A profile on a computer keeps the number it had before joining: renumbering it to the family's meant rewriting every row that names it, around collisions.

## Joining a computer

A QR code carries the token's hash and not the pairing's number, because approving a pairing adds that computer to the approver's family: anyone counting through numbers could take a stranger's computer. The hash is safe to photograph: only the computer has the token behind it, so no secret is ever sent back and a repeated request makes no second device.

The first draft showed one six-digit code on both screens and asked whether they matched, which a person can answer without looking. Typing two digits can't be skipped, and makes sure that nobody scanned the QR code first: the computer asks for the number on the phone that did, so an adult whose phone shows none, or another, can't finish by mistake in someone else's family. An adult sent a link to someone else's computer has nowhere to type them, and the sender has one guess in a hundred, each needing another press by the adult.

The family was once made when the digits were typed. An adult who then gave up was left in an empty family, and could accept no invitation.

## The computer's side

The first draft made every profile on a joining computer an adult's, since an adult may have signed in to something in any of them. Children then lost their saves, and each computer left another "Player 1" in the family. Matching asks the one person who knows. Copying saves alone to a child, and leaving the sign-ins behind, was drafted and dropped: a game that saves inside its website would seem to lose its progress.

A profile's `browsing` row outlives it so that browsing data still on disk, after a crash or while a pane has it open, is not forgotten.

`player.id` used to need the family's ID, so a new family had to take the ID its first computer had made for itself, and a computer joining an existing family changed all its players' IDs and moved its `shared` entries. A random `player_key` on the profile and on the app gives the same promises to a page, and joining moves nothing.
