import * as vscode from 'vscode';
import { BuildExecutor } from '../build/executor';
import { publishBuildDiagnostic } from '../build/diagnostics';
import { getSelectedConfiguration, getSelectedTarget, loadProjectConfig } from '../project/context';

let buildDebugOutput: vscode.OutputChannel | undefined;

export function registerBuildCommands(context: vscode.ExtensionContext): void {
	let buildOutput: vscode.OutputChannel | undefined;
	const diagnostics = vscode.languages.createDiagnosticCollection('kostal-build');
	context.subscriptions.push(diagnostics);
	const buildStatus = vscode.window.createStatusBarItem('kostal-compile-commands.build', vscode.StatusBarAlignment.Left, 99);
	buildStatus.text = `$(play) ${vscode.l10n.t('Build')}`;
	buildStatus.command = 'kostal-compile-commands.build';
	buildStatus.tooltip = vscode.l10n.t('Build selected target');
	buildStatus.show();
	context.subscriptions.push(buildStatus);

	context.subscriptions.push(vscode.commands.registerCommand('kostal-compile-commands.build', () =>
		runBuild(context, diagnostics, (output) => { buildOutput = output; }, buildOutput),
	));
	context.subscriptions.push(vscode.commands.registerCommand('kostal-compile-commands.buildDebug', () => showBuildOptions(context)));
}

async function runBuild(
	context: vscode.ExtensionContext,
	diagnostics: vscode.DiagnosticCollection,
	setBuildOutput: (output: vscode.OutputChannel) => void,
	currentBuildOutput?: vscode.OutputChannel,
): Promise<void> {
	const config = await loadProjectConfig();
	const configuration = getSelectedConfiguration();
	const target = getSelectedTarget();
	if (!config || !configuration || !target) {
		void vscode.window.showErrorMessage(vscode.l10n.t('Select a build target and configuration first.'));
		return;
	}

	try {
		const { cwd, env, command } = new BuildExecutor(config, configuration).getTerminalOptions(target);
		const terminal = vscode.window.createTerminal({
			name: vscode.l10n.t('Build: {0}', target.name), cwd, env
		});
		context.subscriptions.push(terminal);
		const buildOutput = currentBuildOutput ?? vscode.window.createOutputChannel(vscode.l10n.t('Build Output'));
		if (!currentBuildOutput) {
			setBuildOutput(buildOutput);
			context.subscriptions.push(buildOutput);
		}
		buildOutput.clear();
		diagnostics.clear();
		buildOutput.appendLine(vscode.l10n.t('Building target: {0}', target.name));
		buildOutput.show(true);
		let outputLineBuffer = '';
		const diagnosticsByFile = new Map<string, vscode.Diagnostic[]>();
		const appendOutput = (data: string) => {
			buildOutput.append(data);
			outputLineBuffer += data;
			const lines = outputLineBuffer.split(/\r?\n/);
			outputLineBuffer = lines.pop() ?? '';
			for (const line of lines) {
				publishBuildDiagnostic(line, cwd, diagnostics, diagnosticsByFile);
			}
		};
		const executeBuild = async (shellIntegration: vscode.TerminalShellIntegration) => {
			try {
				const execution = shellIntegration.executeCommand("[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding ;" + command);
				const endListener = vscode.window.onDidEndTerminalShellExecution((event) => {
					if (event.execution === execution) {
						buildOutput.appendLine(vscode.l10n.t('\nBuild finished with exit code: {0}', event.exitCode ?? 'unknown'));
						endListener.dispose();
					}
				});
				context.subscriptions.push(endListener);
				for await (const data of execution.read()) {
					appendOutput(data);
				}
				if (outputLineBuffer) {
					publishBuildDiagnostic(outputLineBuffer, cwd, diagnostics, diagnosticsByFile);
				}
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				buildOutput.appendLine(vscode.l10n.t('\nFailed to read build output: {0}', message));
			}
		};

		if (terminal.shellIntegration) {
			void executeBuild(terminal.shellIntegration);
		} else {
			const integrationListener = vscode.window.onDidChangeTerminalShellIntegration(({ terminal: changedTerminal, shellIntegration }) => {
				if (changedTerminal === terminal) {
					integrationListener.dispose();
					void executeBuild(shellIntegration);
				}
			});
			context.subscriptions.push(integrationListener);
		}
		terminal.show(true);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		void vscode.window.showErrorMessage(vscode.l10n.t('Build failed: {0}', message));
	}
}

async function showBuildOptions(context: vscode.ExtensionContext): Promise<void> {
	const config = await loadProjectConfig();
	const configuration = getSelectedConfiguration();
	const target = getSelectedTarget();
	if (!config || !configuration || !target) {
		void vscode.window.showErrorMessage(vscode.l10n.t('Select a build target and configuration first.'));
		return;
	}
	const options = new BuildExecutor(config, configuration).getTerminalOptions(target);
	buildDebugOutput ??= vscode.window.createOutputChannel('Eclipse Project Analysis');
	context.subscriptions.push(buildDebugOutput);
	buildDebugOutput.appendLine(JSON.stringify(options, null, 2));
	buildDebugOutput.show(true);
}
