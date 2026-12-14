import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	generateCompileCommands,
	getDefaultCompileCommandsPaths,
} from './parser';
import type { CompilerType } from './parser';
import {
	discoverStubHeaderNames,
	filterEntriesForClangd,
	buildClangdConfig,
	upsertClangdConfig,
	writeStubHeaders,
} from './clangdCompatibility';
import { Executor } from '../build/scriptExecutor';
import { BuildExecutor } from '../build/executor';
import type { EclipseBuildConfiguration, EclipseProjectConfig } from '../project/eclipseAnalyzer';
import { clangdInstalled, c_cppInstalled, configureClangdCompileCommands, configureCppToolsCompileCommands } from '../integrations/editorExtensions';

const COMPILE_COMMANDS_TARGET = 'all_rebuild';
const COMPILE_COMMANDS_VERBOSE = true;

export const STAGE_GENERATING = 'Generating compile commands';
export const STAGE_CLEANLISTS = 'Running build target: cleanlists';
export const STAGE_PREPARELISTS = 'Running build target: preparelists';
export const STAGE_BUILD_TARGET = 'Running build target: all_rebuild';
export const STAGE_PARSING = 'Parsing compile commands';
export const STAGE_CLANGD_COMPATIBILITY = 'Clangd compatibility processing';
export const STAGE_COMPLETE = 'Complete';

export type CompileCommandsStage =
	| typeof STAGE_GENERATING
	| typeof STAGE_CLEANLISTS
	| typeof STAGE_PREPARELISTS
	| typeof STAGE_BUILD_TARGET
	| typeof STAGE_PARSING
	| typeof STAGE_CLANGD_COMPATIBILITY
	| typeof STAGE_COMPLETE;

export type CompileCommandsInfoKey = 'excluded' | 'stubsCreated' | 'noHeaders' | 'userConfig' | 'c_cpp';

export interface CompileCommandsCompatibilityOptions {
	compiler: CompilerType;
	clangdVariant: {
		enable: boolean;
		exclude: string[];
		outputSubdir: string;
	};
	stubs: {
		enable: boolean;
		dir: string;
		headerPatterns: string[];
	};
	formatInfo: (key: CompileCommandsInfoKey, count?: number) => string;
}

export function formatInfo(key: CompileCommandsInfoKey, count?: number): string {
	const messages: Record<CompileCommandsInfoKey, () => string> = {
		excluded: () => vscode.l10n.t('Excluded {0} entries for clangd.', count ?? 0),
		stubsCreated: () => vscode.l10n.t('Prepared {0} clangd stub headers.', count ?? 0),
		noHeaders: () => vscode.l10n.t('No matching headers were found for clangd stubs.'),
		userConfig: () => vscode.l10n.t('A user-owned .clangd file was preserved; add the stub directory with -iquote manually.'),
		c_cpp: () => vscode.l10n.t('Configured compile_commands.json for the C/C++ extension.'),
	};
	return messages[key]();
}

export class CompileCommandsExecutor extends Executor {
	constructor(
		private readonly project: EclipseProjectConfig,
		configuration: EclipseBuildConfiguration,
		private readonly makePath: string,
		private readonly compatibilityOptions: CompileCommandsCompatibilityOptions,
	) {
		super(project.rootDirectory, configuration);
	}

