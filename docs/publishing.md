# Publishing to npm

Package name: `agent-revision-lab`. It was not on the public registry when this file was written. Version stays in `package.json`. The `npm` workflow runs on tags that start with `v` and publishes only when the repository secret `NPM_TOKEN` is set.

This checkout does not publish. There is no npm token in the repository, and the workflow exits without calling the registry when that secret is absent.

When you are ready:

1. Create an npm automation token for the package owner.
2. Add it as the Actions secret `NPM_TOKEN`. Do not commit the token.
3. Tag the release commit, for example `git tag v0.1.0-alpha.4 && git push origin v0.1.0-alpha.4`.
4. The workflow builds, tests, and runs `npm publish --access public`.

`npm publish --dry-run` prints the file list and does not upload. The published tarball contains `dist/src`, `README.md`, `LICENSE`, and `docs/roadmap.md`. Examples stay in the git repository.
