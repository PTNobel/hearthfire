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

## Open port candidates

- **Debilities.** Upstream [combines advantage with debility disadvantage](https://github.com/gvorbeck/dice-jar/blob/9ffd40de5bea9213c821c4e6e004f480cb651ad7/apps/stonetop/src/lib/rollDice.ts#L14-L20) to produce a normal roll. In the fork, a debility preselects disadvantage, but clicking Advantage overrides it and keeps the highest two dice.
- **Ranger roll detection.** *Beast of Legend* says the companion can “roll +2 instead of +1.” The fork interprets the 2 as a resource and offers a roll button. Upstream recognizes the explicit `roll +0` used by *Loyal to the End* without mistaking other numeric bonuses for rolls. [Upstream parser](https://github.com/gvorbeck/dice-jar/blob/9ffd40de5bea9213c821c4e6e004f480cb651ad7/apps/stonetop/src/lib/parseMoveRoll.ts)
- **Backup validation.** Reject malformed character and roll entries before offering to restore, and identify the offending entry. The fork’s preview counts only entries its reader recognizes, even though it restores the raw payload. Preserve numeric levels from older backups too. The fork reads a character-level value of `"6"` as level 1 when the sheet has no separate level override. [Upstream regression tests](https://github.com/gvorbeck/dice-jar/blob/9ffd40de5bea9213c821c4e6e004f480cb651ad7/apps/stonetop/src/lib/__tests__/gameBackup.test.ts#L334-L341)
- **Keyboard navigation and accessibility tests.** Focus the new page’s main content after in-app navigation. Adapt upstream’s light- and dark-mode axe scans to the fork’s private-session routes. [Upstream browser tests](https://github.com/gvorbeck/dice-jar/blob/9ffd40de5bea9213c821c4e6e004f480cb651ad7/apps/stonetop/e2e/a11y.spec.ts)
- **Recovery after deployment.** An open tab can request a lazy-loaded file retired by a deploy. Upstream reloads with a cooldown. In this fork, preserve any outstanding local edits before reloading. [Upstream recovery handler](https://github.com/gvorbeck/dice-jar/blob/9ffd40de5bea9213c821c4e6e004f480cb651ad7/packages/stale-build/index.ts)
- **Saved move IDs.** Upstream tests the IDs stored on character sheets against a snapshot and verifies every prerequisite and forced background move refers to an existing ID. This catches edits that would disconnect a saved selection. [Upstream tests](https://github.com/gvorbeck/dice-jar/blob/9ffd40de5bea9213c821c4e6e004f480cb651ad7/apps/stonetop/src/rules/moves/ids.test.ts)

Smaller differences at this checkpoint include the missing Book 1 p. 508 citation for *Seasons Change*, a message for slow game loads, distinct tab titles for load errors and missing games, and upstream input limits of 100 characters for names and 500 for dice notation.

## Repository and deployment differences

- The bug-report banner and save-error message still point to the archived `gvorbeck/hearthfire` issue tracker. Give players a working destination for fork-specific reports.
- The [fork license](LICENSE) says CC BY-SA 4.0. The upstream monorepo has an [MIT code license](https://github.com/gvorbeck/dice-jar/blob/9ffd40de5bea9213c821c4e6e004f480cb651ad7/LICENSE) and a [Stonetop-specific notice](https://github.com/gvorbeck/dice-jar/blob/9ffd40de5bea9213c821c4e6e004f480cb651ad7/apps/stonetop/NOTICE) covering game content and artwork.
- Upstream has optional Firebase App Check, a billing shutoff function, and site-wide announcements. These are deployment choices for the operator. [Upstream deployment notes](https://github.com/gvorbeck/dice-jar/blob/9ffd40de5bea9213c821c4e6e004f480cb651ad7/apps/stonetop/README.md)

## Other upstream changes

| Area | Upstream change and relevance to the fork |
| --- | --- |
| TypeScript and CI | Upstream enables stricter checks and runs Knip and coverage thresholds. At fork commit `dcc0c7f`, `noImplicitReturns` passes on its own. Adding `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, and `noPropertyAccessFromIndexSignature` together produces 1,766 compiler diagnostics. |
| Tooltips and styling | React Aria handles tooltip triggers and positioning, including tooltips on tabs. Upstream also consolidated styles into shared CSS tokens and classes. The fork uses its own tooltip implementation and CSS Modules. |
| Backup comparison | The read-only [comparison script](https://github.com/gvorbeck/dice-jar/blob/9ffd40de5bea9213c821c4e6e004f480cb651ad7/apps/stonetop/scripts/compare-backups.ts) reports games added, removed, or changed between two administrative backups. It can be useful for checking a restore. |
| Hosting | Upstream sends `X-Robots-Tag: noindex` on `/game/**` and includes a static 404 page and an Apple touch icon. The fork’s share metadata and sitemap still point at the upstream hostname. |
| Development tools | Upstream configures a Stonetop rules MCP server for coding sessions. It expects a built server in a sibling checkout. |

For the next review, [compare the checkpoint with upstream `dev`](https://github.com/gvorbeck/dice-jar/compare/9ffd40de5bea9213c821c4e6e004f480cb651ad7...dev), including changes to shared packages used by Stonetop. Advance the checkpoint and comparison link after review. Record ports in their PRs and update this table when an intentional difference changes.
