# Version B — single-file build

`index.html` in this folder is the complete Tungsten X-Ray app in one HTML file.
It has no external requests and runs from `file://`, offline, or any static host.

Regenerate it from the repository root:

```bash
node scripts/build-single.mjs
```

The source of truth is `version-a/`. Do not edit `version-b/index.html` by hand.
