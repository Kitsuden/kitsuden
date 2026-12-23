# Realtime channels in a kon

A kon pushes live updates to browsers through the core's WebSocket (`/api/realtime`). Dataset
channels (`table:<slug>`, `entry:<id>`) are authorized by the dataset's policy. A kon's own
channels are authorized by the kon.

```ts
// at startup: who may listen to kon:koe:<rest>
ctx.realtime.channels?.(async (rest, user) => {
  if (rest === "inbox") return isMember(user.id);
  const m = /^conversation:(.+)$/.exec(rest);
  if (m) return maySee(user, m[1]);
  return false;
});

// whenever something changes
ctx.realtime.broadcast("kon:koe:conversation:c1", { type: "message", messageId });
ctx.realtime.sendToUser(userId, { type: "assigned", conversationId: "c1" });
```

A browser subscribes with the usual frame:

```json
{ "type": "subscribe", "channel": "kon:koe:conversation:c1" }
```

## Names

```
kon:<kon id without "kon-">:<rest>        kon:koe:inbox      kon:koe:conversation:c1
```

`<rest>` is up to 200 characters of letters, digits and `_ . : -`. Anything else is refused before
any authorizer runs.

## What the host guarantees

|                          |                                                                                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Only the kon decides** | A `kon:` channel is denied until its kon registers an authorizer, admins included: nobody but the kon knows what it carries.                           |
| **Its own namespace**    | The context each kon receives is bound to its id: `ctx.realtime.channels` registers `kon:<its short id>:` and nothing else.                            |
| **Asked again**          | The authorizer runs on subscribe and again on every session sweep (every minute). Access the kon revokes stops within it.                              |
| **Fails closed**         | An authorizer that throws, or returns anything but `true`, denies.                                                                                     |
| **Anonymous sockets**    | The authorizer receives `id: null`. A kon may allow them (a visitor holding an unguessable key) or not.                                                |
| **Every replica**        | `broadcast` and `sendToUser` go through the bus (Valkey, or Postgres NOTIFY without it) and reach the sockets of every API process, each exactly once. |

## Presence rooms

A socket with a session can enter a presence room (`presence:join`) and is told who else is
there. Entering is authorized like a subscription:

- **A kon's room** (`kon:<short>:<rest>`): the kon's channel authorizer decides. Whoever may
  hear `kon:blog:lock:<post>` may enter the room of that name and see who else is editing.
- **Any other room** is for the team (admins and editors). A reader account never enters.
- Without a session nobody enters; the session is re-read first, and every sweep (every minute)
  takes a socket out of a room it may no longer be in (it receives `presence:left`).

Rooms are held by each API process: with several replicas, two people on different ones do not
see each other yet.

## Public feeds

A channel the authorizer allows to anyone is a public feed: a site listens to it without an
account and refetches what changed. Send addresses only, for content anyone may read. The page
builder's `kon:blocks:pages` is one: `page:changed` (`id`, `slug`, `previousSlug` when renamed)
for a public page that changed, `page:gone` for one that left the public site. A draft nobody
ever saw is not announced, its address included.

## Channels for someone without an account

A channel the authorizer allows to whoever names it (a web-chat visitor) is only as private as its
name. Never name it after a value the kon also stores where staff can read it: whoever once read it
could keep listening after losing access. Use `ctx.realtime.capability(material)`, 64 hex characters
keyed by this installation's secret and bound to the kon, and give the name only to whoever proves
the original secret:

```ts
// when the visitor presents their secret id
const channel = `kon:koe:visitor:${ctx.realtime.capability!(visitorHash)}`;
// broadcast on the same name; staff reading visitorHash cannot compute it
```

## Watching agents

A kon cannot hear the core's agent events on the server. Its admin view can: in the browser, with
the viewer's own session, it subscribes to the core channel `agents:activity` (runs, proposals,
blocked writes; ids and statuses only; admins and editors). See
[docs/agents/activity.md](../agents/activity.md).

## What to send

Small messages: ids and what changed, never content the client could not read over REST. The
client re-reads through your operations, which apply row-level security; a message that slipped
through after a revocation then carries nothing worth having.

`ctx.realtime.channels` is optional: a host without realtime, or a test, leaves it undefined. Say
so in the log and let the client fall back to polling.
