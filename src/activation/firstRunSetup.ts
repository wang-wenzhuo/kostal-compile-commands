import { execFile } from 'node:child_process';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { getActiveEclipseWorkspaceFolder, getEclipseWorkspaceFolders } from '../project/context';

const FIRST_STARTUP_CONFIGURATION_KEY = 'activeFirstStartupConfiguration';

export function configureKostalEnvironmentOnFirstStartup(context: vscode.ExtensionContext): void {
	if (!getEclipseWorkspaceFolders().length || context.globalState.get(FIRST_STARTUP_CONFIGURATION_KEY)) {
		return;
	}

	execFile('powershell.exe', [
		'-NoProfile',
		'-NonInteractive',
		'-Command',
		'Get-ChildItem -Path D:\\dev*\\*kostal*\\* -Recurse -Include *kostal*.exe | Select-Object -ExpandProperty FullName',
	], { windowsHide: true, maxBuffer: 1024 * 1024 * 10 }, (error, stdout) => {
		if (error) {
			console.error('Error searching for Kostal-Eclipse-SWENG.exe:', error);
			return;
		}
		const exePath = stdout.trim();
		if (!exePath) {
			const openSettings = vscode.l10n.t('Open Settings');
			void vscode.window.showErrorMessage(
				vscode.l10n.t('Auto search failed, please set the environment variables manually in the settings.'),
				openSettings,
			).then((result) => {
				if (result === openSettings) {
					void vscode.commands.executeCommand('workbench.action.openSettings', 'kostal-compile-commands');
				}
			});
			return;
		}

		void vscode.window.showInformationMessage(vscode.l10n.t('Kostal-Eclipse-SWENG.exe auto found at: {0}', exePath));
		const eclipseWorkspaceFolder = path.resolve(path.join(exePath, '..'));
		const activeWorkspaceFolder = getActiveEclipseWorkspaceFolder();
		if (!activeWorkspaceFolder) {
			return;
		}

		const settings = vscode.workspace.getConfiguration('kostal-compile-commands', activeWorkspaceFolder.uri);
		const msys = path.resolve(path.join(eclipseWorkspaceFolder, 'msys64', 'usr', 'bin'));
		void settings.update('environment', { eclipse_home: eclipseWorkspaceFolder, MSYS: msys }, vscode.ConfigurationTarget.Global);
		void settings.update('makePath', msys, vscode.ConfigurationTarget.Global);
		void context.globalState.update(FIRST_STARTUP_CONFIGURATION_KEY, true);
	});
}
