import * as vscode from 'vscode';
import { getHandwritingDiagnosticsPath } from './handwriting';
import { TrainerStorage } from './storage';
import { TrainerViewProvider } from './viewProvider';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
	const storage = new TrainerStorage(context.globalStorageUri);
	const provider = new TrainerViewProvider(context, storage);
	context.subscriptions.push(
		vscode.window.registerWebviewViewProvider('kotobatrainer.practice', provider, {
			webviewOptions: { retainContextWhenHidden: true },
		}),
		vscode.commands.registerCommand('kotobatrainer.chooseVocabulary', () => provider.chooseVocabulary()),
		vscode.commands.registerCommand('kotobatrainer.toggleHidden', () => provider.toggleHidden()),
		vscode.commands.registerCommand('kotobatrainer.openSettings', () => provider.openSettings()),
		vscode.commands.registerCommand('kotobatrainer.openOcrDiagnostics', async () => {
			const logUri = vscode.Uri.file(getHandwritingDiagnosticsPath(context.globalStorageUri.fsPath));
			try {
				await vscode.workspace.fs.stat(logUri);
				const document = await vscode.workspace.openTextDocument(logUri);
				await vscode.window.showTextDocument(document, { preview: false });
			} catch {
				void vscode.window.showInformationMessage('尚无手写识别诊断日志。');
			}
		}),
	);
	await provider.initialize();
}

export function deactivate(): void {}
