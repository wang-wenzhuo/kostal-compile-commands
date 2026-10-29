# KOSTAL Compile Commands

**Version 0.1.1 preview**

Generate a TASKING-compatible `compile_commands.json` from an Eclipse CDT project's Make dry-run output and configure clangd to use it.

## Features

- Reads `.project`, `.cproject`, and the root `org.eclipse.cdt.core.prefs` file.
- Lists Eclipse CDT build configurations and Make targets in the VS Code status bar.
- Remembers the selected build configuration and target for each workspace.
- Generates `compile_commands.txt` and converts TASKING `cctc.exe` invocations into `compile_commands.json`.
- Configures clangd to read the generated database from `BuildTools/Common/Make/`.
- Adds clangd diagnostics configuration to suppress `unused-includes` warnings.
- Shows staged progress and allows the user to cancel command generation.
- Opens a terminal with the selected Eclipse configuration's environment and runs `make.bat <target>`.

## Build Status

The **Build** button opens a VS Code terminal in the selected Eclipse configuration's build directory, injects that configuration's environment, and runs its configured build command with the selected target name.

## Requirements

- Visual Studio Code 1.140 or later.
- The [clangd extension](https://marketplace.visualstudio.com/items?itemName=llvm-vs-code-extensions.vscode-clangd). VS Code installs it as an extension dependency.
- An Eclipse CDT project with `.project`, `.cproject`, and `org.eclipse.cdt.core.prefs` files.
- The project's Make environment, TASKING compiler, and `make.exe` available through the configured environment.

## Usage

1. Open the Eclipse CDT project in VS Code.
2. Select a build target and build configuration from the status bar.
3. Select **Build** to build the selected target, or select **compile_commands** to generate the database. Compilation database generation uses the `all_rebuild` target with verbose output enabled.
4. After database generation, the extension writes workspace-level `clangd.arguments` settings to use the compilation database and suppress unused include diagnostics.

The generated files are written under `BuildTools/Common/Make/`.

## Extension Settings

`kostal-compile-commands.environment` adds or overrides environment variable values used when analyzing and executing an Eclipse configuration.

Example:

```json
{
  "kostal-compile-commands.environment": {
    "eclipse_home": "D:/devtools/Kostal-Eclipse-SWENG",
    "MSYS": "D:/devtools/Kostal-Eclipse-SWENG/msys64/usr/bin"
  }
}
```

After successful generation, the extension manages these clangd arguments in workspace settings:

```json
"clangd.arguments": [
  "--compile-commands-dir=./BuildTools/Common/Make/",
  "--config={ Diagnostics: { Suppress: [unused-includes] } }"
]
```

Existing clangd arguments unrelated to these managed options are preserved.

## Preview Limitations

- Compile command generation currently uses `all_rebuild` regardless of the selected target.
- The parser is tailored to TASKING `cctc.exe` output from the project's Make wrapper.

## Release Notes

### 0.1.1

- Resolve the project directory from the open VS Code workspace.
- Align the VS Code API type dependency with the minimum supported VS Code version.

### 0.1.0

- Initial preview release with Eclipse configuration selection, compilation database generation, and clangd setup.
