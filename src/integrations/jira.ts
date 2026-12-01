import * as vscode from 'vscode';

const jiraPageSize = 100;
const jiraRequestTimeoutMs = 30000;

interface JiraIssue {
	id: string;
	key: string;
	fields: {
		summary: string;
		description?: unknown;
		project: { key: string; name: string };
		issuetype: { name: string };
		status: { name: string };
		updated: string;
	};
}

interface JiraSearchPage {
	startAt: number;
	maxResults: number;
	total: number;
	issues: JiraIssue[];
}

interface JiraConfiguration {
	apiUrl: string;
	token: string;
}

export interface JiraInputIssue {
	key: string;
	summary: string;
	description: string;
	project: string;
	status: string;
	updated: string;
}

export async function pickRecentParticipatedJiraIssue(): Promise<string | undefined> {
	const issues = await vscode.window.withProgress({
		location: vscode.ProgressLocation.Notification,
		title: vscode.l10n.t('Loading Jira issues you participated in during the last 30 days'),
		cancellable: false,
	}, () => fetchRecentParticipatedIssues());

	if (issues.length === 0) {
		void vscode.window.showInformationMessage(vscode.l10n.t('No Jira issues you participated in during the last 30 days were found.'));
		return undefined;
	}

	const selected = await vscode.window.showQuickPick(issues.map((issue) => ({
		label: issue.key,
		description: issue.summary,
		detail: `${issue.project} | ${issue.status}${issue.description ? `\n${issue.description}` : ''}`,
		issue,
	})), {
		placeHolder: vscode.l10n.t('Select a Jira issue to add to the SVN commit message'),
		matchOnDescription: true,
		matchOnDetail: true,
	});
	if (!selected) {
		return undefined;
	}

	return [
		`Issue: ${selected.issue.key}`,
		`Summary: ${selected.issue.summary}`,
		`Description: ${selected.issue.description || vscode.l10n.t('No Jira description provided.')}`,
	].join('\n');
}

export async function fetchRecentParticipatedIssues(): Promise<JiraInputIssue[]> {
	const configuration = getJiraConfiguration();
	const issues = await fetchIssuesByJql(
		configuration,
		'issueFunction in commented("by currentUser() after -30d") OR assignee = currentUser() OR reporter = currentUser() ORDER BY updated DESC',
	);
	return issues.map((issue) => ({
			key: issue.key,
			summary: issue.fields.summary,
			description: getDescriptionText(issue.fields.description),
			project: issue.fields.project.name,
			status: issue.fields.status.name,
			updated: issue.fields.updated,
		} satisfies JiraInputIssue));
}

async function fetchIssuesByJql(configuration: JiraConfiguration, jql: string): Promise<JiraIssue[]> {
	const issues: JiraIssue[] = [];
	let startAt = 0;
	let total = 0;
	do {
		const page = await jiraRequest<JiraSearchPage>(configuration, '/search', {
			jql,
			startAt: String(startAt),
			maxResults: String(jiraPageSize),
		fields: 'summary,description,project,issuetype,status,updated',
		});
		issues.push(...page.issues);
		total = page.total;
		startAt += page.issues.length;
		if (page.issues.length === 0) {
			break;
		}
	} while (startAt < total);
	return issues;
}

function getJiraConfiguration(): JiraConfiguration {
	const configuration = vscode.workspace.getConfiguration('kostal-compile-commands');
	const baseUrl = (configuration.get<string>('jira.baseUrl') ?? 'https://jira.kostal.com').replace(/\/+$/, '');
	const apiVersion = configuration.get<string>('jira.apiVersion') ?? '2';
	const token = process.env.JIRA_PERSONAL_TOKEN?.trim();
	if (!token) {
		throw new Error(vscode.l10n.t('The JIRA_PERSONAL_TOKEN environment variable is not set.'));
	}
	if (!/^\d+$/.test(apiVersion)) {
		throw new Error(vscode.l10n.t('The Jira API version must be a number.'));
	}
	return { apiUrl: `${baseUrl}/rest/api/${apiVersion}`, token };
}

async function jiraRequest<T>(configuration: JiraConfiguration, endpoint: string, parameters?: Record<string, string>): Promise<T> {
	const url = new URL(`${configuration.apiUrl}${endpoint}`);
	if (parameters) {
		url.search = new URLSearchParams(parameters).toString();
	}
	const response = await fetch(url, {
		headers: {
			Authorization: `Bearer ${configuration.token}`,
			Accept: 'application/json',
		},
		signal: AbortSignal.timeout(jiraRequestTimeoutMs),
	});
	if (!response.ok) {
		throw new Error(vscode.l10n.t('Jira request failed: HTTP {0} {1}', response.status, response.statusText));
	}
	return await response.json() as T;
}

function getDescriptionText(description: unknown): string {
	if (typeof description === 'string') {
		return description.trim();
	}
	if (typeof description !== 'object' || description === null) {
		return '';
	}
	if ('text' in description && typeof description.text === 'string') {
		return description.text;
	}
	if ('content' in description && Array.isArray(description.content)) {
		return description.content.map(getDescriptionText).filter(Boolean).join('\n').trim();
	}
	return '';
}
