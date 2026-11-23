import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {execFile} from 'node:child_process';
import {
	EclipseAnalyzer,
	type EclipseBuildConfiguration,
	type EclipseBuildTarget,
	type EclipseProjectConfig,
} from './eclipseAnalyzer';
import {
	CompileCommandsExecutor,
	STAGE_CLANGD_COMPATIBILITY,
	STAGE_COMPLETE,
	STAGE_GENERATING,
	STAGE_PARSING,
} from './compileCommandsExecutor';
import type { CompilerType } from './compileCommands';
import { BuildExecutor } from './buildExecutor';

let projectConfig: EclipseProjectConfig | undefined;
let selectedTarget: EclipseBuildTarget | undefined;
let selectedConfiguration: EclipseBuildConfiguration | undefined;
let analysisOutput: vscode.OutputChannel | undefined;
let buildOutput: vscode.OutputChannel | undefined;
let buildDiagnostics: vscode.DiagnosticCollection | undefined;
let workspaceState: vscode.Memento | undefined;

const SELECTED_TARGET_KEY = 'kostal-compile-commands.selectedTarget';
const SELECTED_CONFIGURATION_KEY = 'kostal-compile-commands.selectedConfiguration';
const activeFirstStartupConfiguration = "activeFirstStartupConfiguration";

