import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
	EclipseAnalyzer,
	type EclipseBuildConfiguration,
	type EclipseBuildTarget,
	type EclipseProjectConfig,
} from './eclipseAnalyzer';
import { CompileCommandsExecutor } from './compileCommandsExecutor';
import { BuildExecutor } from './buildExecutor';

let projectConfig: EclipseProjectConfig | undefined;
let selectedTarget: EclipseBuildTarget | undefined;
let selectedConfiguration: EclipseBuildConfiguration | undefined;
let analysisOutput: vscode.OutputChannel | undefined;
let workspaceState: vscode.Memento | undefined;

const SELECTED_TARGET_KEY = 'kostal-compile-commands.selectedTarget';
const SELECTED_CONFIGURATION_KEY = 'kostal-compile-commands.selectedConfiguration';

export function activate(context: vscode.ExtensionContext) {
	if (!getEclipseWorkspaceFolders().length) {
		return;
	}

	workspaceState = context.workspaceState;
	const targetStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
	targetStatus.command = 'kostal-compile-commands.selectBuildTarget';
	targetStatus.tooltip = vscode.l10n.t('Select Eclipse build target');
	const configurationStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 99);
	configurationStatus.command = 'kostal-compile-commands.selectBuildConfiguration';
	configurationStatus.tooltip = vscode.l10n.t('Select Eclipse build configuration');
	const compileCommandsStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 98);
	compileCommandsStatus.text = `$(file-code) ${vscode.l10n.t('compile_commands')}`;
	compileCommandsStatus.command = 'kostal-compile-commands.generateCompileCommands';
	compileCommandsStatus.tooltip = vscode.l10n.t('Generate compile_commands.json');
	const buildStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 97);
	buildStatus.text = `$(play) ${vscode.l10n.t('Build')}`;
	buildStatus.command = 'kostal-compile-commands.build';
	buildStatus.tooltip = vscode.l10n.t('Build selected target');
	context.subscriptions.push(targetStatus, configurationStatus, compileCommandsStatus, buildStatus);

	const updateStatusBar = () => {
		targetStatus.text = `$(list-tree) ${selectedTarget?.name ?? vscode.l10n.t('Target')}`;
		configurationStatus.text = `$(settings-gear) ${selectedConfiguration?.name ?? vscode.l10n.t('Configuration')}`;
	};
	updateStatusBar();
	targetStatus.show();
	configurationStatus.show();
	compileCommandsStatus.show();
	buildStatus.show();
	void loadProjectConfig().then(updateStatusBar);

	context.subscriptions.push(vscode.commands.registerCommand('kostal-compile-commands.selectBuildTarget', async () => {
		const config = await loadProjectConfig();
		if (!config) {
			return;
		}
		const selected = await vscode.window.showQuickPick(config.targets.map((target) => ({
			label: target.name,
			target,
		})), { placeHolder: vscode.l10n.t('Select an Eclipse build target') });
		if (selected) {
			selectedTarget = selected.target;
			await workspaceState?.update(SELECTED_TARGET_KEY, selected.target.name);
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
			selectedConfiguration = selected.configuration;
			await workspaceState?.update(SELECTED_CONFIGURATION_KEY, selected.configuration.id);
			updateStatusBar();
		}
	}));

	context.subscriptions.push(vscode.commands.registerCommand('kostal-compile-commands.generateCompileCommands', async (
		configurationArgument?: EclipseBuildConfiguration,
	) => {
		const config = await loadProjectConfig();
		const buildConfiguration = configurationArgument ?? selectedConfiguration;
		if (!config || !buildConfiguration) {
			void vscode.window.showErrorMessage(vscode.l10n.t('Select an Eclipse build configuration first.'));
			return;
		}

		try {
			const cancellation = new AbortController();
			const count = await vscode.window.withProgress({
				location: vscode.ProgressLocation.Notification,
				title: vscode.l10n.t('Generating compile_commands.json'),
				cancellable: true,
			}, async (progress, token) => {
				const cancellationListener = token.onCancellationRequested(() => cancellation.abort());
				if (token.isCancellationRequested) {
					cancellation.abort();
				}
				return new CompileCommandsExecutor(config, buildConfiguration).generate(
					buildConfiguration,
					(stage) => progress.report({ message: vscode.l10n.t('{0} ({1} / all_rebuild)', stage, buildConfiguration.name) }),
					cancellation.signal,
				).finally(() => cancellationListener.dispose());
			});
			await configureClangdCompileCommands(config.rootDirectory);
			void vscode.window.showInformationMessage(vscode.l10n.t('Generated compile_commands.json with {0} entries.', count));
		} catch (error) {
			if (error instanceof Error && /cancelled/i.test(error.message)) {
				void vscode.window.showInformationMessage(vscode.l10n.t('compile_commands generation cancelled.'));
				return;
			}
			const message = error instanceof Error ? error.message : String(error);
			void vscode.window.showErrorMessage(vscode.l10n.t('compile_commands generation failed: {0}', message));
		}
	}));

	context.subscriptions.push(vscode.commands.registerCommand('kostal-compile-commands.build', async () => {
		const config = await loadProjectConfig();
		if (!config || !selectedConfiguration || !selectedTarget) {
			void vscode.window.showErrorMessage(vscode.l10n.t('Select a build target and configuration first.'));
			return;
		}

		try {
			const target = selectedTarget;
			const { cwd, env, command } = new BuildExecutor(config, selectedConfiguration).getTerminalOptions(target);
			const terminal = vscode.window.createTerminal({
				name: vscode.l10n.t('Build: {0}', target.name),
				cwd,
				env,
			});
			context.subscriptions.push(terminal);
			terminal.show(true);
			terminal.sendText(command, true);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			void vscode.window.showErrorMessage(vscode.l10n.t('Build failed: {0}', message));
		}
	}));

	context.subscriptions.push(vscode.commands.registerCommand('kostal-compile-commands.analyzeEclipseProject', async () => {
		const configuration = await loadProjectConfig(true);
		if (!configuration) {
			return;
		}
		console.log('[Eclipse Project Analysis]', configuration);
		analysisOutput ??= vscode.window.createOutputChannel('Eclipse Project Analysis');
		context.subscriptions.push(analysisOutput);
		analysisOutput.clear();
		analysisOutput.appendLine(JSON.stringify(configuration, null, 2));
		analysisOutput.show(true);
	}));
}

