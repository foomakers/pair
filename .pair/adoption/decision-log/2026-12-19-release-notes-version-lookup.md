# Release notes version lookup

Release notes use the English website what's-new entry under the exact `v<major>.<minor>` heading. Patch and prerelease versions share that entry. A missing heading stops publication; no nearest-version fallback is allowed. This keeps GitHub and npm notes derived from one source.

Quickstart commands install the exact described version: stable releases use the pinned npm version; prereleases use their GitHub Release TGZ, because the default npm registry serves the stable channel.
