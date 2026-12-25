# Change Log

All notable changes to the "kostal-compile-commands" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [1.4.3] - 2026-12-25

- Add an action to open `.diff` and `.patch` files in the VS Code diff editor.
- Resolve patch paths against workspace files and expand hunks to full-file diff context when possible.
- Register patch diff support independently of Eclipse workspace detection.

## [1.4.0] - 2026-12-01

- Add an SVN SCM title action to generate commit messages from repository diffs using an OpenAI-compatible API.
- Add secure API-key storage, model selection, configurable prompt templates, and prompt preview for SVN AI completion.
- Add Jira issue selection as an SVN AI prompt source, using issues recently commented on, assigned to, or reported by the current user.
- Refactor extension modules by responsibility.

## [1.1.0] - 2026-11-10

- Add an optional clangd compilation database variant with configurable translation-unit exclusions.
- Add optional generated stub headers and managed `.clangd` configuration for `-iquote` interception.
- Localize compatibility progress and user messages in English and Simplified Chinese.
- Preserve the original compilation database for real TASKING builds.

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