export function activate(context: vscode.ExtensionContext) {
	if (!getEclipseWorkspaceFolders().length) {
		return;
	}
	if (!context.globalState.get(activeFirstStartupConfiguration)) {
		execFile(
			'powershell.exe',
			[
				'-NoProfile',
				"-NonInteractive",
				"-Command",
				"Get-ChildItem -LiteralPath D:\\ -Recurse -File -Filter 'Kostal-Eclipse-SWENG.exe' | Select-Object -ExpandProperty FullName"
			],{
				windowsHide: true,
				maxBuffer: 1024 * 1024 * 10, // 10 MB
			},(error, stdout, stderr) => {
				if (error){
					console.error('Error searching for Kostal-Eclipse-SWENG.exe:', error);
					return;
				}
				const exePath = stdout.trim();
				if (!exePath) {
					console.error('Kostal-Eclipse-SWENG.exe not found in D:\\ drive.');
					const openSettings = vscode.l10n.t('Open Settings');
					vscode.window.showErrorMessage(
						vscode.l10n.t('Auto search failed, please set the environment variables manually in the settings.'),
						openSettings
					).then((result) => {
						if (result === openSettings) {
							vscode.commands.executeCommand('workbench.action.openSettings', 'kostal-compile-commands');
						}
					});
					return;
				}
				const eclipseWorkspaceFolder = path.resolve(path.join(exePath, '..'));
				const activeWorkspaceFolder = getactiveWorkspaceFolders();
				if (!activeWorkspaceFolder) {
					// console.error('No active Eclipse workspace folder found.');
					return;
				}

				const settings = vscode.workspace.getConfiguration('kostal-compile-commands',activeWorkspaceFolder.uri);
				const MSYS = path.resolve(path.join(eclipseWorkspaceFolder, 'msys64','usr','bin'));
				settings.update('environment', {eclipse_home:eclipseWorkspaceFolder,MSYS}, vscode.ConfigurationTarget.Global);
				settings.update('makePath',MSYS,vscode.ConfigurationTarget.Global);

				context.globalState.update(activeFirstStartupConfiguration, true);
			}
		);
		
	}

	workspaceState = context.workspaceState;
	buildDiagnostics = vscode.languages.createDiagnosticCollection('kostal-build');
	context.subscriptions.push(buildDiagnostics);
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
			const result = await vscode.window.withProgress({
				location: vscode.ProgressLocation.Notification,
				title: vscode.l10n.t('Generating compile_commands.json'),
				cancellable: true,
			}, async (progress, token) => {
				const cancellationListener = token.onCancellationRequested(() => cancellation.abort());
				const infoMessages: string[] = [];
				const warningMessages: string[] = [];
				let compileCommandsPath = '';
				if (token.isCancellationRequested) {
					cancellation.abort();
				}
				const settings = vscode.workspace.getConfiguration('kostal-compile-commands', vscode.Uri.file(config.rootDirectory));
				const clangdVariant = {
					enable: settings.get<boolean>('clangdVariant.enable', false),
					exclude: settings.get<string[]>('clangdVariant.exclude', []),
					outputSubdir: settings.get<string>('clangdVariant.outputSubdir', 'clangd'),
				};
				const stubs = {
					enable: settings.get<boolean>('stubs.enable', false),
					dir: settings.get<string>('stubs.dir', '.clangd-stubs'),
					headerPatterns: settings.get<string[]>('stubs.headerPatterns', []),
				};
				const compiler = settings.get<CompilerType>('compiler', 'gcc');
				const makePath = settings.get<string>('makePath', 'D:\\devtools\\Kostal-Eclipse-SWENG\\msys64\\usr\\bin');
				try {
					const count = await new CompileCommandsExecutor(config, buildConfiguration, makePath, {
						compiler,
						clangdVariant,
						stubs,
						formatInfo: (key, count) => {
							switch (key) {
							case 'excluded':
								return vscode.l10n.t('Excluded {0} entries for clangd.', count ?? 0);
							case 'stubsCreated':
								return vscode.l10n.t('Prepared {0} clangd stub headers.', count ?? 0);
							case 'noHeaders':
								return vscode.l10n.t('No matching headers were found for clangd stubs.');
							case 'userConfig':
								return vscode.l10n.t('A user-owned .clangd file was preserved; add the stub directory with -iquote manually.');
							}
						},
					}).generate(
						buildConfiguration,
						(stage) => progress.report({
							message: vscode.l10n.t('{0} ({1} / all_rebuild)', localizeCompileCommandsStage(stage), buildConfiguration.name),
						}),
						cancellation.signal,
						(message) => infoMessages.push(message),
						(message) => warningMessages.push(message),
						(filePath) => { compileCommandsPath = filePath; },
					);
					return { count, compileCommandsPath, infoMessages, warningMessages };
				} finally {
					cancellationListener.dispose();
				}
			});
			await configureClangdCompileCommands(config.rootDirectory, path.dirname(result.compileCommandsPath));
			for (const message of result.warningMessages) {
				void vscode.window.showWarningMessage(message);
			}
			const details = result.infoMessages.length > 0 ? ` ${result.infoMessages.join(' ')}` : '';
			void vscode.window.showInformationMessage(
				vscode.l10n.t('Generated compile_commands.json with {0} entries.{1}', result.count, details),
			);
			await clangdRestartIfActive();
		} catch (error) {
			if (error instanceof Error && /cancelled/i.test(error.message)) {
				void vscode.window.showInformationMessage(vscode.l10n.t('compile_commands generation cancelled.'));
				return;
			}
			const message = error instanceof Error ? error.message : String(error);
			void vscode.window.showErrorMessage(vscode.l10n.t('compile_commands generation failed: {0}', message));
		}
	}));

	context.subscriptions.push(vscode.commands.registerCommand('kostal-compile-commands.parseCompileCommands', async () => {
		const config = await loadProjectConfig();
		const buildConfiguration = selectedConfiguration;
		if (!config || !buildConfiguration) {
			void vscode.window.showErrorMessage(vscode.l10n.t('Select an Eclipse build configuration first.'));
			return;
		}

		try {
			const result = await vscode.window.withProgress({
				location: vscode.ProgressLocation.Notification,
				title: vscode.l10n.t('Parsing existing compile_commands.txt'),
				cancellable: false,
			}, async (progress) => {
				const infoMessages: string[] = [];
				const warningMessages: string[] = [];
				let compileCommandsPath = '';
				const settings = vscode.workspace.getConfiguration('kostal-compile-commands', vscode.Uri.file(config.rootDirectory));
				const clangdVariant = {
					enable: settings.get<boolean>('clangdVariant.enable', false),
					exclude: settings.get<string[]>('clangdVariant.exclude', []),
					outputSubdir: settings.get<string>('clangdVariant.outputSubdir', 'clangd'),
				};
				const stubs = {
					enable: settings.get<boolean>('stubs.enable', false),
					dir: settings.get<string>('stubs.dir', '.clangd-stubs'),
					headerPatterns: settings.get<string[]>('stubs.headerPatterns', []),
				};
				const compiler = settings.get<CompilerType>('compiler', 'gcc');
				const makePath = settings.get<string>('makePath', 'D:\\devtools\\Kostal-Eclipse-SWENG\\msys64\\usr\\bin');
				const count = await new CompileCommandsExecutor(config, buildConfiguration, makePath, {
					compiler,
					clangdVariant,
					stubs,
					formatInfo: (key, count) => {
						switch (key) {
						case 'excluded':
							return vscode.l10n.t('Excluded {0} entries for clangd.', count ?? 0);
						case 'stubsCreated':
							return vscode.l10n.t('Prepared {0} clangd stub headers.', count ?? 0);
						case 'noHeaders':
							return vscode.l10n.t('No matching headers were found for clangd stubs.');
						case 'userConfig':
							return vscode.l10n.t('A user-owned .clangd file was preserved; add the stub directory with -iquote manually.');
						}
					},
				}).parseExisting(
					buildConfiguration,
					(stage) => progress.report({
						message: vscode.l10n.t('{0} ({1} / all_rebuild)', localizeCompileCommandsStage(stage), buildConfiguration.name),
					}),
					undefined,
					(message) => infoMessages.push(message),
					(message) => warningMessages.push(message),
					(filePath) => { compileCommandsPath = filePath; },
				);
				return { count, compileCommandsPath, infoMessages, warningMessages };
			});
			await configureClangdCompileCommands(config.rootDirectory, path.dirname(result.compileCommandsPath));
			for (const message of result.warningMessages) {
				void vscode.window.showWarningMessage(message);
			}
			const details = result.infoMessages.length > 0 ? ` ${result.infoMessages.join(' ')}` : '';
			void vscode.window.showInformationMessage(
				vscode.l10n.t('Parsed compile_commands.txt and generated compile_commands.json with {0} entries.{1}', result.count, details),
			);
			await clangdRestartIfActive();
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			void vscode.window.showErrorMessage(vscode.l10n.t('compile_commands parsing failed: {0}', message));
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
			if (!buildOutput) {
				buildOutput = vscode.window.createOutputChannel(vscode.l10n.t('Build Output'));
				context.subscriptions.push(buildOutput);
			}
			buildOutput.clear();
			buildDiagnostics?.clear();
			buildOutput.appendLine(vscode.l10n.t('Building target: {0}', target.name));
			buildOutput.show(true);
			let outputLineBuffer = '';
			const diagnosticsByFile = new Map<string, vscode.Diagnostic[]>();
			const appendOutput = (data: string) => {
				buildOutput?.append(data);
				outputLineBuffer += data;
				const lines = outputLineBuffer.split(/\r?\n/);
				outputLineBuffer = lines.pop() ?? '';
				for (const line of lines) {
					publishBuildDiagnostic(line, cwd, diagnosticsByFile);
				}
			};

			const executeBuild = async (shellIntegration: vscode.TerminalShellIntegration) => {
				try {
					const execution = shellIntegration.executeCommand(command);
					const endListener = vscode.window.onDidEndTerminalShellExecution((event) => {
						if (event.execution === execution) {
							buildOutput?.appendLine(vscode.l10n.t('\nBuild finished with exit code: {0}', event.exitCode ?? 'unknown'));
							endListener.dispose();
						}
					});
					context.subscriptions.push(endListener);
					for await (const data of execution.read()) {
						appendOutput(data);
					}
					if (outputLineBuffer) {
						publishBuildDiagnostic(outputLineBuffer, cwd, diagnosticsByFile);
					}
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					buildOutput?.appendLine(vscode.l10n.t('\nFailed to read build output: {0}', message));
				}
			};

			if (terminal.shellIntegration) {
				void executeBuild(terminal.shellIntegration);
			} else {
				const integrationListener = vscode.window.onDidChangeTerminalShellIntegration(({ terminal: changedTerminal, shellIntegration }) => {
					if (changedTerminal !== terminal) {
						return;
					}
					integrationListener.dispose();
					void executeBuild(shellIntegration);
				});
					context.subscriptions.push(integrationListener);
			}
			terminal.show(true);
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
		analysisOutput.appendLine(JSON.stringify(configuration, null, 2));
		analysisOutput.show(true);
	}));

	context.subscriptions.push(vscode.commands.registerCommand('kostal-compile-commands.buildDebug', async () => {
		const config = await loadProjectConfig();
		if (!config || !selectedConfiguration || !selectedTarget) {
			void vscode.window.showErrorMessage(vscode.l10n.t('Select a build target and configuration first.'));
			return;
		}
		const target = selectedTarget;
		const { cwd, env, command } = new BuildExecutor(config, selectedConfiguration).getTerminalOptions(target);
		console.log('[Build Debug]', { cwd, env, command });
		analysisOutput ??= vscode.window.createOutputChannel('Eclipse Project Analysis');
		context.subscriptions.push(analysisOutput);
		analysisOutput.appendLine(JSON.stringify({ cwd, env, command }, null, 2));
		analysisOutput.show(true);
	}));
}