	async generate(
		configuration = this.configuration,
		onStage?: (stage: CompileCommandsStage) => void,
		cancellation?: AbortSignal,
		onInfo?: (message: string) => void,
		onWarning?: (message: string) => void,
		onCompileCommandsPath?: (path: string) => void,
	): Promise<number> {
		const buildPath = resolveBuildPath(this.project.rootDirectory, configuration.build.buildPath);
		const targetName = COMPILE_COMMANDS_TARGET;
		const makeArguments = createMakeArguments(targetName, configuration.environment.MAKE_BUILDMODE?.value);
		const paths = getDefaultCompileCommandsPaths(buildPath, this.project.rootDirectory);

		onStage?.(STAGE_GENERATING);
		const buildExecutor = new BuildExecutor(this.project, configuration);
		for (const target of ['cleanlists', 'preparelists']) {
			onStage?.(target === 'cleanlists' ? STAGE_CLEANLISTS : STAGE_PREPARELISTS);
			const { cwd, env } = buildExecutor.getExecutionOptions({ name: target });
			await this.executeScript('make.bat', {
				args: createMakeArguments(target, configuration.environment.MAKE_BUILDMODE?.value, false),
				cwd,
				pathPrefix: this.makePath,
				environment: {
					...env,
					MAKE_BUILDMODE: configuration.environment.MAKE_BUILDMODE?.value?.split(/[;:]/)[0] || 'release',
					MAKE_DOCKER: 'OFF',
					MAKE_QAC: 'OFF',
					MAKE_TARGET: target,
					MAKE_VERBOSE: COMPILE_COMMANDS_VERBOSE ? 'ON' : 'OFF',
				},
				cancellation,
				onOutput: (stream, text) => {
					if (stream === 'stderr') {
						console.error(text);
					} else {
						console.log(text);
					}
				},
			});
		}

		onStage?.(STAGE_BUILD_TARGET);
		const result = await this.executeScript('make.exe', {
			args: makeArguments,
			cwd: buildPath,
			pathPrefix: this.makePath,
			environment: {
				MAKE_BUILDMODE: configuration.environment.MAKE_BUILDMODE?.value?.split(/[;:]/)[0] || 'release',
				MAKE_DOCKER: 'OFF',
				MAKE_QAC: 'OFF',
				MAKE_TARGET: targetName,
				MAKE_VERBOSE: COMPILE_COMMANDS_VERBOSE ? 'ON' : 'OFF',
			},
			outputFile: paths.input,
			cancellation,
			onOutput: (stream, text) => {
				if (stream === 'stderr') {
					console.error(text);
				} else {
					console.log(text);
				}
			},
		});

		if (result.code !== 0) {
			throw new Error(vscode.l10n.t(`Make command failed with exit code ${0}. Please check the output file at ${1} for details.`, result.code, paths.input));
		}

		return this.parseExisting(configuration, onStage, cancellation, onInfo, onWarning, onCompileCommandsPath);
	}

	async parseExisting(
		configuration = this.configuration,
		onStage?: (stage: CompileCommandsStage) => void,
		cancellation?: AbortSignal,
		onInfo?: (message: string) => void,
		onWarning?: (message: string) => void,
		onCompileCommandsPath?: (path: string) => void,
	): Promise<number> {
		const buildPath = resolveBuildPath(this.project.rootDirectory, configuration.build.buildPath);
		const paths = getDefaultCompileCommandsPaths(buildPath, this.project.rootDirectory);
		onStage?.(STAGE_PARSING);
		const { compiler } = this.compatibilityOptions;
		const entries = await generateCompileCommands(
			paths.input,
			paths.output,
			paths.projectDirectory,
			buildPath,
			compiler,
			cancellation,
		);
		if (await clangdInstalled()) {
			return this.processEntries(paths.output, entries, onStage, onInfo, onWarning, onCompileCommandsPath);
		} else if (await c_cppInstalled()) {
			await configureCppToolsCompileCommands(this.project.rootDirectory, paths.output);
			onInfo?.(this.formatInfo('c_cpp'));
			return entries.length;
		} else {
			return entries.length;
		}
	}