async function configureClangdCompileCommands(projectDirectory: string): Promise<void> {
	const workspaceFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(projectDirectory));
	if (!workspaceFolder) {
		throw new Error(`Project directory is not inside an open VS Code workspace: ${projectDirectory}`);
	}

	const settings = vscode.workspace.getConfiguration('clangd', workspaceFolder.uri);
	const existingArguments = settings.get<string[]>('arguments', []);
	const makeDirectory = path.join(projectDirectory, 'BuildTools', 'Common', 'Make');
	const relativeMakeDirectory = path.relative(workspaceFolder.uri.fsPath, makeDirectory).replace(/\\/g, '/');
	const compileCommandsArgument = `--compile-commands-dir=./${relativeMakeDirectory}/`;
	const diagnosticsArgument = '--config={ Diagnostics: { Suppress: [unused-includes] } }';
	const preservedArguments = existingArguments.filter((argument) =>
		!argument.startsWith('--compile-commands-dir=') && argument !== diagnosticsArgument,
	);

	await settings.update(
		'arguments',
		[...preservedArguments, compileCommandsArgument, diagnosticsArgument],
		(vscode.workspace.workspaceFolders?.length ?? 0) > 1
			? vscode.ConfigurationTarget.WorkspaceFolder
			: vscode.ConfigurationTarget.Workspace,
	);
}

async function loadProjectConfig(refresh = false): Promise<EclipseProjectConfig | undefined> {
	if (projectConfig && !refresh) {
		return projectConfig;
	}
	try {
		const eligibleWorkspaceFolders = getEclipseWorkspaceFolders();
		const activeWorkspaceFolder = vscode.window.activeTextEditor
			? vscode.workspace.getWorkspaceFolder(vscode.window.activeTextEditor.document.uri)
			: undefined;
		const workspaceFolder = activeWorkspaceFolder && eligibleWorkspaceFolders.includes(activeWorkspaceFolder)
			? activeWorkspaceFolder
			: eligibleWorkspaceFolders[0];
		if (!workspaceFolder) {
			void vscode.window.showErrorMessage(vscode.l10n.t('Open an Eclipse project folder containing .project and .cproject in the VS Code workspace first.'));
			return undefined;
		}
		const environment = vscode.workspace
			.getConfiguration('kostal-compile-commands')
			.get<Record<string, string>>('environment', {});
		projectConfig = await new EclipseAnalyzer(workspaceFolder.uri.fsPath).analyze(environment);
		const savedTarget = workspaceState?.get<string | { name: string }>(SELECTED_TARGET_KEY);
		const savedTargetName = typeof savedTarget === 'string' ? savedTarget : savedTarget?.name;
		selectedTarget = projectConfig.targets.find((target) =>
			target.name === savedTargetName,
		) ?? projectConfig.targets[0];
		const savedConfigurationId = workspaceState?.get<string>(SELECTED_CONFIGURATION_KEY);
		selectedConfiguration = projectConfig.configurations.find((configuration) =>
			configuration.id === savedConfigurationId,
		) ?? projectConfig.configurations[0];
		return projectConfig;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		void vscode.window.showErrorMessage(vscode.l10n.t('Eclipse project analysis failed: {0}', message));
		return undefined;
	}
}

function getEclipseWorkspaceFolders(): readonly vscode.WorkspaceFolder[] {
	return (vscode.workspace.workspaceFolders ?? []).filter(({ uri }) =>
		fs.existsSync(path.join(uri.fsPath, '.project')) && fs.existsSync(path.join(uri.fsPath, '.cproject')),
	);
}

export function deactivate() {}
