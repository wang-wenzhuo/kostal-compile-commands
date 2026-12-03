import { execFile } from 'child_process';
import * as path from 'path';
import { promisify } from 'util';
import * as vscode from 'vscode';
import { generateAiCompletion, registerAiIntegration } from './ai';
import { pickRecentParticipatedJiraIssue } from './jira';

const commandId = 'kostal-compile-commands.appendSvnChangesToCommitMessage';
const svnExtensionId = 'johnstoncode.svn-scm';
const execFileAsync = promisify(execFile);

type PromptVariableResolver = (
	externalInput?: string,
	workingDirectory?: string,
	context?: vscode.ExtensionContext,
) => Promise<string | undefined>;

interface SvnAiInputSource {
	label: string;
	resolve: PromptVariableResolver;
}

const svnAiInputSources = new Map<string, SvnAiInputSource>([
	['manual', {
		label: 'Manual input',
		resolve: resolveManualPromptInput,
	}],
	['jira', {
		label: 'Jira issue',
		resolve: resolveJiraPromptInput,
	}],
]);

const svnAiPromptVariables = new Map<string, PromptVariableResolver>([
	['input', resolvePromptInput],
	['diff', resolveSvnDiff],
]);

interface SvnResourceGroup {
	resourceStates?: readonly vscode.SourceControlResourceState[];
}

interface SvnRepository {
	root?: string;
	workspaceRoot?: string;
	changes?: SvnResourceGroup;
	changelists?: Map<string, SvnResourceGroup>;
	inputBox?: vscode.SourceControlInputBox;
}

interface SvnSourceControlManager {
	repositories?: SvnRepository[];
}

export function registerSvnIntegration(context: vscode.ExtensionContext): void {
	context.subscriptions.push(vscode.commands.registerCommand(commandId, () => generateCommitMessage(context)));
	registerAiIntegration(context);
	context.subscriptions.push(vscode.commands.registerCommand('kostal-compile-commands.svn.previewPrompt', () => previewSvnAiPrompt(context)));
}

export async function resolveSvnAiPrompt(
	externalInput?: string,
	workingDirectory?: string,
	context?: vscode.ExtensionContext,
): Promise<string | undefined> {
	const configuration = vscode.workspace.getConfiguration('kostal-compile-commands');
	const template = configuration.get<string>('ai.prompt') ?? '';
	if (!template.trim()) {
		void vscode.window.showErrorMessage(vscode.l10n.t('The SVN AI prompt template is empty.'));
		return undefined;
	}

	const replacements = new Map<string, string>();
	const variables = [...template.matchAll(/\$\{([^}]+)\}/g)];
	for (const [, name] of variables) {
		const resolver = svnAiPromptVariables.get(name);
		if (!resolver || replacements.has(name)) {
			continue;
		}

		const value = await resolver(externalInput, workingDirectory, context);
		if (value === undefined) {
			return undefined;
		}
		replacements.set(name, value);
	}

	return template.replace(/\$\{([^}]+)\}/g, (match, name: string) => replacements.get(name) ?? match);
}

async function resolvePromptInput(externalInput?: string, _workingDirectory?: string, context?: vscode.ExtensionContext): Promise<string | undefined> {
	if (externalInput !== undefined) {
		return externalInput;
	}

	const configuration = vscode.workspace.getConfiguration('kostal-compile-commands');
	const configuredSources = configuration.get<string[]>('ai.inputSources') ?? ['manual', 'jira'];
	const availableSources = configuredSources.flatMap((id) => {
		const source = svnAiInputSources.get(id);
		return source ? [{ label: vscode.l10n.t(source.label), value: id }] : [];
	});
	const source = await vscode.window.showQuickPick(availableSources, {
		placeHolder: vscode.l10n.t('Select a source for the ${input} prompt variable'),
	});
	if (!source) {
		return undefined;
	}
	const resolver = svnAiInputSources.get(source.value)?.resolve;
	return resolver?.(undefined, undefined, context);
}

async function resolveManualPromptInput(): Promise<string | undefined> {
	return vscode.window.showInputBox({
		prompt: vscode.l10n.t('Enter a value for the ${input} prompt variable'),
		ignoreFocusOut: true,
	});
}

