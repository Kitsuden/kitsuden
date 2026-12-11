# @kitsuden/kon-sdk

What a Kitsuden kon builds on: errors, policies and gates, operations (REST + OpenAPI +
MCP from one declaration), RLS transactions, the repository, the queue, links between
entities, live state and mail.

```bash
bun add @kitsuden/kon-sdk
```

```ts
import { AppError, defineKonSdk, defineOperation, definePolicy, repo } from "@kitsuden/kon-sdk";
import { z } from "@kitsuden/kon-sdk/zod";
```

## The values come from the server

This package holds no implementation. A kon runs inside a Kitsuden server, and the
server registers its own engine on `globalThis[Symbol.for("kitsuden.kon-sdk.host")]`
before it imports any kon. Every name exported here is read from there, so a kon gets
the server's classes and functions:

- an error a kon throws is `instanceof AppError` in the server, and becomes the right
  HTTP status;
- `queue.handle()` registers in the queue the server's worker runs;
- `asSystem()` and `withSavepoint()` see the RLS transaction of the request.

Two copies of this package in one project still share one engine.

Importing `@kitsuden/kon-sdk` outside a server throws
`@kitsuden/kon-sdk: no Kitsuden host is registered in this process`. A name an older
server does not provide becomes a function that throws when called, naming the name.

`@kitsuden/kon-sdk/zod` never needs a host: inside a server it is the server's Zod,
elsewhere the `zod` installed next to this package. Use it in schema files and in pure
logic that tests load on their own.

## Tests of a kon

Register a host before importing the kon. With the Kitsuden repository linked:

```ts
import * as engine from "@kitsuden/engine";
import { registerKonSdkHost } from "@kitsuden/engine/kon-sdk-host";

registerKonSdkHost({ ...engine }, "test");
const kon = await import("../index");
```

## Types

`index.d.ts` is self-contained: the declarations of the engine are bundled into it,
and it imports only `drizzle-orm`, `hono` and `zod` (optional peer dependencies; a kon
that uses them has them). The build checks that it names no path of the Kitsuden
repository.

## Versions

Released in lockstep with Kitsuden. The names exported here are the stable surface for
kons: adding one is backwards compatible; removing or changing one is a breaking change.
