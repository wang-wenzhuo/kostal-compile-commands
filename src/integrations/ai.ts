import * as vscode from 'vscode';

const aiApiKeySecret = 'kostal-compile-commands.svnAI.apiKey';
const defaultBaseUrl = 'https://openwebui-communication-service.aks.az.kostal.com/api/v1/openai-compatible';

interface AiConfiguration {
	baseUrl: string;
	model: string;
	apiKey: string | undefined;
}

export function registerAiIntegration(context: vscode.ExtensionContext): void {
	context.subscriptions.push(vscode.commands.registerCommand('kostal-compile-commands.ai.setApiKey', () => setAiApiKey(context)));
	context.subscriptions.push(vscode.commands.registerCommand('kostal-compile-commands.ai.setModel', () => setAiModel(context)));
	context.subscriptions.push(vscode.commands.registerCommand('kostal-compile-commands.ai.removeApiKey', () => removeAiApiKey(context)));
}

export async function generateAiCompletion(context: vscode.ExtensionContext, prompt: string): Promise<string> {
	const configuration = await getAiConfiguration(context);
	if (!configuration.apiKey) {
		throw new Error(vscode.l10n.t('No SVN AI API key is configured.'));
	}
	if (!configuration.model) {
		throw new Error(vscode.l10n.t('No SVN AI model is configured.'));
	}

	const response = await fetch(`${configuration.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${configuration.apiKey}`,
			'Content-Type': 'application/json',
			Accept: 'application/json',
		},
		body: JSON.stringify({
			model: configuration.model,
			messages: [{ role: 'user', content: prompt }],
		}),
		signal: AbortSignal.timeout(120000),
	});
	if (!response.ok) {
		throw new Error(vscode.l10n.t('SVN AI service returned HTTP {0}.', response.status));
	}

	const payload: unknown = await response.json();
	if (typeof payload !== 'object' || payload === null || !('choices' in payload) || !Array.isArray(payload.choices)) {
		throw new Error(vscode.l10n.t('SVN AI service returned an invalid response.'));
	}

	const firstChoice: unknown = payload.choices[0];
	if (typeof firstChoice !== 'object' || firstChoice === null || !('message' in firstChoice)) {
		throw new Error(vscode.l10n.t('SVN AI service did not return a commit message.'));
	}
	const message = firstChoice.message;
	if (typeof message !== 'object' || message === null || !('content' in message) || typeof message.content !== 'string' || !message.content.trim()) {
		throw new Error(vscode.l10n.t('SVN AI service did not return a commit message.'));
	}

	return message.content.trim();
}

async function getAiConfiguration(context: vscode.ExtensionContext): Promise<AiConfiguration> {
	const configuration = vscode.workspace.getConfiguration('kostal-compile-commands');
	return {
		baseUrl: configuration.get<string>('ai.baseUrl') ?? defaultBaseUrl,
		model: configuration.get<string>('ai.model') ?? '',
		apiKey: await context.secrets.get(aiApiKeySecret),
	};
}

async function setAiApiKey(context: vscode.ExtensionContext): Promise<void> {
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

	await context.secrets.store(aiApiKeySecret, apiKey.trim());
	void vscode.window.showInformationMessage(vscode.l10n.t('SVN AI API key saved securely.'));
}

async function setAiModel(context: vscode.ExtensionContext): Promise<void> {
	const configuration = vscode.workspace.getConfiguration('kostal-compile-commands');
	const baseUrl = configuration.get<string>('ai.baseUrl') ?? defaultBaseUrl;
	const modelApiKey = await context.secrets.get(aiApiKeySecret);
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

		const currentModel = configuration.get<string>('ai.model') ?? '';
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

		await configuration.update('ai.model', selected.label, vscode.ConfigurationTarget.Global);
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

async function removeAiApiKey(context: vscode.ExtensionContext): Promise<void> {
	await context.secrets.delete(aiApiKeySecret);
	void vscode.window.showInformationMessage(vscode.l10n.t('SVN AI API key removed.'));
}
