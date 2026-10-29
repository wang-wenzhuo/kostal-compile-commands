# Change Log

All notable changes to the "kostal-compile-commands" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [1.0.0] - 2026-10-29

- Implement the Build button using the selected Eclipse configuration's command, build path, and environment.
- Filter Eclipse build targets to entries whose configured path or command exists.

## [0.1.1] - 2026-10-29

- Resolve the Eclipse project directory from the open VS Code workspace instead of a hard-coded host path.
- Align the VS Code API type dependency with the minimum supported VS Code version.

## [0.1.0] - 2026-10-29

- Initial preview release.
- Analyze Eclipse CDT project metadata and environment variables.
- Select and remember Eclipse build targets and configurations.
- Generate a TASKING compilation database for clangd.
- Configure clangd to use the generated compilation database and suppress unused include diagnostics.
- Build button is present but build execution is not implemented yet.
