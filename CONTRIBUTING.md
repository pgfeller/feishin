# Contributing to Feishin

Thanks for your interest in contributing!

Check the existing [issues](https://github.com/jeffvli/feishin/issues).

## IMPORTANT

For feature contributions that do not have an existing feature request, please open an issue, discussion, or ask [Feishin discord server](https://discord.gg/FVKpcMDy5f) **BEFORE** beginning to implement it to determine whether or not the feature would be acceptable for the app. Simply submitting a large feature with thousands of new or changed lines of code without asking if the feature is desired for the application will run the risk of instant closure.

Bug fixes are likely to be accepted without discussion.

## Development environment

Feishin is built and tested with Node.js `v23.11.0` and pnpm `11.5.2`. Newer versions of Node.js are also supported.

The repository pins Node.js and pnpm in `package.json`. Volta users must enable its experimental pnpm support by setting `VOLTA_FEATURE_PNPM=1` in their shell profile; after reloading the shell, Volta will use the pinned versions in this repository. Corepack users need a current Corepack release; older versions such as `0.23.0` cannot launch the pinned pnpm version.

Useful development commands include:

- `pnpm run dev` - Start the electron app development environment
- `pnpm run dev:watch` - Start the electron app development environment with main process autoreloading
- `pnpm run package:dev` - Quick unpacked production build
- `pnpm run build:remote` - Manually rebuild the remote app if you make changes

### VS Code Dev Container

The repository includes an isolated development container. It requires Docker and the VS Code Dev Containers extension. Open the repository and run **Dev Containers: Reopen in Container** from the Command Palette. On first creation, it installs dependencies from the lockfile.

The container pins Node.js `23.11.0` and pnpm `11.5.2`. Project dependencies and pnpm's package store each live in workspace-unique Docker-managed volumes rather than the host checkout. The package store is configured inside the container on first creation. Run `pnpm run typecheck`, `pnpm run lint`, `NODE_OPTIONS=--max-old-space-size=4096 pnpm run build:web`, or `pnpm run dev:remote` inside the container. The production web build needs the larger Node.js heap. The remote development server uses forwarded port `5173`.

The initial container does not provide desktop display/audio forwarding, MPV, or MPRIS integration. Use the host development setup to run and test those desktop-specific workflows.

## AI Disclosure

AI-generated code **is accepted** under the following conditions:

1. You are a professional or hobbyist developer using agentic coding as a tool rather than a crutch
2. You are manually reviewing the output code before submitting the pull-request
3. You are manually testing the functionality of your code before submitting the pull-request

Pull requests are **manually reviewed** by maintainers which means that submitting any form of slop wastes our precious time that could otherwise go towards fixing bugs or implementing new features.

When communicating with maintainers or other users in issues, discussions, or pull requests, DO NOT respond to others with solely AI generated text. I and other maintainers spend REAL and VALUABLE time maintaining this project, so communicating in your own words is the bare minimum that I ask of you.

## Pull requests

Please include:

- A clear description of the change in your own words
- Screenshots or recordings for UI changes if applicable

## Translations

Translations are managed through [Weblate](https://hosted.weblate.org/projects/feishin/). You only need to include translation strings for the `en.json` file. Do not manually update the other language files as these are handled directly by volunteer translators.
