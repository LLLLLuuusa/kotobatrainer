import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as vscode from 'vscode';
import { DEFAULT_PRACTICE_RANGE, normalizePracticeRange, type GradeResult, type PracticeRange, type PracticeRecord, type PracticeSession, type VocabularyEntry } from './domain';
import { isWeightStore, syncWeights, type WeightStore } from './weights';

export interface TrainerConfiguration {
	vocabularyUri: string;
	agentName: string;
	baseUrl: string;
	model: string;
	apiKey: string;
	practiceRange: PracticeRange;
}

export interface PersistedProgress {
	session: PracticeSession | null;
	grades: GradeResult[] | null;
	currentIndex: number;
}

const DEFAULT_CONFIGURATION: TrainerConfiguration = {
	vocabularyUri: '',
	agentName: '',
	baseUrl: '',
	model: '',
	apiKey: '',
	practiceRange: DEFAULT_PRACTICE_RANGE,
};

async function readJson<T>(filePath: string): Promise<T | undefined> {
	try {
		return JSON.parse(await readFile(filePath, 'utf8')) as T;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			return undefined;
		}
		throw error;
	}
}

export async function findDefaultVocabulary(context: vscode.ExtensionContext): Promise<string> {
	const candidates = new Set<string>();
	for (const folder of vscode.workspace.workspaceFolders ?? []) {
		candidates.add(path.join(folder.uri.fsPath, 'Japanese_Vocabulary.xlsx'));
		candidates.add(path.join(path.dirname(folder.uri.fsPath), 'Japanese_Vocabulary.xlsx'));
	}
	candidates.add(path.join(path.dirname(context.extensionUri.fsPath), 'Japanese_Vocabulary.xlsx'));

	for (const candidate of candidates) {
		try {
			const stat = await vscode.workspace.fs.stat(vscode.Uri.file(candidate));
			if (stat.type === vscode.FileType.File) {
				return candidate;
			}
		} catch {
			continue;
		}
	}
	return '';
}

export class TrainerStorage {
	readonly configurationPath: string;
	private readonly progressPath: string;
	private readonly recordsPath: string;
	private readonly weightsPath: string;
	private weightsQueue: Promise<unknown> = Promise.resolve();

	constructor(private readonly storageUri: vscode.Uri) {
		this.configurationPath = path.join(storageUri.fsPath, 'config.json');
		this.progressPath = path.join(storageUri.fsPath, 'progress.json');
		this.recordsPath = path.join(storageUri.fsPath, 'history.json');
		this.weightsPath = path.join(storageUri.fsPath, 'weights.json');
	}

	/** Reloads weights from disk, since several windows share the same storage. */
	syncWeights(entries: VocabularyEntry[]): Promise<WeightStore> {
		const task = this.weightsQueue.then(async () => {
			const stored = await readJson<unknown>(this.weightsPath);
			if (stored !== undefined && !isWeightStore(stored)) {
				throw new Error(`无法识别权重文件：${this.weightsPath}`);
			}
			if (!stored && entries.length === 0) {
				throw new Error('请先选择有效词库。');
			}
			const before = stored ? JSON.stringify(stored) : '';
			const history = await readJson<PracticeRecord[]>(this.recordsPath) ?? [];
			const store = syncWeights(stored, entries, history);
			if (JSON.stringify(store) !== before) {
				await this.writeJson(this.weightsPath, store);
			}
			return store;
		});
		this.weightsQueue = task.catch(() => undefined);
		return task;
	}

	async initialize(): Promise<void> {
		await mkdir(this.storageUri.fsPath, { recursive: true });
	}

	async loadConfiguration(defaultVocabulary: string): Promise<TrainerConfiguration> {
		const stored = await readJson<Partial<TrainerConfiguration>>(this.configurationPath);
		return {
			...DEFAULT_CONFIGURATION,
			...stored,
			vocabularyUri: stored?.vocabularyUri || defaultVocabulary,
			practiceRange: normalizePracticeRange(stored?.practiceRange),
		};
	}

	async saveConfiguration(configuration: TrainerConfiguration): Promise<void> {
		await this.writeJson(this.configurationPath, configuration);
	}

	async loadProgress(): Promise<PersistedProgress> {
		return await readJson<PersistedProgress>(this.progressPath) ?? {
			session: null,
			grades: null,
			currentIndex: 0,
		};
	}

	async saveProgress(progress: PersistedProgress): Promise<void> {
		await this.writeJson(this.progressPath, progress);
	}

	async loadRecords(): Promise<PracticeRecord[]> {
		return await readJson<PracticeRecord[]>(this.recordsPath) ?? [];
	}

	async appendRecords(records: PracticeRecord[]): Promise<void> {
		const existing = await readJson<PracticeRecord[]>(this.recordsPath) ?? [];
		const recordedQuestionIds = new Set(existing.map((record) => record.questionId));
		const additions = records.filter((record) => !recordedQuestionIds.has(record.questionId));
		await this.writeJson(this.recordsPath, [...existing, ...additions]);
	}

	private async writeJson(filePath: string, value: unknown): Promise<void> {
		const temporaryPath = `${filePath}.tmp`;
		await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
		await rename(temporaryPath, filePath);
	}
}