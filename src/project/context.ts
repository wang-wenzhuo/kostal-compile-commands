import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { EclipseAnalyzer } from './eclipseAnalyzer';
import type { EclipseBuildConfiguration, EclipseBuildTarget, EclipseProjectConfig } from './eclipseAnalyzer';

const SELECTED_TARGET_KEY = 'kostal-compile-commands.selectedTarget';
const SELECTED_CONFIGURATION_KEY = 'kostal-compile-commands.selectedConfiguration';

let projectConfig: EclipseProjectConfig | undefined;
let selectedTarget: EclipseBuildTarget | undefined;
let selectedConfiguration: EclipseBuildConfiguration | undefined;
let workspaceState: vscode.Memento | undefined;

export function initializeProjectContext(state: vscode.Memento): void {
	workspaceState = state;
}

export function getSelectedTarget(): EclipseBuildTarget | undefined {
	return selectedTarget;
}

export function setSelectedTarget(target: EclipseBuildTarget): void {
	selectedTarget = target;
	void workspaceState?.update(SELECTED_TARGET_KEY, target.name);
}

export function getSelectedConfiguration(): EclipseBuildConfiguration | undefined {
	return selectedConfiguration;
}

export function setSelectedConfiguration(configuration: EclipseBuildConfiguration): void {
	selectedConfiguration = configuration;
	void workspaceState?.update(SELECTED_CONFIGURATION_KEY, configuration.id);
}

export function getActiveEclipseWorkspaceFolder(): vscode.WorkspaceFolder | undefined {
	const eligibleWorkspaceFolders = getEclipseWorkspaceFolders();
	const activeWorkspaceFolder = vscode.window.activeTextEditor
		? vscode.workspace.getWorkspaceFolder(vscode.window.activeTextEditor.document.uri)
		: undefined;
	return activeWorkspaceFolder && eligibleWorkspaceFolders.includes(activeWorkspaceFolder)
		? activeWorkspaceFolder
		: eligibleWorkspaceFolders[0];
}

export function getEclipseWorkspaceFolders(): readonly vscode.WorkspaceFolder[] {
	return (vscode.workspace.workspaceFolders ?? []).filter(({ uri }) =>
		fs.existsSync(path.join(uri.fsPath, '.project')) && fs.existsSync(path.join(uri.fsPath, '.cproject')),
	);
}

export async function loadProjectConfig(refresh = false): Promise<EclipseProjectConfig | undefined> {
	if (projectConfig && !refresh) {
		return projectConfig;
	}
	try {
		const workspaceFolder = getActiveEclipseWorkspaceFolder();
		if (!workspaceFolder) {
			return undefined;
		}
		const environment = vscode.workspace
			.getConfiguration('kostal-compile-commands', workspaceFolder.uri)
			.get<Record<string, string>>('environment', {});
		projectConfig = await new EclipseAnalyzer(workspaceFolder.uri.fsPath).analyze(environment);
		const savedTarget = workspaceState?.get<string | { name: string }>(SELECTED_TARGET_KEY);
		const savedTargetName = typeof savedTarget === 'string' ? savedTarget : savedTarget?.name;
		selectedTarget = projectConfig.targets.find((target) => target.name === savedTargetName)
			?? projectConfig.targets[0];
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
