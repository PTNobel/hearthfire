# Upstream differences

Last reviewed on 2026-12-06 through [`gvorbeck/dice-jar@9ffd40d`](https://github.com/gvorbeck/dice-jar/commit/9ffd40de5bea9213c821c4e6e004f480cb651ad7) on `dev`. Hearthfire lives in [`apps/stonetop`](https://github.com/gvorbeck/dice-jar/tree/9ffd40de5bea9213c821c4e6e004f480cb651ad7/apps/stonetop) upstream. This fork builds and deploys it as a standalone app.

## Intentional differences

| Area | Fork behavior and reason |
| --- | --- |
| Session access | Firestore accepts one configured session ID. The browser remembers it across tabs and keeps it out of URLs so sharing a playbook link does not grant access. |
| Offline edits | IndexedDB preserves pending edits across restarts. Independent changes merge, and players can resolve competing edits to the same field without losing either version. |
| Burn Brightly | The XP spend and the bonus to the original shared roll commit in one transaction so a failed write cannot apply just half the move. |
| Crew, followers, and relationships | Crew members and followers can share a Steading NPC record so names and traits stay in sync. The relationship map shows details on hover or keyboard focus. |
| Inventory | The shared inventory page lets the party plan gear across characters, followers, and Crew using the same records as their sheets. |
| Moves and rolls | Each browser remembers the “Selected only” filter per character. The dice tray shows the party’s rolls so players can follow them from their current sheet. |
| Shared map | An optional Miro board link in the game header gives the group access to its map from any playbook. |

For the next review, [compare the checkpoint with upstream `dev`](https://github.com/gvorbeck/dice-jar/compare/9ffd40de5bea9213c821c4e6e004f480cb651ad7...dev), including changes to shared packages used by Stonetop. Advance the checkpoint and comparison link after review. Record ports in their PRs and update this table when an intentional difference changes.
