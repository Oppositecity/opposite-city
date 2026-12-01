# Source for the bundled sign-in

`shared/oauth.js` and `spaces/app.js` are built from these files. Edit here, then rebuild:

```sh
cd scripts/oauth
npm i @atproto/oauth-client-browser@0.5.20 @atproto/lex@0.8.0 @atproto/lex-space@0.1.0 esbuild
npx esbuild oauth.js  --bundle --format=iife --minify --target=es2022 --outfile=../../shared/oauth.js
npx esbuild spaces.js --bundle --format=esm  --minify --target=es2022 --outfile=../../spaces/app.js
```

`SCOPE` in `oauth.js` must match `scope` in `oauth/client-metadata.json` exactly.
A page that writes a new record type needs its collection added to both.
