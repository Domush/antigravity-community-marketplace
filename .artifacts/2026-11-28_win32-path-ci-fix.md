# Plan: Fix Windows `node.exe` Path Resolution on POSIX CI Runners

**Date:** 2026-11-28  
**Topic:** `win32-path-ci-fix`

## Goal
Fix `resolveWindowsNodeExecutable` and `isNodeExecutablePath` in `server/lib/windows-process.mjs` (plus test fixtures in `tests/windows-process-and-diagnostics.test.mjs`) to use `path.win32` (`path.win32.basename`, `path.win32.join`, `path.win32.delimiter`) instead of host-OS `path`, so Windows process-resolution unit tests pass reliably on Linux (`ubuntu-latest`) CI as well as Windows.

## Steps
1. Update `server/lib/windows-process.mjs` to use `path.win32` (`basename`, `join`, `delimiter`) for Windows executable and `PATH` parsing.
2. Update `tests/windows-process-and-diagnostics.test.mjs` to use `path.win32` (`join`, `delimiter`) for Windows fixture paths and `PATH` strings.
3. Run `@team-qa` (`npm test` + `audit-gate.js`), sync local install, commit, move tag `v1.0.8` to the new commit, and push `main` + `v1.0.8` to `origin`.