function publishBuildDiagnostic(
	outputLine: string,
	workingDirectory: string,
	diagnosticsByFile: Map<string, vscode.Diagnostic[]>,
): void {
	const line = outputLine.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '').trim();
	const ctcMatch = /\bctc\s+([EWI])(\d+):\s*\["?(.+?)"?\s+(\d+)\/(\d+)\]\s*(.*)$/i.exec(line);
	const standardMatch = /^(.+?):(\d+):(\d+):\s*(error|warning|info|note):\s*(.*)$/i.exec(line);
	if (!ctcMatch && !standardMatch) {
		return;
	}

	const filePath = ctcMatch?.[3] ?? standardMatch?.[1];
	const lineNumber = Number(ctcMatch?.[4] ?? standardMatch?.[2]);
	const columnNumber = Number(ctcMatch?.[5] ?? standardMatch?.[3]);
	const severityText = ctcMatch?.[1].toUpperCase() ?? standardMatch?.[4].toLowerCase();
	const message = ctcMatch?.[6] || line;
	if (!filePath || !Number.isFinite(lineNumber) || !Number.isFinite(columnNumber)) {
		return;
	}

	const severity = severityText === 'E' || severityText === 'error'
		? vscode.DiagnosticSeverity.Error
		: severityText === 'W' || severityText === 'warning'
			? vscode.DiagnosticSeverity.Warning
			: vscode.DiagnosticSeverity.Information;
	const uri = vscode.Uri.file(path.isAbsolute(filePath) ? filePath : path.resolve(workingDirectory, filePath));
	const diagnostic = new vscode.Diagnostic(
		new vscode.Range(Math.max(0, lineNumber - 1), Math.max(0, columnNumber - 1), Math.max(0, lineNumber - 1), Math.max(0, columnNumber)),
		message,
		severity,
	);
	diagnostic.source = ctcMatch ? 'CTC' : 'Compiler';
	diagnostic.code = ctcMatch ? `ctc ${ctcMatch[1].toUpperCase()}${ctcMatch[2]}` : severityText;

	const diagnostics = diagnosticsByFile.get(uri.toString()) ?? [];
	diagnostics.push(diagnostic);
	diagnosticsByFile.set(uri.toString(), diagnostics);
	buildDiagnostics?.set(uri, diagnostics);
}

