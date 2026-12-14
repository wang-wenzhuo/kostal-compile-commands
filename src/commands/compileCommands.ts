import * as vscode from 'vscode';
import { CompileCommandsExecutor, formatInfo, STAGE_BUILD_TARGET, STAGE_CLEANLISTS, STAGE_CLANGD_COMPATIBILITY, STAGE_COMPLETE, STAGE_GENERATING, STAGE_PARSING, STAGE_PREPARELISTS } from '../compileCommands/executor';
import type { CompilerType } from '../compileCommands/parser';
import { getSelectedConfiguration, loadProjectConfig } from '../project/context';

export function registerCompileCommands(context: vscode.ExtensionContext): void {
	const compileCommandsStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 97);
	compileCommandsStatus.text = `$(file-code) ${vscode.l10n.t('compile_commands')}`;
	compileCommandsStatus.command = 'kostal-compile-commands.generateCompileCommands';
	compileCommandsStatus.tooltip = vscode.l10n.t('Generate compile_commands.json');
	compileCommandsStatus.show();
	context.subscriptions.push(compileCommandsStatus);

	context.subscriptions.push(vscode.commands.registerCommand('kostal-compile-commands.generateCompileCommands', async () => {
		await generateCompileCommands(vscode.l10n.t('Generating compile_commands.json'), false);
	}));
	context.subscriptions.push(vscode.commands.registerCommand('kostal-compile-commands.parseCompileCommands', async () => {
		await generateCompileCommands(vscode.l10n.t('Parsing existing compile_commands.txt'), true);
	}));
}

function localizeCompileCommandsStage(stage: string): string {
	switch (stage) {
		case STAGE_GENERATING:
			return vscode.l10n.t('Generating compile commands');
		case STAGE_CLEANLISTS:
			return vscode.l10n.t('Running build target: cleanlists');
		case STAGE_PREPARELISTS:
			return vscode.l10n.t('Running build target: preparelists');
		case STAGE_BUILD_TARGET:
			return vscode.l10n.t('Running build target: all_rebuild');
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

async function generateCompileCommands(progressTitle: string, skipExecuteScript: boolean): Promise<void> {
	const config = await loadProjectConfig();
	const buildConfiguration = getSelectedConfiguration();
	if (!config || !buildConfiguration) {
		void vscode.window.showErrorMessage(vscode.l10n.t('Select an Eclipse build configuration first.'));
		return;
	}

	try {
		const cancellation = new AbortController();
		const result = await vscode.window.withProgress({
			location: vscode.ProgressLocation.Notification,
			title: progressTitle,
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
				const executor = new CompileCommandsExecutor(config, buildConfiguration, makePath, {
					compiler,
					clangdVariant,
					stubs,
					formatInfo,
				});
				const onStage = (stage: string) => progress.report({
					message: vscode.l10n.t('{0} ({1})', localizeCompileCommandsStage(stage), buildConfiguration.name),
				});
				const callbacks = [onStage, cancellation.signal, (message: string) => infoMessages.push(message),
					(message: string) => warningMessages.push(message), (filePath: string) => { compileCommandsPath = filePath; }] as const;
				const count = skipExecuteScript
					? await executor.parseExisting(buildConfiguration, ...callbacks)
					: await executor.generate(buildConfiguration, ...callbacks);
				return { count, compileCommandsPath, infoMessages, warningMessages };
			} finally {
				cancellationListener.dispose();
			}
		});
		for (const message of result.warningMessages) {
			void vscode.window.showWarningMessage(message);
		}
		const details = result.infoMessages.length > 0 ? ` ${result.infoMessages.join(' ')}` : '';
		void vscode.window.showInformationMessage(
			vscode.l10n.t('Generated compile_commands.json with {0} entries.{1}', result.count, details),
		);
	} catch (error) {
		if (error instanceof Error && /cancelled/i.test(error.message)) {
			void vscode.window.showInformationMessage(vscode.l10n.t('compile_commands generation cancelled.'));
			return;
		}
		const message = error instanceof Error ? error.message : String(error);
		void vscode.window.showErrorMessage(vscode.l10n.t('compile_commands generation failed: {0}', message));
	}
}
