# OpenKey Studio

[OpenKey](https://openkey.site)’s desktop workspace for coding with the OpenCode engine. Pick a project, choose a model from your account and review proposed changes alongside the editor, terminal and Git diff.

[Get started](apps/studio/README.md#start-a-chat) · [Build for Mac](apps/studio/README.md#development) · [Editor guide](apps/studio/IDE-FEATURES.md) · [OpenCode documentation](README.opencode.md)

![OpenKey Studio on macOS](apps/studio/docs/home.png)

## Run locally

Use macOS with Xcode Command Line Tools, Node.js 22.12 or newer, npm and Bun 1.4.4.

```sh
bun install --filter '@opencode/cli' --frozen-lockfile --ignore-scripts
npm --prefix apps/studio ci
npm --prefix apps/studio run build:engine
npm run dev:desktop
```

Run `npm run build:studio` to package the app in `apps/studio/out`. The desktop app bundles the CLI built from this checkout. The upstream Rune desktop remains available with `bun run dev:rune`.

## Connect OpenKey

Choose **Sign in to OpenKey** and complete sign-in on openkey.site. Allow the browser to reopen Studio. Eligible active prepaid models appear in the composer. Browse the [marketplace](apps/studio/docs/marketplace.png) to compare prices or open [Plugins](apps/studio/docs/plugins.png) to connect an app.

[Studio](apps/studio) is developed independently by OpenKey. The [upstream OpenCode project](README.opencode.md) and its [license](LICENSE) are included here.
