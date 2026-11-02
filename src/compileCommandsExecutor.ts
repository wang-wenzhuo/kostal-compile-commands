import * as path from 'node:path';
import {
	generateCompileCommands,
	getDefaultCompileCommandsPaths,
} from './compileCommands';
import { Executor } from './executor';
import type { EclipseBuildConfiguration, EclipseProjectConfig } from './eclipseAnalyzer';

const COMPILE_COMMANDS_TARGET = 'all_rebuild';
const COMPILE_COMMANDS_VERBOSE = true;

export class CompileCommandsExecutor extends Executor {
	constructor(
		private readonly project: EclipseProjectConfig,
		configuration: EclipseBuildConfiguration,
		private readonly makePath: string,
	) {
		super(project.rootDirectory, configuration);
	}

	async generate(
		configuration = this.configuration,
		onStage?: (stage: '指令生成' | '指令解析中' | '完成') => void,
		cancellation?: AbortSignal,
	): Promise<number> {
		const buildPath = resolveBuildPath(this.project.rootDirectory, configuration.build.buildPath);
		const targetName = COMPILE_COMMANDS_TARGET;
		const makeArguments = createMakeArguments(targetName, configuration.environment.MAKE_BUILDMODE?.value);
		const paths = getDefaultCompileCommandsPaths(buildPath, this.project.rootDirectory);

		onStage?.('指令生成');
		await this.executeScript('make.exe', {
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

		onStage?.('指令解析中');
		const entries = await generateCompileCommands(paths.input, paths.output, paths.projectDirectory, cancellation);
		onStage?.('完成');
		return entries.length;
	}
}

function resolveBuildPath(projectDirectory: string, buildPath?: string): string {
	if (!buildPath) {
		throw new Error('Selected Eclipse configuration does not define a buildPath');
	}
	const resolved = buildPath.replace(/\$\{ProjDirPath\}/gi, projectDirectory);
	return path.resolve(projectDirectory, resolved);
}

function createMakeArguments(targetName: string, buildModeValue?: string): string[] {
	const now = new Date();
	const year = String(now.getFullYear()).slice(-2);
	const buildMode = buildModeValue?.split(/[;:]/)[0] || 'release';
	const argumentsList = [
		'--dry-run',
		'--always-make',
		'--no-builtin-rules',
		`--jobs=${process.env.NUMBER_OF_PROCESSORS || '1'}`,
		'--warn-undefined-variables',
		`TARGETNAME=CDU_SYS_${buildMode}_APPL`,
		`YEAR=${year}`,
		`MONTH=${String(now.getMonth() + 1).padStart(2, '0')}`,
		`DAY=${String(now.getDate()).padStart(2, '0')}`,
		`HOUR=${String(now.getHours()).padStart(2, '0')}`,
		`MIN=${String(now.getMinutes()).padStart(2, '0')}`,
	];

	if (!/^qac_.*$|^astree_.*$/.test(targetName)) {
		argumentsList.push('--output-sync=line');
	}
	argumentsList.push(targetName);
	return argumentsList;
}
