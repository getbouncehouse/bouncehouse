# Family data: rationale

## Adults and new people

Opening an adult's profile takes no digits, and joining a computer does. A request to open comes from a computer already in the family, so a stranger can't make one; a request to join comes from any computer in the world, and approving a stranger's would give it the family.

## Families

The first draft keyed everything by text: random IDs for families, people and devices, and a domain or a URL's hash for sites and pages. Every row of history repeated several of them, and an empty string stood for "all" in the keys of totals and limits, where no foreign key could check it.

Random IDs earn their size when two computers create rows that later meet. Here only the server creates a family, a person or a device: a computer that has joined never adds a person, and one that has not joined is alone. What computers do create offline is visits, and a computer's own number for one, beside the computer's, already tells those apart. A person on a computer keeps the number they had before joining: renumbering them to the family's meant rewriting every row that names them, around collisions.

People and profiles were both called profiles at first, on the server too, which has never had one: it knows people, and each computer keeps their browsers.

## Joining a computer

A QR code carries the token's hash and not the pairing's number, because approving a pairing adds that computer to the approver's family: anyone counting through numbers could take a stranger's computer. The hash is safe to photograph: only the computer has the token behind it, so no secret is ever sent back and a repeated request makes no second device.

The first draft showed one six-digit code on both screens and asked whether they matched, which a person can answer without looking. Typing two digits can't be skipped, and makes sure that nobody scanned the QR code first: the computer asks for the number on the phone that did, so an adult whose phone shows none, or another, can't finish by mistake in someone else's family. An adult sent a link to someone else's computer has nowhere to type them, and the sender has one guess in a hundred, each needing another press by the adult.

The family was once made when the digits were typed. An adult who then gave up was left in an empty family, and could accept no invitation.

## Matching the profiles

The first draft made every profile on a joining computer an adult's, since an adult may have signed in to something in any of them. Children then lost their saves, and each computer left another "Player 1" in the family. Matching asks the one person who knows. Copying saves alone to a child, and leaving the sign-ins behind, was drafted and dropped: a game that saves inside its website would seem to lose its progress.

## Syncing people

A `profile` row outlives its person so that a profile still on disk, after a crash or while a pane has it open, is not forgotten. Measured on macOS 27.3, 2026-12: WebKit refused to erase a removed child's data right after their pane closed, and did it a minute later.

## History

The first draft recorded events, numbered by the family's Durable Object, and built tables from them with one Rust implementation in the app and, as WebAssembly, in the Worker. An event log merges the changes of several writers, and a visit has one. Dropping it removed event types, snapshots and the shared build. What is lost is a record of who changed a rule, and when.

That draft also kept six tables of totals. Sums over visits are fast enough: measured in SQLite on Windows 11, 2026-12, with made-up visits of four children, 200 a day each for 13 months (317,000 visits, 68 MB), one child's week by site took about 3 ms, a year by site 100 ms, and the latest 100 pages of their busiest site 15 ms. It has not been measured on Cloudflare.

The key was first a child, a start time and a computer. A child in two panes breaks it: when the day ends, or one button wakes both panes, two visits start in the same millisecond.

## Time

A day was first the computer's local date, stored with each visit. Two computers could then disagree about today, and a shared limit would have no one day to count. Anyone may change the time zone of a Windows computer by default, while changing its clock takes an administrator, so a child could have begun a new day from the taskbar.

A day stored by one time zone for the family was next. After a move from California to New York, a visit at 9:30 on Friday evening would show as 12:30 on Saturday morning and still count toward Friday. One current time zone and no stored day agrees with itself, but loses that it was an evening, which is what a family who travels wants to see. A list of time zones can keep it, and lets a change that an adult forgot be put right later. The list is stored from the start, with one row, so that adding the rest changes no table.

Measuring from the server's time means that changing the computer's clock changes nothing. Rust's `Instant` may stop while a computer sleeps, and does on macOS. Moments measured with it on a laptop closed at night and opened with no internet would still be last night's, and would stay so. Microsoft documents that `GetTickCount64` counts sleep and hibernation, and Apple's `mach_time.h` that `mach_continuous_time` advances during sleep. Measured on Windows 11, 2026-12: after 4.8 days awake, `GetTickCount64`, `QueryUnbiasedInterruptTime` and `QueryPerformanceCounter` agreed to within 40 ms. What each does across a sleep has been measured on neither system.

Lengths come from a second timer, one that stops in sleep. `Instant` is not it: on Windows it reads `QueryPerformanceCounter`, which Microsoft documents as counting sleep.

## Who can read it

The key was first to be in Postgres, apart from the history. A thief would then need one more database, but every upload would read Postgres, which syncing does not, and deleting a family would have two places to clear. The Worker's secret, which is in neither database, is what protects the key in both.

Domains were first left readable, so that the server could name sites in an email after giving up the key. The list of sites is the most revealing part of a child's history, and sealing it costs little: a family has hundreds of sites against tens of thousands of pages, and totals group by number. The price is that after the move an email can count sites but not name them, and that only the family's devices can apply a new exception to old pages.

## Places

The first draft named a site and a path, which could not tell `kids.youtube.com` from the rest of its site. Patterns with wildcards were considered. An adult does not write one, a slip in one allows too much without anyone seeing it, and which of two is narrower has no clear answer. They would not cover the case that most needs them either: the address of a video does not say whose channel it is on. They can be added later as another kind of place.

## Blocked pages

Seen on Windows 11, WebView2, 2027-01, in the app with pages on made-up hosts: `NavigationStarting` came for a typed address, a link, `location.replace`, each step of a redirect, and going back, and not for a frame inside a page, whether it opened with the page or moved later. `SourceChanged` came for `history.pushState`. `window.open` gave the page nothing, as wry refuses every new window the app has no handler for.

On a Mac wry passes the app's navigation handler every frame's address with nothing to tell them apart, from reading wry 0.58's source, so cancelling there would stop games inside a page. A WKWebView's own `URL` is the pane's alone. That it changes in time for each way to go, a redirect above all, has not been tried on a Mac.

## Asks

An email first never named the site. The adult then had to open the page to learn whether it mattered, so it names the site. The page's address stays out: it can hold a search or a private document, and an email outlives the ask, which is deleted after 7 days. The site comes with the ask, before it is sealed, so nothing sealed is read for it. A family that holds its own key would have its computer send the site for the email.

A yes first went to the activity the child was in, for everyone who had it, since a site often needs a second one to sign in. But a child in Poki who asks for a video would have got it "added to Poki". Any activity of the child's opens its places wherever they are, so a separate one works for both. One site can so have two tiles, one for a child and one for every child: joining them would allow a page to children the adult did not pick.

## When time runs out

Measured on Windows 11, WebView2, 2027-01, on a page with a running game loop, timers, an `AudioContext`, typed text and a playing video.

- **Freezing.** Hiding the webview and then `TrySuspend` stopped animation frames, timers and the `AudioContext`, and sent the page `freeze`. Uncovering sent `resume`, to the same document, with its text and counters as they were and the `AudioContext` running. The video kept its place and stayed paused. `TrySuspend` is a request the webview may turn down, so the page is muted as well. Silence itself was not heard: the computer had no sound device.
- **On a Mac** the page is hidden and its media suspended, and nothing freezes the page. Not yet tried on one.

## More time

Extra time was first to be minutes of play, added to a limit. A child may be past a limit when it is given, after a while with no internet, so that adding 30 minutes could still leave none. What was played before and after has to be told apart inside one visit, and a bedtime has no minutes to add to. Time by the clock has none of these, is the same on every computer, and is what an adult says: until half past five. The price is that a child who leaves the computer loses it.