async function resolveJiraPromptInput(): Promise<string | undefined> {
	return pickRecentParticipatedJiraIssue();
}

async function resolveSvnDiff(_externalInput?: string, workingDirectory?: string): Promise<string> {
	const activeDocument = vscode.window.activeTextEditor?.document;
	const workspaceFolder = workingDirectory ? undefined : activeDocument
		? vscode.workspace.getWorkspaceFolder(activeDocument.uri)
		: vscode.workspace.workspaceFolders?.[0];
	const cwd = workingDirectory ?? workspaceFolder?.uri.fsPath;
	if (!cwd) {
		throw new Error(vscode.l10n.t('Open an SVN workspace to resolve the ${diff} prompt variable.'));
	}

	const { stdout } = await execFileAsync('svn', ['diff', '--internal-diff'], {
		cwd,
		maxBuffer: 10 * 1024 * 1024,
		encoding: 'utf8',
	});
	return stdout;
}

async function previewSvnAiPrompt(context: vscode.ExtensionContext, externalInput?: string): Promise<void> {
	try {
		const prompt = await resolveSvnAiPrompt(externalInput, undefined, context);
		if (prompt === undefined) {
			return;
		}

		const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: prompt });
		await vscode.window.showTextDocument(document, { preview: true });
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		void vscode.window.showErrorMessage(vscode.l10n.t('Unable to resolve SVN AI prompt: {0}', detail));
	}
}

async function generateCommitMessage(context: vscode.ExtensionContext): Promise<void> {
	const extension = vscode.extensions.getExtension(svnExtensionId);
	if (!extension) {
		void vscode.window.showInformationMessage(vscode.l10n.t('SVN extension is not installed.'));
		return;
	}

	try {
		await extension.activate();
		const manager = await vscode.commands.executeCommand<SvnSourceControlManager>('svn.getSourceControlManager');
		const repositories = manager?.repositories ?? [];
		if (repositories.length === 0) {
			void vscode.window.showInformationMessage(vscode.l10n.t('No open SVN repositories were found.'));
			return;
		}

		const repository = repositories.length === 1
			? repositories[0]
			: await pickRepository(repositories);
		if (!repository) {
			return;
		}

		const files = getChangedFiles(repository);
		if (files.length === 0) {
			void vscode.window.showInformationMessage(vscode.l10n.t('The selected SVN repository has no tracked changes.'));
			return;
		}

		if (!repository.inputBox) {
			throw new Error(vscode.l10n.t('The SVN repository does not expose a commit message input.'));
		}

		const workingDirectory = repository.workspaceRoot ?? repository.root;
		const commitMessage = await vscode.window.withProgress({
			location: vscode.ProgressLocation.Notification,
			title: vscode.l10n.t('Generating SVN commit message'),
			cancellable: false,
		}, async () => {
			const prompt = await resolveSvnAiPrompt(undefined, workingDirectory, context);
			if (prompt === undefined) {
				throw new Error(vscode.l10n.t('SVN AI prompt input was cancelled.'));
			}
			return generateAiCompletion(context, prompt);
		});
		repository.inputBox.value = commitMessage.trim();
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		void vscode.window.showErrorMessage(vscode.l10n.t('Unable to generate SVN commit message: {0}', detail));
	}
}

async function pickRepository(repositories: SvnRepository[]): Promise<SvnRepository | undefined> {
	const selected = await vscode.window.showQuickPick(repositories.map((repository) => ({
		label: path.basename(repository.workspaceRoot ?? repository.root ?? '') || vscode.l10n.t('SVN repository'),
		description: repository.workspaceRoot ?? repository.root,
		repository,
	})), { placeHolder: vscode.l10n.t('Select an SVN repository') });
	return selected?.repository;
}

function getChangedFiles(repository: SvnRepository): string[] {
	const groups = [repository.changes, ...(repository.changelists?.values() ?? [])];
	const root = repository.workspaceRoot ?? repository.root;
	const files = groups.flatMap((group) => group?.resourceStates ?? [])
		.map((state) => state.resourceUri.fsPath)
		.map((file) => root ? path.relative(root, file) : file)
		.map((file) => file.replace(/\\/g, '/'));

	return [...new Set(files)].sort((left, right) => left.localeCompare(right));
}