function localizeCompileCommandsStage(stage: string): string {
	switch (stage) {
	case STAGE_GENERATING:
		return vscode.l10n.t('Generating compile commands');
	case STAGE_PARSING:
		return vscode.l10n.t('Parsing compile commands');
	case STAGE_CLANGD_COMPATIBILITY:
		return vscode.l10n.t('Clangd compatibility processing');
	case STAGE_COMPLETE:
		return vscode.l10n.t('Complete');
	default:
		return stage;
	}
}

export async function configureClangdCompileCommands(projectDirectory: string, compileCommandsDirectory: string): Promise<void> {
	const workspaceFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(projectDirectory));
	if (!workspaceFolder) {
		throw new Error(`Project directory is not inside an open VS Code workspace: ${projectDirectory}`);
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

async function clangdRestartIfActive(): Promise<void> {
	const clangdExtension = vscode.extensions.getExtension('llvm-vs-code-extensions.vscode-clangd');
	if (clangdExtension) {
		if (await clangdExtension.activate())
		{
			vscode.commands.executeCommand('clangd.restart');
		}
	}
}

function getactiveWorkspaceFolders(): vscode.WorkspaceFolder | undefined {
		const eligibleWorkspaceFolders = getEclipseWorkspaceFolders();
		const activeWorkspaceFolder = vscode.window.activeTextEditor
			? vscode.workspace.getWorkspaceFolder(vscode.window.activeTextEditor.document.uri)
			: undefined;
		const workspaceFolder = activeWorkspaceFolder && eligibleWorkspaceFolders.includes(activeWorkspaceFolder)
			? activeWorkspaceFolder
			: eligibleWorkspaceFolders[0];
		if (!workspaceFolder) {
			// void vscode.window.showErrorMessage(vscode.l10n.t('Open an Eclipse project folder containing .project and .cproject in the VS Code workspace first.'));
			return undefined;
		}
		return workspaceFolder;
}

async function loadProjectConfig(refresh = false): Promise<EclipseProjectConfig | undefined> {
	if (projectConfig && !refresh) {
		return projectConfig;
	}
	try {
		const workspaceFolder = getactiveWorkspaceFolders();
		if (!workspaceFolder) {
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
