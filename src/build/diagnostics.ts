import * as path from 'node:path';
import * as vscode from 'vscode';

export function publishBuildDiagnostic(
	outputLine: string,
	workingDirectory: string,
	diagnostics: vscode.DiagnosticCollection,
	diagnosticsByFile: Map<string, vscode.Diagnostic[]>,
): void {
	const line = outputLine.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '').trim();
	const ctcMatch = /\bctc\s+([EWI])(\d+):\s*\["?(.+?)"?\s+(\d+)\/(\d+)\]\s*(.*)$/i.exec(line);
	const standardMatch = /^(.+?):(\d+):(\d+):\s*(error|warning|info|note):\s*(.*)$/i.exec(line);
	if (!ctcMatch && !standardMatch) {
		return;
	}

	const filePath = ctcMatch?.[3] ?? standardMatch?.[1];
	const lineNumber = Number(ctcMatch?.[4] ?? standardMatch?.[2]);
	const columnNumber = Number(ctcMatch?.[5] ?? standardMatch?.[3]);
	const severityText = ctcMatch?.[1].toUpperCase() ?? standardMatch?.[4].toLowerCase();
	const message = ctcMatch?.[6] || line;
	if (!filePath || !Number.isFinite(lineNumber) || !Number.isFinite(columnNumber)) {
		return;
	}

	const severity = severityText === 'E' || severityText === 'error'
		? vscode.DiagnosticSeverity.Error
		: severityText === 'W' || severityText === 'warning'
			? vscode.DiagnosticSeverity.Warning
			: vscode.DiagnosticSeverity.Information;
	const uri = vscode.Uri.file(path.isAbsolute(filePath) ? filePath : path.resolve(workingDirectory, filePath));
	const diagnostic = new vscode.Diagnostic(
		new vscode.Range(Math.max(0, lineNumber - 1), Math.max(0, columnNumber - 1), Math.max(0, lineNumber - 1), Math.max(0, columnNumber)),
		message,
		severity,
	);
	diagnostic.source = ctcMatch ? 'CTC' : 'Compiler';
	diagnostic.code = ctcMatch ? `ctc ${ctcMatch[1].toUpperCase()}${ctcMatch[2]}` : severityText;

	const fileDiagnostics = diagnosticsByFile.get(uri.toString()) ?? [];
	fileDiagnostics.push(diagnostic);
	diagnosticsByFile.set(uri.toString(), fileDiagnostics);
	diagnostics.set(uri, fileDiagnostics);
}
