import * as vscode from 'vscode';
import { configureKostalEnvironmentOnFirstStartup } from './activation/firstRunSetup';
import { registerBuildCommands } from './commands/build';
import { registerCompileCommands } from './commands/compileCommands';
import { createStatusBarItems, registerProjectCommands } from './commands/project';
import { registerSvnIntegration } from './integrations/svn';
import { initializeProjectContext, loadProjectConfig, getEclipseWorkspaceFolders } from './project/context';

export function activate(context: vscode.ExtensionContext): void {
	if (!getEclipseWorkspaceFolders().length) {
		return;
	}

	configureKostalEnvironmentOnFirstStartup(context);
	initializeProjectContext(context.workspaceState);
	const statusBar = createStatusBarItems(context);
	registerProjectCommands(context, statusBar.update);
	registerCompileCommands(context);
	registerBuildCommands(context);
	registerSvnIntegration(context);
	void loadProjectConfig().then(statusBar.update);
}

export function deactivate(): void {}
