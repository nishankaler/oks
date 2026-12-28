Locate the installed CLI package from the app root:

```sh
bun -e 'const manifest = require.resolve("nitro-ui-cli/package.json"); console.log(manifest)'
```

Read `skills/nitro-ui-native-code/SKILL.md` alongside that `package.json` and follow it. The installed skill covers `nitro-ui module FeatureName`, Swift and Kotlin implementations, native view integration and validation, and upgrades with the SDK.
