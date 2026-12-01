import * as path from 'path';
import * as vscode from 'vscode';

const commandId = 'kostal-compile-commands.appendSvnChangesToCommitMessage';
const svnExtensionId = 'johnstoncode.svn-scm';
const svnAiApiKeySecret = 'kostal-compile-commands.svnAI.apiKey';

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
	context.subscriptions.push(vscode.commands.registerCommand(commandId, appendChangesToCommitMessage));
	context.subscriptions.push(vscode.commands.registerCommand('kostal-compile-commands.svnAI.setApiKey', () => setSvnAiApiKey(context)));
	context.subscriptions.push(vscode.commands.registerCommand('kostal-compile-commands.svnAI.setModel', () => setSvnAiModel(context)));
	context.subscriptions.push(vscode.commands.registerCommand('kostal-compile-commands.svnAI.removeApiKey', () => removeSvnAiApiKey(context)));
	context.subscriptions.push(vscode.commands.registerCommand('kostal-compile-commands.svnAI.previewPrompt', previewSvnAiPrompt));
}

export interface SvnAiConfiguration {
	baseUrl: string;
	model: string;
	prompt: string;
	apiKey: string | undefined;
}

export async function resolveSvnAiPrompt(externalInput?: string): Promise<string | undefined> {
	const configuration = vscode.workspace.getConfiguration('kostal-compile-commands');
	const template = configuration.get<string>('svnAI.prompt') ?? '';
	if (!template.trim()) {
		void vscode.window.showErrorMessage(vscode.l10n.t('The SVN AI prompt template is empty.'));
		return undefined;
	}

	let input = externalInput;
	if (template.includes('${input}') && input === undefined) {
		const source = await vscode.window.showQuickPick([
			{ label: vscode.l10n.t('Manual input'), value: 'manual' },
		], { placeHolder: vscode.l10n.t('Select a source for the ${input} prompt variable') });
		if (!source) {
			return undefined;
		}

		input = await vscode.window.showInputBox({
			prompt: vscode.l10n.t('Enter a value for the ${input} prompt variable'),
			ignoreFocusOut: true,
		});
		if (input === undefined) {
			return undefined;
		}
	}

	const editor = vscode.window.activeTextEditor;
	const document = editor?.document;
	const workspaceFolder = document ? vscode.workspace.getWorkspaceFolder(document.uri) : undefined;
	const variables: Record<string, string> = {
		fileName: document ? path.basename(document.fileName) : '',
		filePath: document ? vscode.workspace.asRelativePath(document.uri) : '',
		workspaceFolder: workspaceFolder?.name ?? '',
		selectedText: editor && !editor.selection.isEmpty ? editor.document.getText(editor.selection) : '',
		input: input ?? '',
	};

	return template.replace(/\$\{(fileName|filePath|workspaceFolder|selectedText|input)\}/g, (_match, name: string) => variables[name]);
}

async function previewSvnAiPrompt(externalInput?: string): Promise<void> {
	const prompt = await resolveSvnAiPrompt(externalInput);
	if (prompt === undefined) {
		return;
	}

	const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: prompt });
	await vscode.window.showTextDocument(document, { preview: true });
}

async function setSvnAiApiKey(context: vscode.ExtensionContext): Promise<void> {
	const apiKey = await vscode.window.showInputBox({
		prompt: vscode.l10n.t('Enter the SVN AI API key'),
		password: true,
		ignoreFocusOut: true,
	});
	if (apiKey === undefined) {
		return;
	}
	if (!apiKey.trim()) {
		void vscode.window.showErrorMessage(vscode.l10n.t('No SVN AI API key is configured.'));
		return;
	}

	await context.secrets.store(svnAiApiKeySecret, apiKey.trim());
	void vscode.window.showInformationMessage(vscode.l10n.t('SVN AI API key saved securely.'));
}

async function setSvnAiModel(context: vscode.ExtensionContext): Promise<void> {
	const configuration = vscode.workspace.getConfiguration('kostal-compile-commands');
	const baseUrl = configuration.get<string>('svnAI.baseUrl')
		?? 'https://openwebui-communication-service.aks.az.kostal.com/api/v1/openai-compatible';
	const modelApiKey = await context.secrets.get(svnAiApiKeySecret);
	if (!modelApiKey) {
		void vscode.window.showErrorMessage(vscode.l10n.t('No SVN AI API key is configured.'));
		return;
	}

	try {
		const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/models`, {
			method: 'GET',
			headers: { Authorization: `Bearer ${modelApiKey}`, Accept: 'application/json' },
			signal: AbortSignal.timeout(30000),
		});
		if (!response.ok) {
			throw new Error(`HTTP ${response.status}`);
		}

		const payload: unknown = await response.json();
		const models = getOpenAiModels(payload);
		if (models.length === 0) {
			void vscode.window.showInformationMessage(vscode.l10n.t('No SVN AI models were returned by the service.'));
			return;
		}

		const currentModel = configuration.get<string>('svnAI.model') ?? '';
		const selected = await vscode.window.showQuickPick(models.map((model) => ({
			label: model.id,
			description: model.owner,
			picked: model.id === currentModel,
		})), {
			placeHolder: vscode.l10n.t('Select an SVN AI model'),
			matchOnDescription: true,
		});
		if (!selected) {
			return;
		}

		await configuration.update('svnAI.model', selected.label, vscode.ConfigurationTarget.Global);
		void vscode.window.showInformationMessage(vscode.l10n.t('SVN AI model saved: {0}', selected.label));
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		void vscode.window.showErrorMessage(vscode.l10n.t('Unable to retrieve SVN AI models: {0}', detail));
	}
}

function getOpenAiModels(payload: unknown): Array<{ id: string; owner?: string }> {
	if (typeof payload !== 'object' || payload === null || !('data' in payload) || !Array.isArray(payload.data)) {
		return [];
	}

	return payload.data.flatMap((item: unknown) => {
		if (typeof item !== 'object' || item === null || !('id' in item) || typeof item.id !== 'string' || !item.id.trim()) {
			return [];
		}
		const owner = 'owned_by' in item && typeof item.owned_by === 'string' ? item.owned_by : undefined;
		return [{ id: item.id, owner }];
	});
}

async function removeSvnAiApiKey(context: vscode.ExtensionContext): Promise<void> {
	await context.secrets.delete(svnAiApiKeySecret);
	void vscode.window.showInformationMessage(vscode.l10n.t('SVN AI API key removed.'));
}

async function appendChangesToCommitMessage(): Promise<void> {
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

		const section = `${vscode.l10n.t('Changed files:')}\n${files.map((file) => `- ${file}`).join('\n')}`;
		const currentMessage = repository.inputBox.value.trimEnd();
		repository.inputBox.value = currentMessage ? `${currentMessage}\n\n${section}` : section;
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		void vscode.window.showErrorMessage(vscode.l10n.t('Unable to read changes from the SVN extension: {0}', detail));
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
