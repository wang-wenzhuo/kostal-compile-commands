import * as fs from 'node:fs/promises';
import * as path from 'node:path';

const DEFAULT_PROJECT_DIRECTORY = 'D:\\svn-local\\Chery\\V3X\\P09120_CDU\\Appl\\trunk';

interface XmlNode {
	name: string;
	attributes: Record<string, string>;
	children: XmlNode[];
	text?: string;
}

export interface EclipseEnvironmentVariable {
	value?: string;
	operation?: string;
	delimiter?: string;
}

export interface EclipseBuildConfiguration {
	id: string;
	name: string;
	description?: string;
	artifactName?: string;
	build: {
		command?: string;
		arguments?: string;
		buildPath?: string;
		cleanBuildTarget?: string;
		incrementalBuildTarget?: string;
		outputPaths: string[];
	};
	environment: Record<string, EclipseEnvironmentVariable>;
}

export interface EclipseBuildTarget {
	name: string;
	path: string;
	command?: string;
	arguments?: string;
}

export interface EclipseProjectConfig {
	rootDirectory: string;
	projectName: string;
	builders: Array<{ name: string; triggers?: string }>;
	natures: string[];
	configurations: EclipseBuildConfiguration[];
	targets: EclipseBuildTarget[];
}

/** Reads Eclipse CDT project metadata and combines it into a usable config. */
export class EclipseAnalyzer {
	constructor(private readonly projectDirectory = DEFAULT_PROJECT_DIRECTORY) {}

async analyze(environmentOverrides: Record<string, string> = {}): Promise<EclipseProjectConfig> {
		const [projectXml, cprojectXml, preferences] = await Promise.all([
			fs.readFile(path.join(this.projectDirectory, '.project'), 'utf8'),
			fs.readFile(path.join(this.projectDirectory, '.cproject'), 'utf8'),
			fs.readFile(path.join(this.projectDirectory, 'org.eclipse.cdt.core.prefs'), 'utf8'),
		]);

		const project = parseXml(projectXml);
		const cproject = parseXml(cprojectXml);
		const preferenceScopes = parsePreferences(preferences);
		const buildTargets = findFirst(cproject, 'buildTargets');
		const projectDescription = findFirst(project, 'projectDescription');
		if (!projectDescription) {
			throw new Error('Invalid Eclipse project: missing projectDescription');
		}

		const configurations = findAll(cproject, 'cconfiguration').map((cconfiguration) => {
			const id = cconfiguration.attributes.id;
			const config = findFirst(cconfiguration, 'configuration');
			if (!id || !config) {
				throw new Error('Invalid Eclipse CDT project: configuration is missing its id or definition');
			}

			const builder = findFirst(config, 'builder');
			const outputPaths = findAll(config, 'entry')
				.filter((entry) => entry.attributes.kind === 'outputPath')
				.map((entry) => entry.attributes.name)
				.filter((entry): entry is string => Boolean(entry));

			return {
				id,
				name: config.attributes.name ?? id,
				description: config.attributes.description || undefined,
				artifactName: config.attributes.artifactName || undefined,
				build: {
					command: builder?.attributes.command,
					arguments: builder?.attributes.arguments,
					buildPath: builder?.attributes.buildPath,
					cleanBuildTarget: builder?.attributes.cleanBuildTarget,
					incrementalBuildTarget: builder?.attributes.incrementalBuildTarget,
					outputPaths,
				},
				environment: mergeEnvironment(
					preferenceScopes,
					[id, config.attributes.id ?? id],
					environmentOverrides,
				),
			};
		});

		return {
			rootDirectory: this.projectDirectory,
			projectName: findFirst(projectDescription, 'name')?.text ?? '',
			builders: findAll(findFirst(projectDescription, 'buildSpec') ?? projectDescription, 'buildCommand')
				.map((command) => ({
					name: findFirst(command, 'name')?.text ?? '',
					triggers: findFirst(command, 'triggers')?.text,
				}))
				.filter((builder) => builder.name.length > 0),
			natures: findAll(findFirst(projectDescription, 'natures') ?? projectDescription, 'nature')
				.map((nature) => nature.text ?? '')
				.filter(Boolean),
			configurations,
			targets: buildTargets ? findAll(buildTargets, 'target').map((target) => ({
				name: target.attributes.name ?? '',
				path: target.attributes.path ?? '',
				command: findFirst(target, 'buildCommand')?.text,
				arguments: findFirst(target, 'buildArguments')?.text,
			})).filter((target) => target.name.length > 0) : [],
		};
	}
}

