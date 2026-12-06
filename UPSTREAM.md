# Upstream differences

Last reviewed on 2026-12-06 through [`gvorbeck/dice-jar@9ffd40d`](https://github.com/gvorbeck/dice-jar/commit/9ffd40de5bea9213c821c4e6e004f480cb651ad7) on `dev`. Hearthfire lives in [`apps/stonetop`](https://github.com/gvorbeck/dice-jar/tree/9ffd40de5bea9213c821c4e6e004f480cb651ad7/apps/stonetop) upstream. This fork builds and deploys it as a standalone app.

## Intentional differences

| Area | Fork behavior and reason |
| --- | --- |
| Session access | Firestore accepts one configured session ID. The browser remembers it across tabs and keeps it out of URLs so sharing a playbook link does not grant access. |
| Firestore layout | The fork keeps characters and rolls in the game document and commits each queued edit together with its sync receipt. Upstream stores characters and rolls in subcollections. Our backup size limit applies to the whole game. |
| Offline edits | IndexedDB preserves pending edits across restarts. Independent changes merge, and players can resolve competing edits to the same field without losing either version. |
| Burn Brightly | The XP spend and the bonus to the original shared roll commit in one transaction so a failed write cannot apply just half the move. |
| Crew, followers, and relationships | Crew members and followers can share a Steading NPC record so names and traits stay in sync. A relationship appears on both endpoint cards from a single stored link. The map shows details on hover or keyboard focus. |
| Inventory | The shared inventory page lets the party plan gear across characters, followers, and Crew using the same records as their sheets. |
| Sheet calculations | Pack Horse raises each load limit by one. Marked arcana consequences adjust the displayed maximum HP so players can see the limit while editing current HP. |
| Move search | The GM can find a move by a phrase in its description or checklist, even when they forget its name. |
| Moves and rolls | Each browser remembers the “Selected only” filter per character. Inline rolls show the total. The dice tray shows the party’s rolls and outcome bands so players can follow them from their current sheet. |
| Shared map | An optional Miro board link in the game header gives the group access to its map from any playbook. |

## Repository and deployment differences

- Issues are disabled on this fork. The site-wide bug-report banner is disabled, the save-error message directs players to their GM, and the footer links to the fork’s source.
- The [fork license](LICENSE) says CC BY-SA 4.0. The upstream monorepo has an [MIT code license](https://github.com/gvorbeck/dice-jar/blob/9ffd40de5bea9213c821c4e6e004f480cb651ad7/LICENSE) and a [Stonetop-specific notice](https://github.com/gvorbeck/dice-jar/blob/9ffd40de5bea9213c821c4e6e004f480cb651ad7/apps/stonetop/NOTICE) covering game content and artwork.
- Upstream has optional Firebase App Check, a billing shutoff function, and site-wide announcements. These are deployment choices for the operator. [Upstream deployment notes](https://github.com/gvorbeck/dice-jar/blob/9ffd40de5bea9213c821c4e6e004f480cb651ad7/apps/stonetop/README.md)

## Other upstream changes

| Area | Upstream change and relevance to the fork |
| --- | --- |
| TypeScript and CI | Upstream enables stricter checks and runs Knip and coverage thresholds. The fork also enables `noImplicitReturns`. At fork commit `dcc0c7f` the remaining flags were checked together. `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, and `noPropertyAccessFromIndexSignature` produced 1,766 diagnostics. |
| Tooltips and styling | React Aria handles tooltip triggers and positioning, including tooltips on tabs. Upstream also consolidated styles into shared CSS tokens and classes. The fork uses its own tooltip implementation and CSS Modules. |
| Hosting | Upstream sends `X-Robots-Tag: noindex` on `/game/**` and includes a static 404 page and an Apple touch icon. The fork’s share metadata and sitemap still point at the upstream hostname. |
| Development tools | Upstream configures a Stonetop rules MCP server for coding sessions. It expects a built server in a sibling checkout. |

For the next review, [compare the checkpoint with upstream `dev`](https://github.com/gvorbeck/dice-jar/compare/9ffd40de5bea9213c821c4e6e004f480cb651ad7...dev), including changes to shared packages used by Stonetop. Advance the checkpoint and comparison link after review. Record ports in their PRs and update this table when an intentional difference changes.
