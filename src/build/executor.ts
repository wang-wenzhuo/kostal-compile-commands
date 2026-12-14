import * as path from 'node:path';
import * as vscode from 'vscode';
import { Executor } from './scriptExecutor';
import type { EclipseBuildConfiguration, EclipseBuildTarget, EclipseProjectConfig } from '../project/eclipseAnalyzer';

export class BuildExecutor extends Executor {
	constructor(
		private readonly project: EclipseProjectConfig,
		configuration: EclipseBuildConfiguration,
	) {
		super(project.rootDirectory, configuration);
	}

	getTerminalOptions(target: EclipseBuildTarget): {
		cwd: string;
		env: Record<string, string | null>;
		command: string;
	} {
		const options = this.getExecutionOptions(target);
		const env = Object.fromEntries(
			Object.entries(options.env).map(([name, value]) => [name, value ?? null]),
		);

		return { ...options, env };
	}

	getExecutionOptions(target: EclipseBuildTarget): {
		cwd: string;
		env: NodeJS.ProcessEnv;
		command: string;
	} {
		const configuredCommand = this.configuration.build.command?.trim();
		if (!configuredCommand) {
			throw new Error(vscode.l10n.t('Selected Eclipse configuration does not define a build command'));
		}
		const configuredBuildPath = this.configuration.build.buildPath;
		if (!configuredBuildPath) {
			throw new Error(vscode.l10n.t('Selected Eclipse configuration does not define a build path'));
		}
		const buildCommand = configuredCommand.replace(/\$\{ProjDirPath\}/gi, this.project.rootDirectory);
		const buildPath = configuredBuildPath.replace(/\$\{ProjDirPath\}/gi, this.project.rootDirectory);
		const environment = this.createEnvironment();

		return {
			cwd: path.resolve(this.project.rootDirectory, buildPath),
			env: environment,
			command: `& '${escapePowerShellString(buildCommand)}' '${escapePowerShellString(target.name)}'`,
		};
	}
}

function escapePowerShellString(value: string): string {
	return value.replace(/'/g, "''");
}