function parseXml(xml: string): XmlNode {
	const document: XmlNode = { name: '#document', attributes: {}, children: [] };
	const stack = [document];
	const tokens = xml.match(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<[^>]+>|[^<]+/g) ?? [];

	for (const token of tokens) {
		if (token.startsWith('<!--') || token.startsWith('<?') || token.startsWith('<!')) {
			continue;
		}
		if (token.startsWith('</')) {
			stack.pop();
			continue;
		}
		if (!token.startsWith('<')) {
			const current = stack[stack.length - 1];
			current.text = (current.text ?? '') + decodeXml(token);
			continue;
		}

		const openingTag = token.match(/^<\s*([^\s/>]+)([\s\S]*?)\s*\/?>$/);
		if (!openingTag) {
			continue;
		}
		const node: XmlNode = {
			name: openingTag[1],
			attributes: parseAttributes(openingTag[2]),
			children: [],
		};
		stack[stack.length - 1].children.push(node);
		if (!/\/\s*>$/.test(token)) {
			stack.push(node);
		}
	}

	return document;
}

function parseAttributes(source: string): Record<string, string> {
	const attributes: Record<string, string> = {};
	const attributePattern = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
	for (const match of source.matchAll(attributePattern)) {
		attributes[match[1]] = decodeXml(match[3] ?? match[4] ?? '');
	}
	return attributes;
}

function decodeXml(value: string): string {
	return value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (entity, name: string) => {
		if (name[0] === '#') {
			const codePoint = name[1].toLowerCase() === 'x'
				? Number.parseInt(name.slice(2), 16)
				: Number.parseInt(name.slice(1), 10);
			return String.fromCodePoint(codePoint);
		}
		return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[name.toLowerCase()];
	});
}

function findFirst(node: XmlNode, name: string): (XmlNode & { text?: string }) | undefined {
	if (node.name === name) {
		return node;
	}
	for (const child of node.children) {
		const match = findFirst(child, name);
		if (match) {
			return match;
		}
	}
	return undefined;
}

function findAll(node: XmlNode, name: string): Array<XmlNode & { text?: string }> {
	const matches: Array<XmlNode & { text?: string }> = [];
	if (node.name === name) {
		matches.push(node);
	}
	for (const child of node.children) {
		matches.push(...findAll(child, name));
	}
	return matches;
}

function parsePreferences(contents: string): Map<string, Map<string, EclipseEnvironmentVariable>> {
	const scopes = new Map<string, Map<string, EclipseEnvironmentVariable>>();
	for (const line of contents.split(/\r?\n/)) {
		const separator = line.indexOf('=');
		if (separator < 0 || line.startsWith('#') || line.startsWith('!')) {
			continue;
		}
		const key = unescapePreference(line.slice(0, separator));
		const value = unescapePreference(line.slice(separator + 1));
		const match = key.match(/^environment\/project\/([^/]+)\/([^/]+)\/(delimiter|operation|value)$/);
		if (!match) {
			continue;
		}

		const [, scopeId, variableName, field] = match;
		let variables = scopes.get(scopeId);
		if (!variables) {
			variables = new Map();
			scopes.set(scopeId, variables);
		}
		const setting = variables.get(variableName) ?? {};
		if (field === 'value') {
			setting.value = value;
		} else if (field === 'operation') {
			setting.operation = value;
		} else {
			setting.delimiter = value;
		}
		variables.set(variableName, setting);
	}
	return scopes;
}

function unescapePreference(value: string): string {
	return value.replace(/\\(u[\da-fA-F]{4}|.)/g, (_match, escaped: string) => {
		if (escaped[0] === 'u') {
			return String.fromCharCode(Number.parseInt(escaped.slice(1), 16));
		}
		return ({ t: '\t', n: '\n', r: '\r', f: '\f' } as Record<string, string>)[escaped] ?? escaped;
	});
}

function mergeEnvironment(
	scopes: Map<string, Map<string, EclipseEnvironmentVariable>>,
	configurationIds: string[],
	overrides: Record<string, string>,
): Record<string, EclipseEnvironmentVariable> {
	const environment: Record<string, EclipseEnvironmentVariable> = {};
	const applicableScopes = [...scopes.entries()]
		.filter(([scopeId]) => configurationIds.some((configurationId) =>
			configurationId === scopeId || configurationId.startsWith(`${scopeId}.`),
		))
		.sort(([left], [right]) => left.length - right.length);

	for (const [, variables] of applicableScopes) {
		for (const [name, setting] of variables) {
			environment[name] = { ...environment[name], ...setting };
		}
	}
	for (const [name, value] of Object.entries(overrides)) {
		environment[name] = { ...environment[name], value };
	}
	for (const setting of Object.values(environment)) {
		if (!setting.value) {
			continue;
		}
		setting.value = setting.value.replace(/\$\{([^}]+)\}/g, (placeholder, name: string) => {
			const replacement = environment[name]?.value;
			return replacement === undefined ? placeholder : replacement;
		});
	}
	return environment;
}
