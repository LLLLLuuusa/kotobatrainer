import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { createPracticeSession, DEFAULT_PRACTICE_RANGE, entriesSharingKana, isKanaDirection, isQuestionSettled, normalizePracticeRange, selectPracticeEntries, type GradeResult, type PracticeRange, type PracticeRecord, type PracticeSession, type VocabularyEntry } from './domain';
import { answeredQuestions, buildGradingPrompt, finalizeGrades, parseGradeResponse, requestAiGrading } from './grading';
import { handwritingConfidenceThreshold, JapaneseHandwritingRecognizer } from './handwriting';
import { findDefaultVocabulary, TrainerStorage, type PersistedProgress, type TrainerConfiguration } from './storage';
import { buildWebviewHtml } from './webview';
import { drawWeightedQuestions, findTrackedWord, summarizeErrors, type ErrorStat, type WeightStore } from './weights';
import { parseVocabularyWorkbook } from './workbook';

interface ViewMessage {
	type: string;
	count?: number;
	index?: number;
	questionId?: string;
	answer?: string;
	image?: string;
	response?: string;
	config?: Partial<TrainerConfiguration>;
	range?: Partial<PracticeRange>;
}

export class TrainerViewProvider implements vscode.WebviewViewProvider {
	private view?: vscode.WebviewView;
	private configuration: TrainerConfiguration = { vocabularyUri: '', agentName: '', baseUrl: '', model: '', apiKey: '', practiceRange: DEFAULT_PRACTICE_RANGE };
	private entries: VocabularyEntry[] = [];
	private session: PracticeSession | null = null;
	private grades: GradeResult[] | null = null;
	private currentIndex = 0;
	private hidden = false;
	private error = '';
	private notice = '';
	private busy = '';
	private errorStats: ErrorStat[] = [];
	private readonly recognizer: JapaneseHandwritingRecognizer;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly storage: TrainerStorage,
	) {
		this.recognizer = new JapaneseHandwritingRecognizer(context.globalStorageUri.fsPath);
	}

	async initialize(): Promise<void> {
		try {
			await this.storage.initialize();
			const defaultVocabulary = await findDefaultVocabulary(this.context);
			this.configuration = await this.storage.loadConfiguration(defaultVocabulary);
			const progress = await this.storage.loadProgress();
			this.applyProgress(progress);
			await this.loadVocabulary();
		} catch (error) {
			this.showError(error);
		}
	}

	resolveWebviewView(view: vscode.WebviewView): void {
		this.view = view;
		view.webview.options = { enableScripts: true };
		view.webview.html = buildWebviewHtml(view.webview.cspSource, randomBytes(16).toString('base64'));
		view.webview.onDidReceiveMessage((message: ViewMessage) => {
			void this.handleMessage(message).catch((error: unknown) => this.showError(error));
		}, undefined, this.context.subscriptions);
		view.onDidDispose(() => { this.view = undefined; }, undefined, this.context.subscriptions);
	}

	toggleHidden(): void {
		this.hidden = !this.hidden;
		this.postState();
	}

	async openSettings(): Promise<void> {
		type SettingKey = 'agentName' | 'baseUrl' | 'model' | 'apiKey';
		const fields: Array<{ key: SettingKey; label: string; prompt: string }> = [
			{ key: 'agentName', label: 'Agent 名称', prompt: '输入 Agent 名称' },
			{ key: 'baseUrl', label: '兼容 API 地址', prompt: '输入兼容 OpenAI 的 API 地址' },
			{ key: 'model', label: '模型', prompt: '输入模型名称' },
			{ key: 'apiKey', label: 'API Key', prompt: '输入 API Key，留空可清除' },
		];

		while (true) {
			const selection = await vscode.window.showQuickPick([
				...fields.map((field) => ({
					...field,
					description: field.key === 'apiKey'
						? (this.configuration.apiKey ? '已配置' : '未配置')
						: (this.configuration[field.key] || '未设置'),
				})),
				{ key: null, label: '$(check) 完成', prompt: '' },
			], { placeHolder: 'KotobaTrainer 设置' });
			if (!selection || selection.key === null) {
				return;
			}

			const value = await vscode.window.showInputBox({
				prompt: selection.prompt,
				value: this.configuration[selection.key],
				password: selection.key === 'apiKey',
				ignoreFocusOut: true,
				validateInput: (input) => {
					if (selection.key !== 'baseUrl' || !input.trim()) {
						return undefined;
					}
					try {
						const url = new URL(input);
						return url.protocol === 'http:' || url.protocol === 'https:' ? undefined : '请输入 HTTP 或 HTTPS 地址。';
					} catch {
						return '请输入有效的 HTTP 或 HTTPS 地址。';
					}
				},
			});
			if (value !== undefined) {
				await this.saveConfiguration({ [selection.key]: value });
			}
		}
	}

	async chooseVocabulary(): Promise<void> {
		const selection = await vscode.window.showOpenDialog({
			canSelectMany: false,
			openLabel: '选择日语词库',
			filters: { Excel: ['xlsx'] },
		});
		if (!selection?.[0]) {
			return;
		}

		const entries = await this.readVocabulary(selection[0]);
		this.entries = entries;
		this.configuration = { ...this.configuration, vocabularyUri: selection[0].fsPath };
		await this.storage.saveConfiguration(this.configuration);
		await this.refreshErrorStats();
		this.error = '';
		this.notice = `已载入 ${entries.length} 条词汇。`;
		this.postState();
	}

	private async handleMessage(message: ViewMessage): Promise<void> {
		switch (message.type) {
			case 'ready':
				this.postState();
				break;
			case 'toggleHidden':
				this.toggleHidden();
				break;
			case 'chooseVocabulary':
				await this.chooseVocabulary();
				break;
			case 'saveConfig':
				await this.saveConfiguration(message.config ?? {});
				break;
			case 'startSession':
				await this.startSession(message.count ?? 0, message.range);
				break;
			case 'saveRange':
				await this.savePracticeRange(message.range);
				break;
			case 'setQuestion':
				await this.setQuestion(message.index ?? 0);
				break;
			case 'saveAnswer':
				await this.saveTypedAnswer(message.questionId ?? '', message.answer ?? '');
				break;
			case 'saveJapaneseAnswer':
				await this.saveJapaneseAnswer(message.questionId ?? '', message.answer ?? '');
				break;
			case 'forget':
				await this.forgetQuestion(message.questionId ?? '');
				break;
			case 'recognize':
				await this.recognizeAnswer(message.questionId ?? '', message.image ?? '');
				break;
			case 'copyPrompt':
				await this.copyPrompt();
				break;
			case 'autoGrade':
				await this.autoGrade();
				break;
			case 'manualGrade':
				await this.manualGrade(message.response ?? '');
				break;
			case 'newSession':
				await this.clearSession();
				break;
		}
	}

	private async loadVocabulary(): Promise<void> {
		if (!this.configuration.vocabularyUri) {
			this.entries = [];
			return;
		}
		try {
			this.entries = await this.readVocabulary(vscode.Uri.file(this.configuration.vocabularyUri));
			this.attachAccepted(this.session);
		} catch (error) {
			this.entries = [];
			this.error = error instanceof Error ? error.message : String(error);
		}
		await this.refreshErrorStats();
	}

	/** Picks up workbook edits made while the extension was running. */
	private async refreshVocabulary(): Promise<void> {
		if (!this.configuration.vocabularyUri || this.entries.length === 0) {
			return;
		}
		try {
			this.entries = await this.readVocabulary(vscode.Uri.file(this.configuration.vocabularyUri));
		} catch {
			// Keep the last valid vocabulary while the workbook is being edited.
		}
	}

	private async syncWeights(): Promise<WeightStore> {
		const store = await this.storage.syncWeights(this.entries);
		if (this.session && !this.grades) {
			const lookup = findTrackedWord(store);
			for (const question of this.session.questions) {
				const word = lookup(question.vocabulary, question.wordId);
				if (word) {
					question.wordId = word.id;
				}
			}
		}
		return store;
	}

	private async refreshErrorStats(): Promise<void> {
		try {
			const store = await this.syncWeights();
			this.errorStats = summarizeErrors(store, await this.storage.loadRecords());
		} catch (error) {
			console.error('KotobaTrainer could not summarize errors', error);
		}
	}

	/** Weight tracking must not block practice in the other modes. */
	private async trySyncWeights(): Promise<void> {
		try {
			await this.syncWeights();
		} catch (error) {
			console.error('KotobaTrainer could not update weights', error);
		}
	}

	private async readVocabulary(uri: vscode.Uri): Promise<VocabularyEntry[]> {
		const bytes = await vscode.workspace.fs.readFile(uri);
		return parseVocabularyWorkbook(bytes);
	}

	private async saveConfiguration(patch: Partial<TrainerConfiguration>): Promise<void> {
		this.configuration = {
			...this.configuration,
			agentName: String(patch.agentName ?? this.configuration.agentName).trim(),
			baseUrl: String(patch.baseUrl ?? this.configuration.baseUrl).trim(),
			model: String(patch.model ?? this.configuration.model).trim(),
			apiKey: String(patch.apiKey ?? this.configuration.apiKey).trim(),
		};
		await this.storage.saveConfiguration(this.configuration);
		this.error = '';
		this.notice = '设置已保存。';
		this.postState();
	}

	private async savePracticeRange(range: Partial<PracticeRange> | undefined): Promise<void> {
		this.configuration = { ...this.configuration, practiceRange: normalizePracticeRange({ ...this.configuration.practiceRange, ...range }) };
		await this.storage.saveConfiguration(this.configuration);
		this.postState();
	}

	private async startSession(questionCount: number, range: Partial<PracticeRange> | undefined): Promise<void> {
		if (this.entries.length === 0) {
			throw new Error('请先选择有效词库。');
		}
		await this.refreshVocabulary();
		const practiceRange = normalizePracticeRange({ ...this.configuration.practiceRange, ...range });
		const pool = selectPracticeEntries(this.entries, practiceRange);
		if (!Number.isInteger(questionCount) || questionCount < 1 || questionCount > pool.length) {
			throw new Error(`题目数量必须介于 1 和 ${pool.length} 之间（当前出题范围共 ${pool.length} 个单词）。`);
		}
		const weights = practiceRange.mode === 'weighted' ? await this.syncWeights() : undefined;
		this.configuration = { ...this.configuration, practiceRange };
		await this.storage.saveConfiguration(this.configuration);
		this.session = weights
			? createPracticeSession(pool, questionCount, undefined, undefined, undefined, () => drawWeightedQuestions(pool, questionCount, weights))
			: createPracticeSession(pool, questionCount);
		this.attachAccepted(this.session);
		this.grades = null;
		await this.trySyncWeights();
		this.currentIndex = 0;
		this.error = '';
		this.notice = '';
		await this.saveProgress();
		this.postState();
	}

	private async setQuestion(index: number): Promise<void> {
		if (!this.session) {
			return;
		}
		this.currentIndex = Math.min(this.session.questions.length - 1, Math.max(0, index));
		await this.saveProgress();
		this.postState();
	}

	private async saveTypedAnswer(questionId: string, answer: string): Promise<void> {
		const question = this.getQuestion(questionId);
		if (!isKanaDirection(question.direction)) {
			throw new Error('中文 → 日语题必须使用手写画板作答。');
		}
		const trimmed = answer.trim();
		if (!trimmed) {
			throw new Error('请输入中文答案。');
		}
		question.answer = trimmed;
		question.forgotten = false;
		question.answeredAt = new Date().toISOString();
		this.error = '';
		this.notice = '本题答案已保存。';
		await this.saveProgress();
		this.postState();
	}

	private async saveJapaneseAnswer(questionId: string, answer: string): Promise<void> {
		const question = this.getQuestion(questionId);
		if (question.direction !== 'zh-to-ja') {
			throw new Error('当前题目不接受日语手写答案。');
		}
		const trimmed = answer.trim();
		if (!trimmed) {
			throw new Error('请输入日语答案。');
		}
		question.answer = trimmed;
		question.forgotten = false;
		question.answeredAt = new Date().toISOString();
		this.error = '';
		this.notice = '日语答案已保存。';
		await this.saveProgress();
		this.postState();
	}

	private async recognizeAnswer(questionId: string, image: string): Promise<void> {
		if (this.busy) {
			return;
		}
		const question = this.getQuestion(questionId);
		if (question.direction !== 'zh-to-ja') {
			throw new Error('当前题目不接受画板答案。');
		}
		if (!image.startsWith('data:image/png;base64,') || image.length > 8_000_000) {
			throw new Error('画板数据无效，请清空后重写。');
		}
		this.error = '';
		this.notice = '';
		this.busy = '正在通过 OCR.space 识别手写日文…';
		this.postState();
		try {
			const result = await this.recognizer.recognize(image);
			if (!result.text.trim() || result.confidence < handwritingConfidenceThreshold) {
				this.busy = '';
				this.error = result.text.trim()
					? `手写识别置信度不足（${Math.round(result.confidence * 100)}%），请清空画板后重新书写。`
					: '未能识别出手写内容，请清空画板后重新书写。';
				this.postState();
				return;
			}
			question.answer = result.text.trim();
			question.forgotten = false;
			question.answeredAt = new Date().toISOString();
			question.handwritingImage = image;
			question.handwritingConfidence = result.confidence;
			this.notice = `识别结果：${question.answer}（${Math.round(result.confidence * 100)}%）`;
			await this.saveProgress();
		} finally {
			this.busy = '';
		}
		this.postState();
	}

	private async forgetQuestion(questionId: string): Promise<void> {
		if (!this.session) {
			throw new Error('当前没有练习会话。');
		}
		const question = this.getQuestion(questionId);
		const index = this.session.questions.findIndex((candidate) => candidate.id === question.id);
		question.answer = '';
		question.forgotten = true;
		question.answeredAt = new Date().toISOString();
		delete question.handwritingImage;
		delete question.handwritingConfidence;
		if (index >= 0 && index < this.session.questions.length - 1) {
			this.currentIndex = index + 1;
		}
		this.error = '';
		this.notice = index >= 0 && index < this.session.questions.length - 1
			? '已跳过，进入下一题。'
			: '已跳过本题。';
		await this.saveProgress();
		this.postState();
	}

	private async copyPrompt(): Promise<void> {
		const session = this.prepareSession(this.requireAnsweredSession());
		const answered = answeredQuestions(session);
		if (answered.questions.length === 0) {
			throw new Error('本次题目都已跳过，直接阅卷即可。');
		}
		await vscode.env.clipboard.writeText(buildGradingPrompt(answered));
		this.error = '';
		this.notice = '阅卷提示词已复制。';
		this.postState();
	}

	private async autoGrade(): Promise<void> {
		const session = this.prepareSession(this.requireAnsweredSession());
		const answered = answeredQuestions(session);
		if (answered.questions.length === 0) {
			await this.applyGrades(finalizeGrades(session, []));
			this.error = '';
			this.notice = '已完成本次阅卷。';
			this.postState();
			return;
		}
		if (!this.configuration.baseUrl || !this.configuration.model) {
			throw new Error('请先在「设置」中填写 Agent API 地址和模型。');
		}
		this.busy = 'AI 正在阅卷…';
		this.error = '';
		this.postState();
		try {
			const response = await requestAiGrading(
				this.configuration.baseUrl,
				this.configuration.model,
				this.configuration.apiKey,
				answered,
			);
			await this.applyGrades(finalizeGrades(session, parseGradeResponse(response, answered)));
		} finally {
			this.busy = '';
		}
		this.notice = 'AI 阅卷完成。';
		this.postState();
	}

	private async manualGrade(response: string): Promise<void> {
		const session = this.prepareSession(this.requireAnsweredSession());
		const answered = answeredQuestions(session);
		const answeredResults = answered.questions.length === 0 ? [] : parseGradeResponse(response, answered);
		await this.applyGrades(finalizeGrades(session, answeredResults));
		this.error = '';
		this.notice = '阅卷结果已保存。';
		this.postState();
	}

	private async applyGrades(results: GradeResult[]): Promise<void> {
		if (!this.session) {
			throw new Error('当前没有练习会话。');
		}
		if (this.session.questions.some((question) => !question.wordId)) {
			await this.trySyncWeights();
		}
		this.grades = results;
		const gradeById = new Map(results.map((result) => [result.id, result]));
		const records: PracticeRecord[] = this.session.questions.map((question) => {
			const grade = gradeById.get(question.id);
			if (!grade) {
				throw new Error(`题目 ${question.id} 缺少阅卷结果。`);
			}
			return {
				sessionId: this.session?.id ?? '',
				questionId: question.id,
				createdAt: question.answeredAt,
				direction: question.direction,
				vocabulary: question.vocabulary,
				...(question.wordId ? { wordId: question.wordId } : {}),
				answer: question.forgotten ? '跳过' : question.answer,
				result: grade.result,
				reason: grade.reason,
			};
		});
		await this.storage.appendRecords(records);
		await this.refreshVocabulary();
		await this.refreshErrorStats();
		await this.saveProgress();
	}

	private async clearSession(): Promise<void> {
		this.session = null;
		this.grades = null;
		this.currentIndex = 0;
		this.error = '';
		this.notice = '';
		await this.refreshVocabulary();
		await this.refreshErrorStats();
		await this.saveProgress();
		this.postState();
	}

	private requireAnsweredSession(): PracticeSession {
		if (!this.session) {
			throw new Error('当前没有练习会话。');
		}
		if (this.session.questions.some((question) => !isQuestionSettled(question))) {
			throw new Error('请先完成本次练习中的所有题目。');
		}
		return this.session;
	}

	private prepareSession(session: PracticeSession): PracticeSession {
		this.attachAccepted(session);
		return session;
	}

	private attachAccepted(session: PracticeSession | null): void {
		if (!session || this.entries.length === 0) {
			return;
		}
		for (const question of session.questions) {
			if (!isKanaDirection(question.direction)) {
				continue;
			}
			const matches = entriesSharingKana(this.entries, question.vocabulary.kana);
			question.accepted = matches.length > 0 ? matches : [question.vocabulary];
		}
	}

	private getQuestion(questionId: string) {
		const question = this.session?.questions.find((candidate) => candidate.id === questionId);
		if (!question) {
			throw new Error('找不到当前题目，请重新打开练习。');
		}
		return question;
	}

	private applyProgress(progress: PersistedProgress): void {
		this.session = progress.session;
		this.grades = progress.grades;
		this.currentIndex = this.session
			? Math.min(Math.max(progress.currentIndex, 0), this.session.questions.length - 1)
			: 0;
	}

	private async saveProgress(): Promise<void> {
		await this.storage.saveProgress({
			session: this.session,
			grades: this.grades,
			currentIndex: this.currentIndex,
		});
	}

	private showError(error: unknown): void {
		this.busy = '';
		this.error = error instanceof Error ? error.message : String(error);
		this.notice = '';
		this.postState();
	}

	private postState(): void {
		void this.view?.webview.postMessage({
			type: 'state',
			state: {
				config: this.configuration,
				configPath: this.storage.configurationPath,
				vocabularyCount: this.entries.length,
				vocabularyWords: this.entries.map((entry) => entry.japanese),
				errorStats: this.errorStats,
				session: this.session,
				grades: this.grades,
				currentIndex: this.currentIndex,
				hidden: this.hidden,
				error: this.error,
				notice: this.notice,
				busy: this.busy,
			},
		});
	}
}