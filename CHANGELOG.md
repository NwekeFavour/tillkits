# Changelog

## 0.1.2 (2026-12-19)
- First correctly packaged release. Adds the `tillkits` command, so `npx tillkits doctor` works.
- Adds `LICENSE` (MIT), an `exports` map and a `files` list. The package now contains only compiled code, docs and the README (44 files, about 36 kB).
- Verified: `npx tillkits doctor` passes all checks against a live Bachs webhook route.

## 0.1.1 (2026-12-18)
- Deprecated: packaging error. It included source and test files and had no `tillkits` command.

## 0.1.0 (2026-12-18)
- Deprecated: packaging error, same as 0.1.1, plus an old tarball bundled inside.