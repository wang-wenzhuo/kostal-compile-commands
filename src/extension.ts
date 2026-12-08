import * as vscode from 'vscode';

export function activate(context: vscode.ExtensionContext): void {
	setTimeout(() => void initializeExtension(context), 0);
}

async function initializeExtension(context: vscode.ExtensionContext): Promise<void> {
	try {
		const [activation, build, compileCommands, project, svn, projectContext] = await Promise.all([
			import('./activation/firstRunSetup.js'),
			import('./commands/build.js'),
			import('./commands/compileCommands.js'),
			import('./commands/project.js'),
			import('./integrations/svn.js'),
			import('./project/context.js'),
		]);
		if (!projectContext.getEclipseWorkspaceFolders().length) {
			return;
		}

		activation.configureKostalEnvironmentOnFirstStartup(context);
		projectContext.initializeProjectContext(context.workspaceState);
		const statusBar = project.createStatusBarItems(context);
		project.registerProjectCommands(context, statusBar.update);
		compileCommands.registerCompileCommands(context);
		build.registerBuildCommands(context);
		svn.registerSvnIntegration(context);
		void projectContext.loadProjectConfig().then(statusBar.update);
	} catch (error) {
		console.error('Failed to initialize Kostal Compile Commands:', error);
	}
}

export function deactivate(): void {}