	private async processEntries(
		outputPath: string,
		entries: Awaited<ReturnType<typeof generateCompileCommands>>,
		onStage?: (stage: CompileCommandsStage) => void,
		onInfo?: (message: string) => void,
		onWarning?: (message: string) => void,
		onCompileCommandsPath?: (path: string) => void,
	): Promise<number> {
		const { clangdVariant, stubs } = this.compatibilityOptions;
		if (clangdVariant.enable || stubs.enable) {
			onStage?.(STAGE_CLANGD_COMPATIBILITY);
		}
		const clangdEntries = clangdVariant.enable
			? filterEntriesForClangd(entries, clangdVariant.exclude)
			: { kept: entries, excluded: [] };

		let _variantPath: string | undefined;
		if (clangdVariant.enable) {
			const variantDirectory = path.join(path.dirname(outputPath), clangdVariant.outputSubdir);
			await fs.mkdir(variantDirectory, { recursive: true });
			const variantPath = path.join(variantDirectory, path.basename(outputPath));
			await fs.writeFile(
				variantPath,
				JSON.stringify(clangdEntries.kept, null, 2),
				'utf8',
			);
			_variantPath = variantPath;
			onCompileCommandsPath?.(variantPath);
			if (clangdEntries.excluded.length > 0) {
				onInfo?.(this.formatInfo('excluded', clangdEntries.excluded.length));
			}
		} else {
			_variantPath = outputPath;
			onCompileCommandsPath?.(outputPath);
		}

		if (stubs.enable) {
			const headerNames = await discoverStubHeaderNames(clangdEntries.kept, stubs.headerPatterns);
			if (headerNames.length === 0) {
				onInfo?.(this.formatInfo('noHeaders'));
			} else {
				const stubDirectory = path.resolve(this.project.rootDirectory, stubs.dir);
				await writeStubHeaders(headerNames, stubDirectory);
				onInfo?.(this.formatInfo('stubsCreated', headerNames.length));
				const configResult = await upsertClangdConfig(
					this.project.rootDirectory,
					buildClangdConfig(path.relative(this.project.rootDirectory, stubDirectory)),
				);
				if (configResult === 'skipped-user-file') {
					onWarning?.(this.formatInfo('userConfig'));
				}
			}
		}

		onStage?.(STAGE_COMPLETE);
		await configureClangdCompileCommands(this.project.rootDirectory, path.dirname(_variantPath));
		return clangdVariant.enable ? clangdEntries.kept.length : entries.length;
	}

	private formatInfo(key: CompileCommandsInfoKey, count?: number): string {
		return this.compatibilityOptions.formatInfo(key, count);
	}
}

export function resolveBuildPath(projectDirectory: string, buildPath?: string): string {
	if (!buildPath) {
		throw new Error(vscode.l10n.t('Selected Eclipse configuration does not define a build path'));
	}
	const resolved = buildPath.replace(/\$\{ProjDirPath\}/gi, projectDirectory);
	return path.resolve(projectDirectory, resolved);
}

function createMakeArguments(targetName: string, buildModeValue?: string, dryRun = true): string[] {
	const now = new Date();
	const year = String(now.getFullYear()).slice(-2);
	const buildMode = buildModeValue?.split(/[;:]/)[0] || 'release';
	const argumentsList = [
		'--always-make',
		'--no-builtin-rules',
		'--keep-going',
		'--ignore-errors',
		`--jobs=${process.env.NUMBER_OF_PROCESSORS || '1'}`,
		'--warn-undefined-variables',
		`TARGETNAME=CDU_SYS_${buildMode}_APPL`,
		`YEAR=${year}`,
		`MONTH=${String(now.getMonth() + 1).padStart(2, '0')}`,
		`DAY=${String(now.getDate()).padStart(2, '0')}`,
		`HOUR=${String(now.getHours()).padStart(2, '0')}`,
		`MIN=${String(now.getMinutes()).padStart(2, '0')}`,
	];
	if (dryRun) {
		argumentsList.push('--dry-run');
	}

	if (!/^qac_.*$|^astree_.*$/.test(targetName)) {
		argumentsList.push('--output-sync=line');
	}
	argumentsList.push(targetName);
	return argumentsList;
}
