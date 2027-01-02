# packages/grimoires — installed grimoires

Grimoires are not part of the Kitsuden core. A grimoire is a curated set of kons with a theme
(a shop, a world wiki, a tournament site), so it lives with the kons it names: in the
`grimoires/` folder of the [kitsuden-kons](https://github.com/Kitsuden/kitsuden-kons)
repository, or of any repository with the same layout.

A server finds them in, first match:

1. the folder `KITSUDEN_GRIMOIRES_DIR` names (a relative path is read from the project's root);
2. this folder, where an image or a checkout keeps the ones it installed.

```bash
# A checkout next to kitsuden-kons
KITSUDEN_GRIMOIRES_DIR=../kitsuden-kons/grimoires
KITSUDEN_ACTIVE_GRIMOIRE=grimoire-commerce
```

The production image copies every grimoire of its `kons` build context here
(`docker/install-kons.mjs`). `kitsuden init --template <id>` writes `KITSUDEN_GRIMOIRES_DIR`
into the project's `.env`. Copies in this folder are git-ignored.

With no grimoire anywhere the panel lists none and none can be activated: the server is the
core plus the kons installed in it, which is a complete installation.
