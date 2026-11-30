import * as vscode from 'vscode';
import * as path from 'path';


export async function configureClangdCompileCommands(projectDirectory: string, compileCommandsDirectory: string): Promise<void> {
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(projectDirectory));
    if (!workspaceFolder) {
        throw new Error(vscode.l10n.t(`Project directory is not inside an open VS Code workspace: ${0}`, projectDirectory));
    }

    const settings = vscode.workspace.getConfiguration('clangd', workspaceFolder.uri);
    const existingArguments = settings.get<string[]>('arguments', []);
    const relativeCompileCommandsDirectory = path.relative(workspaceFolder.uri.fsPath, compileCommandsDirectory).replace(/\\/g, '/');
    const compileCommandsArgument = `--compile-commands-dir=./${relativeCompileCommandsDirectory}/`;
    const preservedArguments = existingArguments.filter((argument) =>
        !argument.startsWith('--compile-commands-dir=')
    );

    await settings.update(
        'arguments',
        [...preservedArguments, compileCommandsArgument],
        (vscode.workspace.workspaceFolders?.length ?? 0) > 1
            ? vscode.ConfigurationTarget.WorkspaceFolder
            : vscode.ConfigurationTarget.Workspace,
    );
    await clangdRestartIfActive();
}

export async function configureCppToolsCompileCommands(projectDirectory: string, compileCommandsDirectory: string): Promise<void> {
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(projectDirectory));
    if (!workspaceFolder) {
        throw new Error(vscode.l10n.t(`Project directory is not inside an open VS Code workspace: ${0}`, projectDirectory));
    }

    const settings = vscode.workspace.getConfiguration('C_Cpp', workspaceFolder.uri);
    await settings.update('default.compileCommands', compileCommandsDirectory, (vscode.workspace.workspaceFolders?.length ?? 0) > 1
        ? vscode.ConfigurationTarget.WorkspaceFolder
        : vscode.ConfigurationTarget.Workspace,
    );
}

export async function clangdRestartIfActive(): Promise<void> {
    const clangdExtension = vscode.extensions.getExtension('llvm-vs-code-extensions.vscode-clangd');
    if (clangdExtension) {
        if (await clangdExtension.activate()) {
            vscode.commands.executeCommand('clangd.restart');
        }
    }
}

export async function clangdInstalled(): Promise<boolean> {
    const clangdExtension = vscode.extensions.getExtension('llvm-vs-code-extensions.vscode-clangd');
    if (!clangdExtension) {
        return false;
    }
    const clangdSettings = vscode.workspace.getConfiguration('clangd');
    return clangdSettings.get<boolean>('enable', false);
}

export async function c_cppInstalled(): Promise<boolean> {
    const c_cppExtension = vscode.extensions.getExtension('ms-vscode.cpptools');
    if (!c_cppExtension) {
        return false;
    }
    const c_cppSettings = vscode.workspace.getConfiguration('C_Cpp');
    const intelliSenseEngine = c_cppSettings.get<string>('intelliSenseEngine', 'disabled');
    if (intelliSenseEngine === 'tag parser') {
        vscode.window.showInformationMessage(vscode.l10n.t("C/C++ extension IntelliSense engine: {0} is not compatible with compile_commands.json. Please set \"C_Cpp.intelliSenseEngine\" to \"Default\" or \"Disabled\" in the settings.", intelliSenseEngine));
        return false;
    }
    return intelliSenseEngine !== 'disabled' ;
}
