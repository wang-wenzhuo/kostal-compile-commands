import * as vscode from 'vscode';
import { getSelectedConfiguration, getSelectedTarget, loadProjectConfig, setSelectedConfiguration, setSelectedTarget } from '../project/context';

let analysisOutput: vscode.OutputChannel | undefined;

export function registerProjectCommands(context: vscode.ExtensionContext, updateStatusBar: () => void): void {
	context.subscriptions.push(vscode.commands.registerCommand('kostal-compile-commands.selectBuildTarget', async () => {
		const config = await loadProjectConfig();
		if (!config) {
			return;
		}
		const selected = await vscode.window.showQuickPick(config.targets.map((target) => ({ label: target.name, target })), {
			placeHolder: vscode.l10n.t('Select an Eclipse build target'),
		});
		if (selected) {
			setSelectedTarget(selected.target);
			updateStatusBar();
		}
	}));

	context.subscriptions.push(vscode.commands.registerCommand('kostal-compile-commands.selectBuildConfiguration', async () => {
		const config = await loadProjectConfig();
		if (!config) {
			return;
		}
		const selected = await vscode.window.showQuickPick(config.configurations.map((configuration) => ({
			label: configuration.name,
			description: configuration.id,
			configuration,
		})), { placeHolder: vscode.l10n.t('Select an Eclipse build configuration') });
		if (selected) {
			setSelectedConfiguration(selected.configuration);
			updateStatusBar();
		}
	}));

	context.subscriptions.push(vscode.commands.registerCommand('kostal-compile-commands.analyzeEclipseProject', async () => {
		const configuration = await loadProjectConfig(true);
		if (!configuration) {
			return;
		}
		analysisOutput ??= vscode.window.createOutputChannel('Eclipse Project Analysis');
		context.subscriptions.push(analysisOutput);
		analysisOutput.appendLine(JSON.stringify(configuration, null, 2));
		analysisOutput.show(true);
	}));
}

export function createStatusBarItems(context: vscode.ExtensionContext): {
	update: () => void;
} {
	const targetStatus = vscode.window.createStatusBarItem('kostal-compile-commands.target', vscode.StatusBarAlignment.Left, 100);
	targetStatus.command = 'kostal-compile-commands.selectBuildTarget';
	targetStatus.tooltip = vscode.l10n.t('Select Eclipse build target');
	const configurationStatus = vscode.window.createStatusBarItem('kostal-compile-commands.configuration', vscode.StatusBarAlignment.Left, 101);
	configurationStatus.command = 'kostal-compile-commands.selectBuildConfiguration';
	configurationStatus.tooltip = vscode.l10n.t('Select Eclipse build configuration');
	context.subscriptions.push(targetStatus, configurationStatus);

	return {
		update: () => {
			targetStatus.text = `$(list-tree) ${getSelectedTarget()?.name ?? vscode.l10n.t('Target')}`;
			configurationStatus.text = `$(settings-gear) ${getSelectedConfiguration()?.name ?? vscode.l10n.t('Configuration')}`;
			targetStatus.show();
			configurationStatus.show();
		},
	};
}
