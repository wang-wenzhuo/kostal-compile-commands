import { spawn, type ChildProcessByStdio } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Readable } from 'node:stream';
import type { EclipseBuildConfiguration, EclipseEnvironmentVariable } from '../project/eclipseAnalyzer';

export interface ScriptExecutionOptions {
	args?: string[];
	cwd?: string;
	environment?: NodeJS.ProcessEnv;
	pathPrefix?: string;
	shell?: boolean;
	outputFile?: string;
	cancellation?: AbortSignal;
	outputEncoding?: BufferEncoding;
	onOutput?: (stream: 'stdout' | 'stderr', text: string) => void;
}

export interface ScriptExecutionResult {
	code: number;
	signal: NodeJS.Signals | null;
}

/** Base executor that prepares a configuration-specific environment and runs scripts. */
export abstract class Executor {
	protected constructor(
		protected readonly projectDirectory: string,
		protected readonly configuration: EclipseBuildConfiguration,
		protected readonly baseEnvironment: NodeJS.ProcessEnv = process.env,
	) {}

	protected createEnvironment(extraEnvironment: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
		const environment: NodeJS.ProcessEnv = { ...this.baseEnvironment };

		for (const [name, setting] of Object.entries(this.configuration.environment)) {
			this.applyEnvironmentVariable(environment, name, setting);
		}
		Object.assign(environment, extraEnvironment);

		return environment;
	}

	protected executeScript(scriptPath: string, options: ScriptExecutionOptions = {}): Promise<ScriptExecutionResult> {
		const cwd = options.cwd ?? this.projectDirectory;
		const hasPath = path.isAbsolute(scriptPath) || scriptPath.includes('/') || scriptPath.includes('\\');
		const resolvedScriptPath = hasPath ? path.resolve(cwd, scriptPath) : scriptPath;
		const scriptExtension = path.extname(resolvedScriptPath).toLowerCase();
		const useShell = options.shell ?? (process.platform === 'win32' && ['.bat', '.cmd'].includes(scriptExtension));
		const outputFileDescriptor = options.outputFile
			? openOutputFile(options.outputFile, cwd)
			: undefined;
		const environment = this.createEnvironment(options.environment);
		if (options.pathPrefix) {
			const pathKey = Object.keys(environment).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
			environment[pathKey] = [options.pathPrefix, environment[pathKey]].filter(Boolean).join(path.delimiter);
		}
		const child = spawn(resolvedScriptPath, options.args ?? [], {
			cwd,
			env: environment,
			stdio: ['ignore', 'pipe', 'pipe'],
			shell: useShell,
			windowsHide: true,
		});
		return collectExecutionResult(child, options, outputFileDescriptor, options.cancellation);
	}

	private applyEnvironmentVariable(
		environment: NodeJS.ProcessEnv,
		name: string,
		setting: EclipseEnvironmentVariable,
	): void {
		const key = Object.keys(environment).find((candidate) => candidate.toLowerCase() === name.toLowerCase()) ?? name;
		const delimiter = setting.delimiter ?? path.delimiter;
		const configuredValue = expandVariables(setting.value ?? '', environment);
		const currentValue = environment[key] ?? '';

		switch (setting.operation?.toLowerCase()) {
		case 'remove': {
			const valuesToRemove = new Set(configuredValue.split(delimiter).filter(Boolean));
			const remaining = currentValue.split(delimiter).filter((value) => value && !valuesToRemove.has(value));
			if (remaining.length > 0) {
				environment[key] = remaining.join(delimiter);
			} else {
				delete environment[key];
			}
			break;
		}
		case 'append':
			environment[key] = joinEnvironmentValues(currentValue, configuredValue, delimiter);
			break;
		case 'prepend':
			environment[key] = joinEnvironmentValues(configuredValue, currentValue, delimiter);
			break;
		case 'replace':
		default:
			environment[key] = configuredValue;
			break;
		}
	}
}

function expandVariables(value: string, environment: NodeJS.ProcessEnv): string {
	return value.replace(/\$\{([^}]+)\}/g, (placeholder, name: string) => {
		const match = Object.entries(environment).find(([key]) => key.toLowerCase() === name.toLowerCase());
		return match?.[1] ?? placeholder;
	});
}

function joinEnvironmentValues(left: string, right: string, delimiter: string): string {
	return [left, right].filter(Boolean).join(delimiter);
}

function collectExecutionResult(
	child: ChildProcessByStdio<null, Readable, Readable>,
	options: ScriptExecutionOptions,
	outputFileDescriptor?: number,
	cancellation?: AbortSignal,
): Promise<ScriptExecutionResult> {
	const encoding = options.outputEncoding ?? 'utf8';
	child.stdout.setEncoding(encoding);
	child.stderr.setEncoding(encoding);
	child.stdout.on('data', (text: string) => forwardOutput('stdout', text, options, outputFileDescriptor));
	child.stderr.on('data', (text: string) => forwardOutput('stderr', text, options, outputFileDescriptor));
	let outputFileClosed = false;
	const closeOutput = () => {
		if (!outputFileClosed) {
			closeOutputFile(outputFileDescriptor);
			outputFileClosed = true;
		}
	};

	return new Promise((resolve, reject) => {
		let cancelled = cancellation?.aborted ?? false;
		const terminate = () => {
			cancelled = true;
			child.kill();
		};
		const cancellationListener = () => terminate();
		cancellation?.addEventListener('abort', cancellationListener, { once: true });
		if (cancelled) {
			terminate();
		}
		const cleanup = () => {
			cancellation?.removeEventListener('abort', cancellationListener);
			closeOutput();
		};

		child.once('error', (error) => {
			cleanup();
			if (cancelled) {
				reject(new Error('Script execution cancelled'));
			} else {
				reject(error);
			}
		});
		child.once('close', (code, signal) => {
			cleanup();
			if (cancelled) {
				reject(new Error('Script execution cancelled'));
				return;
			}
			if (code === 0) {
				resolve({ code, signal });
				return;
			}
			reject(new Error(`Script exited with code ${code ?? 'unknown'}${signal ? ` (signal ${signal})` : ''}`));
		});
	});
}

function openOutputFile(outputPath: string, cwd: string): number {
	const resolvedPath = path.isAbsolute(outputPath) ? outputPath : path.resolve(cwd, outputPath);
	fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
	return fs.openSync(resolvedPath, 'w');
}

function forwardOutput(
	stream: 'stdout' | 'stderr',
	text: string,
	options: ScriptExecutionOptions,
	outputFileDescriptor?: number,
): void {
	if (outputFileDescriptor !== undefined) {
		fs.writeSync(outputFileDescriptor, text);
	}
	options.onOutput?.(stream, text);
}

function closeOutputFile(outputFileDescriptor?: number): void {
	if (outputFileDescriptor !== undefined) {
		fs.closeSync(outputFileDescriptor);
	}
}
