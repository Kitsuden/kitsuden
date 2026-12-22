# Content releases

A release groups changes of several kons and publishes them together, at one time, or reverts
them together. For a game site: the new patch of the game, its patch notes, the updated tier list
and the guide pages that go with it go live in the same instant, or none of them do.

Operations: `/api/releases` (`kon-releases` in the SDK), for admins and editors. Publishing and
reverting are sensitive: an agent needs a person's approval for them.

## Lifecycle

| Status       | What it means                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------- |
| `draft`      | Being put together. Changes can be added and removed.                                             |
| `scheduled`  | Has a `scheduledAt`: the minute tick publishes it then (one replica per tick).                    |
| `publishing` | Being applied right now.                                                                          |
| `published`  | Every change was applied.                                                                         |
| `failed`     | Publishing stopped at `failedItemId` with `error`. Nothing was applied. Fix it and publish again. |
| `reverting`  | Being undone right now.                                                                           |
| `reverted`   | Every change was put back as it was before.                                                       |

Publishing runs every change in **one database transaction**, in order. One change that fails
leaves nothing of the others. A change whose kon is not loaded (disabled since it was added) fails
the release before anything is applied. Reverting runs the same way, newest change first, from the
snapshot each change recorded when it was applied.

What already left the database (an email to subscribers, a webhook) cannot be recalled by a
revert. Kons do that work after commit, once the release is published.

`game` and `patch` label the patch a release ships with (`genshin`, `5.3`); `site` is the site's key
as the sites kon names it. They are plain text: the core does not know which kon owns sites or
games.

## What a release can carry

`GET /api/releases/kinds` lists what the loaded kons accept, as `<kon>:<kind>` with its actions.
The core's own: `blocks:page` (`publish`, `unpublish`), a page-builder page.

A change is added with `POST /api/releases/:id/items`:

```json
{ "kind": "blocks:page", "ref": "<page id>", "action": "publish" }
```

The kon checks it at once: a row that does not exist is refused. A row is in a release once.

## A kon's kinds

A kon registers its kinds from its context:

```ts
ctx.releases?.kind({
  kind: "patch", // the release names it `games:patch`, from the kon's id
  label: "Game patch",
  actions: ["set-patch"],
  describe: async ({ ref }) => ((await gameBySlug(ref)) ? { title: `Patch of ${ref}` } : null),
  // Write ONLY through `tx`: it is the release's transaction.
  apply: async (item, { tx }) => {
    const before = await currentPatch(tx, item.ref);
    await setPatch(tx, item.ref, String(item.payload.version));
    return { patch: before }; // the snapshot revert receives
  },
  revert: async (item, snapshot, { tx }) => setPatch(tx, item.ref, snapshot.patch),
  // After commit, once per change: cache purge, events, emails.
  afterPublish: async (item) => announcePatch(item.ref),
});
```

`ctx.releases` is optional: an older host leaves it undefined, and the kon simply offers no kinds.
Events: `release:published` (`id`, `name`, `site`, `game`, `patch`, `items`) and `release:reverted`.
